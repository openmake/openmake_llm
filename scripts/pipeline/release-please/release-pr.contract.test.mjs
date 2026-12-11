import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { commitLookup, createReleasePullRequests, runReleasePullRequests } from '../release-pr.mjs';

const { GitHub, Manifest } = createRequire(new URL('./package.json', import.meta.url))('release-please');
const VERSION = '1.2.3';
const EXPECTED_VERSION = '1.3.0';
const REPO = { owner: 'fixture', repo: 'release-contract', defaultBranch: 'main' };
const BRANCH = 'release-please--branches--main--components--release-contract';
const ORIGINAL_MESSAGE = 'fix: original message';
const OVERRIDE = 'feat: include the late promotion';
const PR_NUMBER = 27;

function history(t) {
    const dir = mkdtempSync(join(tmpdir(), 'release-pr-contract-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const run = (args, env = process.env) => execFileSync('git', [
        '-c', 'user.name=Fixture', '-c', 'user.email=fixture',
        '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args,
    ], { cwd: dir, encoding: 'utf8', env });
    const git = (...args) => run(args);
    const commit = (message, day) => {
        const date = `2026-01-0${day}T00:00:00Z`;
        run(['commit', '-qm', message], { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
        return git('rev-parse', 'HEAD').trim();
    };
    const write = (name, content) => {
        writeFileSync(join(dir, name), content);
        git('add', '--', name);
    };
    git('init', '-q', '-b', 'main');
    write('release-please-config.json', JSON.stringify({
        'release-type': 'node',
        'include-component-in-tag': false,
        packages: { '.': { 'package-name': REPO.repo } },
    }));
    write('package.json', JSON.stringify({ name: REPO.repo, version: VERSION }) + '\n');
    write('package-lock.json', JSON.stringify({
        name: REPO.repo, version: VERSION, lockfileVersion: 3, packages: { '': { name: REPO.repo, version: VERSION } },
    }) + '\n');
    write('CHANGELOG.md', '# Changelog\n\n## 1.2.3\n\n* already released\n');
    commit('feat: already released', 1);
    git('checkout', '-qb', 'dev');
    write('feature.txt', 'promoted after the release\n');
    const feature = commit(ORIGINAL_MESSAGE, 2);
    git('checkout', '-q', 'main');
    write('.release-please-manifest.json', JSON.stringify({ '.': VERSION }) + '\n');
    const base = commit(`chore: release ${VERSION}`, 3);
    git('tag', `v${VERSION}`);
    git('merge', '-q', '--no-ff', '--no-commit', 'dev');
    const head = commit('Merge dev', 4);
    return { git, base, feature, head };
}

// Keep the real GitHub, Octokit, Manifest and write path. Only the HTTP responses are fixtures.
async function runtime(t, { advance = false } = {}) {
    const { git, base, feature, head } = history(t);
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-05T12:00:00') });
    // Keep unexpected retry attempts fast while still counting their requests.
    t.mock.method(globalThis, 'setTimeout', (callback, _delay, ...args) => setImmediate(callback, ...args));
    const lookups = [];
    const writes = new Map();
    let mainReads = 0;
    const lookup = commitLookup(REPO.owner, REPO.repo, ({ variables }) => {
        const commits = Object.entries(variables).filter(([key]) => key.startsWith('commit'));
        lookups.push(...commits.map(([, oid]) => oid));
        return { data: { repository: Object.fromEntries(commits.map(([key, sha]) => [key, {
            sha, message: git('show', '-s', '--format=%B', sha).trimEnd(),
            associatedPullRequests: { nodes: sha === feature ? [{
                number: PR_NUMBER, title: ORIGINAL_MESSAGE, baseBranchName: 'dev', headBranchName: 'feature',
                body: `BEGIN_COMMIT_OVERRIDE\n${OVERRIDE}\nEND_COMMIT_OVERRIDE`, mergeCommit: { oid: feature },
            }] : [] },
        }])) } };
    });
    const fetch = async (input, options) => {
        const url = new URL(input);
        const path = decodeURIComponent(url.pathname).replace(`/repos/${REPO.owner}/${REPO.repo}`, '');
        const route = `${options.method} ${path}`;
        const body = options.body && JSON.parse(options.body);
        switch (route) {
        case 'POST /graphql':
            assert.match(body.query, /^query releases\(/, 'unexpected query after replacing the commit iterator');
            return Response.json({ data: { repository: { releases: {
                nodes: [{ tag: { name: `v${VERSION}` }, tagCommit: { oid: base } }],
                pageInfo: { hasNextPage: false },
            } } } });
        case 'GET /branches/main':
            return Response.json({ commit: { sha: ++mainReads > 1 && advance ? base : head } });
        case 'GET /pulls': return Response.json([]);
        case `GET /git/trees/${head}`: {
            const tree = git('ls-tree', '-r', head).trim().split('\n').map(line => {
                const [entry, path] = line.split('\t');
                const [mode, type, sha] = entry.split(' ');
                return { mode, type, sha, path };
            });
            return Response.json({ tree, truncated: false });
        }
        case `GET /git/ref/heads/${BRANCH}`: return Response.json({ message: 'Missing branch' }, { status: 404 });
        case `GET /git/commits/${head}`: return Response.json({ tree: { sha: 'base-tree' } });
        case 'POST /git/refs':
        case 'POST /git/trees':
        case 'POST /git/commits':
        case `PATCH /git/refs/heads/${BRANCH}`:
        case 'POST /pulls':
        case `POST /issues/${PR_NUMBER}/labels`:
            assert.ok(!writes.has(route), `Duplicate write ${route}`);
            writes.set(route, body);
            return Response.json(body.labels ? body.labels.map(name => ({ name })) : { sha: 'release-object', number: PR_NUMBER });
        case `GET /pulls/${PR_NUMBER}`: {
            const pr = writes.get('POST /pulls');
            const labels = writes.get(`POST /issues/${PR_NUMBER}/labels`).labels.map(name => ({ name }));
            return Response.json({ number: PR_NUMBER, title: pr.title, body: pr.body, base: { ref: pr.base }, head: { ref: BRANCH }, labels });
        }
        default:
            if (route.startsWith('GET /git/blobs/')) {
                const content = git('cat-file', 'blob', path.split('/').at(-1));
                return Response.json({ content: Buffer.from(content).toString('base64') });
            }
            assert.fail(`Unexpected GitHub request ${route}`);
        }
    };
    const url = 'https://release-contract.invalid';
    const github = await GitHub.create({ ...REPO, fetch, apiUrl: url, graphqlUrl: url });
    return { options: { github, Manifest, lookup, runGit: git }, base, feature, head, lookups, writes, mainReads: () => mainReads };
}

test('the locked release-please runtime generates a PR from the pinned Git range', async t => {
    const { options, base, feature, head, lookups, writes, mainReads } = await runtime(t);
    const [pr] = await createReleasePullRequests(options);
    assert.deepEqual(lookups, [head, feature, base]);
    assert.equal(mainReads(), 2);
    assert.deepEqual(writes.get('POST /git/refs'), { ref: `refs/heads/${BRANCH}`, sha: head });
    assert.deepEqual(writes.get('POST /git/commits').parents, [head]);
    const files = Object.fromEntries(writes.get('POST /git/trees').tree.map(({ path, content }) => [path, content]));
    assert.deepEqual(Object.keys(files).sort(), ['.release-please-manifest.json', 'CHANGELOG.md', 'package-lock.json', 'package.json']);
    assert.equal(JSON.parse(files['.release-please-manifest.json'])['.'], EXPECTED_VERSION);
    assert.equal(JSON.parse(files['package.json']).version, EXPECTED_VERSION);
    const lockfile = JSON.parse(files['package-lock.json']);
    assert.equal(lockfile.version, EXPECTED_VERSION);
    assert.equal(lockfile.packages[''].version, EXPECTED_VERSION);
    const notes = files['CHANGELOG.md'].split('\n## ')[1];
    assert.match(notes, /\[1\.3\.0\].*compare\/v1\.2\.3\.\.\.v1\.3\.0.*2026-01-05/);
    assert.ok(notes.includes(`* include the late promotion ([${feature.slice(0, 7)}](https://github.com/${REPO.owner}/${REPO.repo}/commit/${feature}))`));
    assert.doesNotMatch(notes, /original message|already released/);
    assert.equal(pr.title, `chore(main): release ${EXPECTED_VERSION}`);
    assert.equal(pr.baseBranchName, REPO.defaultBranch);
    assert.equal(pr.headBranchName, BRANCH);
    assert.deepEqual(pr.labels, ['autorelease: pending']);
    assert.ok(pr.body.includes(notes.trim()));
});

test('the locked release-please runtime aborts before any write when main advances during PR creation', async t => {
    const { options, lookups, head, feature, base, writes, mainReads } = await runtime(t, { advance: true });
    assert.deepEqual(await runReleasePullRequests(options), []);
    assert.deepEqual(lookups, [head, feature, base]);
    assert.equal(mainReads(), 2);
    assert.equal(writes.size, 0);
});
