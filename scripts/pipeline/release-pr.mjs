import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { isEntrypoint } from '../ci/entrypoint.mjs';
import { requireToken } from './github.mjs';

const ROOT_COMPONENT = '.';
const TARGET_BRANCH = 'main';
const TAG_PREFIX = 'v';
const COMMIT_BATCH_SIZE = 10;
const ASSOCIATED_PR_LIMIT = 10;
const OUTPUT_LIMIT = 64 * 1024 * 1024;
const RUNTIME_MANIFEST = new URL('./release-please/package.json', import.meta.url);

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: OUTPUT_LIMIT });

class MainAdvancedError extends Error {
    // code-suggester's async-retry should stop immediately for a stale checkout.
    bail = true;
}

export async function* releaseCommits(base, head, lookup, runGit = git) {
    runGit('merge-base', '--is-ancestor', base, head);
    const shas = runGit('rev-list', '--date-order', `${base}..${head}`).trim().split('\n').filter(Boolean);
    // Manifest expects to see the last release SHA at the end of the iterator.
    shas.push(base);
    for (let offset = 0; offset < shas.length; offset += COMMIT_BATCH_SIZE) {
        const batch = shas.slice(offset, offset + COMMIT_BATCH_SIZE);
        const commitsBySha = await lookup(batch);
        for (const sha of batch) {
            const commit = commitsBySha.get(sha);
            if (!commit) {
                throw new Error(`Release commit ${sha} was missing from the GitHub response`);
            }
            const files = runGit('diff-tree', '--root', '--diff-merges=first-parent', '-r', '--no-commit-id', '--name-only', '-z', sha)
                .split('\0').filter(Boolean);
            yield { ...commit, files };
        }
    }
}

export function commitLookup(owner, repo, request) {
    return shas => {
        const keys = shas.map((_, index) => `commit${index}`);
        const parameters = keys.map(key => `$${key}: GitObjectID!`).join(', ');
        const fields = keys.map(key => `${key}: object(oid: $${key}) {
            ... on Commit {
                sha: oid
                message
                associatedPullRequests(first: ${ASSOCIATED_PR_LIMIT}) {
                    nodes { number title body baseBranchName: baseRefName headBranchName: headRefName mergeCommit { oid } }
                }
            }
        }`).join('\n');
        const query = `query($owner: String!, $repo: String!, ${parameters}) {
            repository(owner: $owner, name: $repo) { ${fields} }
        }`;
        const variables = { owner, repo, ...Object.fromEntries(keys.map((key, index) => [key, shas[index]])) };
        const { data, errors } = request({ query, variables });
        if (errors?.length || !data?.repository) {
            throw new Error('Failed to look up release commits in GitHub GraphQL');
        }
        const commits = new Map();
        for (const key of keys) {
            const commit = data.repository[key];
            if (!commit?.sha) continue;
            const prs = commit.associatedPullRequests.nodes;
            const pr = prs.find(pr => pr.mergeCommit?.oid === commit.sha) ?? prs[0];
            // Keep PR links and BEGIN_COMMIT_OVERRIDE support in release-please's parser.
            const pullRequest = pr && { ...pr, sha: commit.sha, mergeCommitOid: pr.mergeCommit?.oid };
            commits.set(commit.sha, { sha: commit.sha, message: commit.message, pullRequest });
        }
        return commits;
    };
}

export async function createReleasePullRequests({ github, Manifest, lookup, runGit = git }) {
    if (runGit('rev-parse', '--is-shallow-repository').trim() !== 'false') {
        throw new Error('Release pull requests require a full Git history');
    }
    const head = runGit('rev-parse', 'HEAD').trim();
    const { repos } = github.getGitHubApi().octokit;
    const getBranch = repos.getBranch.bind(repos);
    // code-suggester uses this response as the parent of its release commit.
    repos.getBranch = async options => {
        const response = await getBranch(options);
        if (options.branch === TARGET_BRANCH && response.data.commit.sha !== head) {
            throw new MainAdvancedError(`${TARGET_BRANCH} advanced since release checkout at ${head}`);
        }
        return response;
    };
    await repos.getBranch({ ...github.repository, branch: TARGET_BRANCH });
    // Read configuration and version files from the same snapshot as the Git range.
    const getFile = github.getFileContentsOnBranch.bind(github);
    github.getFileContentsOnBranch = (path, ref) => getFile(path, ref === TARGET_BRANCH ? head : ref);
    const manifest = await Manifest.fromManifest(github, TARGET_BRANCH);
    const paths = Object.keys(manifest.repositoryConfig);
    const config = manifest.repositoryConfig[ROOT_COMPONENT];
    const version = manifest.releasedVersions[ROOT_COMPONENT];
    if (paths.length !== 1 || !config || !version || config.includeComponentInTag || config.includeVInTag === false || manifest.lastReleaseSha) {
        throw new Error('Release history requires a single root component with a v<version> tag and no last-release-sha');
    }
    const tag = `${TAG_PREFIX}${version}`;
    const base = runGit('rev-parse', '--verify', `refs/tags/${tag}^{commit}`).trim();
    // Git determines membership before ordering, and the range has no search-depth limit.
    github.mergeCommitIterator = () => releaseCommits(base, head, lookup, runGit);
    console.log(`Release history ${tag} (${base})..${head}`);
    return manifest.createPullRequests();
}

export async function runReleasePullRequests(options) {
    try {
        return await createReleasePullRequests(options);
    } catch (error) {
        if (!(error instanceof MainAdvancedError)) throw error;
        console.log(`${error.message}; skipping release PR generation for this checkout. The next main push run will handle the latest history.`);
        return [];
    }
}

if (isEntrypoint(import.meta.url)) {
    try {
        const token = requireToken();
        const [owner, repo] = process.env.GITHUB_REPOSITORY.split('/');
        const { GitHub, Manifest } = createRequire(RUNTIME_MANIFEST)('release-please');
        const github = await GitHub.create({ owner, repo, token, defaultBranch: TARGET_BRANCH });
        const lookup = commitLookup(owner, repo, payload => JSON.parse(execFileSync('gh', ['api', 'graphql', '--input', '-'], {
            input: JSON.stringify(payload), encoding: 'utf8', maxBuffer: OUTPUT_LIMIT, env: { ...process.env, GH_TOKEN: token },
        })));
        await runReleasePullRequests({ github, Manifest, lookup });
    } catch (error) {
        console.error(`Release PR failed: ${error.message}`);
        process.exitCode = 1;
    }
}
