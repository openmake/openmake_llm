import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { commitLookup, createReleasePullRequests, releaseCommits, runReleasePullRequests } from './release-pr.mjs';

function repository(t) {
    const dir = mkdtempSync(join(tmpdir(), 'release-pr-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const run = (args, day = 5) => execFileSync('git', args, {
        cwd: dir,
        encoding: 'utf8',
        env: {
            ...process.env,
            GIT_AUTHOR_NAME: 'Fixture', GIT_COMMITTER_NAME: 'Fixture',
            GIT_AUTHOR_EMAIL: 'fixture', GIT_COMMITTER_EMAIL: 'fixture',
            GIT_AUTHOR_DATE: `2026-12-0${day}T12:00:00Z`, GIT_COMMITTER_DATE: `2026-12-0${day}T12:00:00Z`,
        },
    });
    const git = (...args) => run(args);
    const sha = ref => git('rev-parse', ref).trim();
    const write = (name, message, day) => {
        writeFileSync(join(dir, name), message);
        git('add', '--', name);
        run(['commit', '-qm', message], day);
        return sha('HEAD');
    };
    git('init', '-q', '-b', 'main');
    const released = write('old', 'feat: already released', 1);
    git('checkout', '-qb', 'dev');
    const feature = write('feature', 'feat: late promotion\n\nBREAKING CHANGE: revise protocol', 2);
    git('checkout', '-q', 'main');
    const release = write('version', 'chore: release 1.2.3', 3);
    git('tag', '-am', 'Published version', 'v1.2.3');
    run(['merge', '-q', '--no-ff', 'dev', '-m', 'Merge dev'], 4);
    const promotion = sha('HEAD');
    const head = write('fix', 'fix: ordinary fix', 5);
    const lookup = async shas => new Map(shas.map(sha => [sha, { sha, message: git('show', '-s', '--format=%B', sha) }]));
    return { git, release, released, feature, promotion, head, lookup };
}

test('the Git release range includes an older side-branch feature and excludes prior releases', async t => {
    const { git, release, released, feature, promotion, head, lookup } = repository(t);
    const chronological = git('log', '--date-order', '--format=%H', head).trim().split('\n');
    assert.ok(chronological.indexOf(feature) > chronological.indexOf(release));
    const commits = await Array.fromAsync(releaseCommits(release, head, lookup, git));
    assert.deepEqual(commits.map(commit => commit.sha), [head, promotion, feature, release]);
    assert.ok(!commits.some(commit => commit.sha === released));
    assert.match(commits[2].message, /BREAKING CHANGE: revise protocol/);
    assert.deepEqual(commits[2].files, ['feature']);
    assert.deepEqual(commits[1].files, ['feature']);
    const upToDate = await Array.fromAsync(releaseCommits(release, release, lookup, git));
    assert.deepEqual(upToDate.map(commit => commit.sha), [release]);
});

test('a non-ancestor release or a partial GitHub result fails the release PR job', async t => {
    const { git, release, feature, head, lookup } = repository(t);
    await assert.rejects(Array.fromAsync(releaseCommits(release, feature, lookup, git)), /merge-base/);
    await assert.rejects(Array.fromAsync(releaseCommits(release, head, () => new Map(), git)), new RegExp(`Release commit ${head}`));
});

test('lookup queries exact OIDs and keeps the associated PR override', () => {
    const matching = { number: 2379, body: 'BEGIN_COMMIT_OVERRIDE\nfeat: replacement\nEND_COMMIT_OVERRIDE', mergeCommit: { oid: 'abc' } };
    const lookup = commitLookup('owner', 'repo', ({ query, variables }) => {
        assert.match(query, /commit0: object\(oid: \$commit0\)/);
        assert.deepEqual(variables, { owner: 'owner', repo: 'repo', commit0: 'abc' });
        return { data: { repository: {
            commit0: { sha: 'abc', message: 'Merge feature', associatedPullRequests: { nodes: [{ number: 1 }, matching] } },
        } } };
    });
    assert.deepEqual(lookup(['abc']).get('abc'), {
        sha: 'abc', message: 'Merge feature', pullRequest: { ...matching, sha: 'abc', mergeCommitOid: 'abc' },
    });
});

test('PR creation uses the tagged range and blocks a write if main has advanced', async t => {
    const { git, release, feature, head, lookup } = repository(t);
    let writes = 0;
    let remoteHead = head;
    const repos = { getBranch: async () => ({ data: { commit: { sha: remoteHead } } }) };
    const github = {
        repository: { owner: 'owner', repo: 'repo' },
        getGitHubApi: () => ({ octokit: { repos } }),
        getFileContentsOnBranch: (_path, ref) => ref,
        createPullRequest: async () => {
            await repos.getBranch({ branch: 'main' });
            writes++;
        },
    };
    const Manifest = { fromManifest: async (client, branch) => {
        assert.equal(client.getFileContentsOnBranch('config', branch), head);
        return {
            repositoryConfig: { '.': { includeComponentInTag: false } },
            releasedVersions: { '.': '1.2.3' },
            createPullRequests: async () => {
                const commits = await Array.fromAsync(client.mergeCommitIterator(branch, { maxResults: 1 }));
                assert.equal(commits.at(-1).sha, release);
                assert.ok(commits.some(commit => commit.sha === feature));
                remoteHead = 'new head';
                return client.createPullRequest();
            },
        };
    } };
    await assert.rejects(createReleasePullRequests({ github, Manifest, lookup, runGit: git }), /main advanced/);
    assert.equal(writes, 0);
});

test('the job skips an advanced main before reading the manifest or writing a PR', async t => {
    const { git, feature, lookup } = repository(t);
    const repos = { getBranch: async () => ({ data: { commit: { sha: feature } } }) };
    const github = { getGitHubApi: () => ({ octokit: { repos } }) };
    const Manifest = { fromManifest: () => assert.fail('stale checkout must not generate a release PR') };
    const log = t.mock.method(console, 'log', () => {});
    assert.deepEqual(await runReleasePullRequests({ github, Manifest, lookup, runGit: git }), []);
    assert.match(log.mock.calls[0].arguments[0], /skipping release PR generation/);
});

test('the job skips a late main advance without retrying or writing a PR', async t => {
    const { git, head, feature, lookup } = repository(t);
    let remoteHead = head;
    const repos = { getBranch: async () => ({ data: { commit: { sha: remoteHead } } }) };
    const github = { getGitHubApi: () => ({ octokit: { repos } }), getFileContentsOnBranch() {} };
    const Manifest = { fromManifest: async () => ({
        repositoryConfig: { '.': { includeComponentInTag: false } },
        releasedVersions: { '.': '1.2.3' },
        async createPullRequests() {
            remoteHead = feature;
            await repos.getBranch({ branch: 'main' }).catch(error => {
                assert.equal(error.bail, true);
                throw error;
            });
            assert.fail('a stale release PR must not be written');
        },
    }) };
    const log = t.mock.method(console, 'log', () => {});
    assert.deepEqual(await runReleasePullRequests({ github, Manifest, lookup, runGit: git }), []);
    assert.match(log.mock.calls.at(-1).arguments[0], /skipping release PR generation/);
});

test('the job still fails on a branch lookup error', async t => {
    const { git, lookup } = repository(t);
    const failure = new Error('GitHub branch lookup failed');
    const repos = { getBranch: async () => { throw failure; } };
    const github = { getGitHubApi: () => ({ octokit: { repos } }) };
    await assert.rejects(runReleasePullRequests({ github, lookup, runGit: git }), error => error === failure);
});
