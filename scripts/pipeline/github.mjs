import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isEntrypoint } from '../ci/entrypoint.mjs';
import { advancePromotion } from './promotion.mjs';
import { ring0Allows } from './ring0-review.mjs';
export function requireToken(env = process.env) {
    const token = env.OMK_AUTOMATION_TOKEN || env.OMK_PROMOTE_TOKEN;
    if (!token) {
        throw new Error('Set OMK_AUTOMATION_TOKEN to a GitHub App or PAT credential; GITHUB_TOKEN cannot trigger downstream CI. OMK_PROMOTE_TOKEN is accepted for migration.');
    }
    return token;
}
export function latestCI(runs, sha) {
    const latest = runs.filter(r => r.head_sha === sha).sort((a, b) => b.id - a.id || (b.run_attempt || 1) - (a.run_attempt || 1))[0];
    return latest?.conclusion === 'success';
}
export function eligiblePull(pr, sha, repo) {
    if (!(pr.state === 'open' && !pr.draft && pr.head.sha === sha && pr.head.repo?.full_name === repo && pr.base.ref === 'dev')) {
        return false;
    }
    if (/^(feature|feat|fix|docs|chore|test|refactor)\/.+/.test(pr.head.ref)) {
        return true;
    }
    return pr.head.ref.startsWith('dependabot/') && pr.user?.login === 'dependabot[bot]' && dependabotUpdate(pr.title) === 'minor';
}
// Dependabot PR 제목의 갱신 폭: 'minor'(패치·마이너 — 자동 병합) · 'major'(사람 검토) · null(읽지 못함 — 사람 검토).
// 0.x 는 마이너 변경을 깨지는 변경으로 본다. 묶음 PR 은 dependabot.yml 이 minor-and-patch 묶음만 만든다.
export function dependabotUpdate(title) {
    const t = String(title ?? '');
    if (/^(build|fix|chore)\(deps(-dev)?\): bump the minor-and-patch group\b/.test(t)) {
        return 'minor';
    }
    const m = /\bfrom v?(\d+)\.(\d+)\S* to v?(\d+)\.(\d+)\S*/.exec(t);
    if (!m) {
        return null;
    }
    const [from, fromMinor, to, toMinor] = m.slice(1).map(Number);
    if (from !== to || (from === 0 && fromMinor !== toMinor)) {
        return 'major';
    }
    return 'minor';
}
export function metadataOnly(before, after, path, allowed, lockWorkspaces = []) {
    if (before === null || after === null || !allowed.has(path)) {
        return false;
    }
    if (path === 'CHANGELOG.md') {
        return true;
    }
    try {
        const a = JSON.parse(before), b = JSON.parse(after);
        if (path === '.release-please-manifest.json') {
            return Object.keys(a).sort().join() === Object.keys(b).sort().join() && Object.values(b).every(v => semver(v));
        }
        const strip = o => {
            const c = structuredClone(o);
            delete c.version;
            if (path === 'package-lock.json') {
                for (const ws of ['', ...lockWorkspaces]) {
                    delete c.packages?.[ws]?.version;
                }
            }
            return JSON.stringify(c);
        };
        const workspaceVersions = path === 'package-lock.json' ? lockWorkspaces.map(ws => b.packages?.[ws]?.version).filter(v => v !== undefined) : [];
        return semver(b.version) && workspaceVersions.every(v => semver(v)) && strip(a) === strip(b);
    }
    catch {
        return false;
    }
}
const semver = value => typeof value === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(value);
// 기본값 1 MiB 로는 큰 PR 의 응답(patch 포함)과 큰 잠금 파일을 읽다가 ENOBUFS 로 죽는다.
const MAX_OUTPUT = 64 * 1024 * 1024;
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: MAX_OUTPUT }).trim();
function blob(ref, path) {
    try {
        return git('show', `${ref}:${path}`);
    }
    catch {
        return null;
    }
}
// 릴리스가 바꿔도 되는 경로 — 기준 커밋의 release-please 설정에서 읽는다(바뀐 쪽이 스스로 허용 범위를 넓히지 못한다).
function metadataRules(base) {
    const config = JSON.parse(git('show', `${base}:release-please-config.json`));
    const allowed = new Set(['package.json', 'package-lock.json', '.release-please-manifest.json', 'CHANGELOG.md']);
    const lockWorkspaces = [];
    for (const entry of config.packages?.['.']?.['extra-files'] || []) {
        if (entry.type === 'json' && entry.jsonpath === '$.version') {
            allowed.add(entry.path);
        }
        // release-please also bumps workspace versions inside the lockfile: $.packages['apps/api'].version
        const ws = entry.type === 'json' && entry.path === 'package-lock.json' && /^\$\.packages\['([^']+)'\]\.version$/.exec(entry.jsonpath);
        if (ws) {
            lockWorkspaces.push(ws[1]);
        }
    }
    return { allowed, lockWorkspaces };
}
export function metadataRange(base, head) {
    const { allowed, lockWorkspaces } = metadataRules(base);
    if (!git('merge-base', base, head).includes(base)) {
        return false;
    }
    for (const sha of git('rev-list', '--reverse', `${base}..${head}`).split('\n').filter(Boolean)) {
        const parents = git('rev-list', '--parents', '-n', '1', sha).split(' ').slice(1);
        if (!parents.length) {
            return false;
        }
        for (const path of git('diff', '--name-only', parents[0], sha).split('\n').filter(Boolean)) {
            if (!metadataOnly(blob(parents[0], path), blob(sha, path), path, allowed, lockWorkspaces)) {
                console.log(`Metadata gate blocked ${sha}: ${path}`);
                return false;
            }
        }
    }
    return true;
}
export const isAncestor = (sha, of) => git('merge-base', sha, of) === sha;
// dev 커밋에 없는 main 의 변경이 릴리스 메타데이터뿐인가. 커밋마다 보지 않고 순 변경분을 본다 —
// 앞 승격의 병합 커밋은 첫 부모 기준으로 코드 변경 전체로 보여 커밋마다 보면 늘 거짓이 된다.
export function onlyMetadataSince(devSha, mainSha) {
    const base = git('merge-base', devSha, mainSha);
    const { allowed, lockWorkspaces } = metadataRules(base);
    return git('diff', '--no-renames', '--name-only', base, mainSha).split('\n').filter(Boolean)
        .every(path => metadataOnly(blob(base, path), blob(mainSha, path), path, allowed, lockWorkspaces));
}
// 병합을 기다리게 하지 않는 유일한 검사다(macOS 러너 부족으로 시작도 못 하는 일이 잦다). 이 검사만 예외다.
const OPTIONAL_WORKFLOW = '.github/workflows/ci-macos.yml';
// PR·push 검사가 아닌 실행(자동화 자신·예약)은 병합 판단에 넣지 않는다.
const NON_CHECK_EVENTS = new Set(['workflow_run', 'schedule', 'workflow_dispatch', 'release']);
const PASSED = new Set(['success', 'skipped', 'neutral']);
// 커밋의 검사 실행 중 워크플로·이벤트마다 최신 것. 읽지 못했거나 목록이 잘렸으면 null — 알 수 없다.
function latestCheckRuns(response, sha) {
    const runs = response?.workflow_runs;
    if (!Array.isArray(runs) || (response.total_count ?? runs.length) > runs.length) {
        return null;
    }
    const latest = new Map();
    for (const run of runs) {
        if (run.head_sha !== sha || NON_CHECK_EVENTS.has(run.event)) {
            continue;
        }
        const key = `${run.path} ${run.event}`;
        if (!latest.has(key) || latest.get(key).id < run.id) {
            latest.set(key, run);
        }
    }
    return [...latest.values()];
}
// 통과하지 못한 작업이 모두 러너를 받지 못한 것인가. GitHub 은 macOS 러너를 15~20분 안에 구하지 못하면 포기하고,
// 작업은 단계 없이 cancelled, 실행은 failure 로 끝난다 — 시험이 실패한 것이 아니다.
export function neverStarted(jobs) {
    const unfinished = Array.isArray(jobs) ? jobs.filter(job => !PASSED.has(job.conclusion)) : [];
    return unfinished.length > 0 && unfinished.every(job => job.conclusion === 'cancelled' && !(job.steps || []).length);
}
// 끝난 실행이 병합을 막는가. 선택 macOS 검사는 러너를 받지 못해 시작하지 못했을 때만 막지 않는다.
function blocksMerge(run, jobsOf) {
    return !PASSED.has(run.conclusion) && !(run.path === OPTIONAL_WORKFLOW && neverStarted(jobsOf(run.id)));
}
// unstable 을 clean 처럼 다뤄도 되는가: 통과하지 못한 것이 선택 macOS 검사뿐이고, 그것도 시험이 실패한 것이 아니라
// 대기 중이거나 러너를 받지 못해 시작하지 못했을 때만. iOS 등 다른 검사는 끝나서 통과해야 한다.
// 읽지 못했거나 목록이 잘렸으면 병합하지 않는다.
export function onlyOptionalUnfinished(response, sha, jobsOf) {
    const latest = latestCheckRuns(response, sha);
    return !!latest?.length && latest.every(run => run.conclusion ? !blocksMerge(run, jobsOf) : run.path === OPTIONAL_WORKFLOW);
}
// 끝난 검사 중 병합을 막는 실패가 있는가. 진행 중이거나 알 수 없으면 실패로 단정하지 않는다.
export function headChecksFailed(response, sha, jobsOf) {
    return !!latestCheckRuns(response, sha)?.some(run => run.conclusion && !PASSED.has(run.conclusion) && !neverStarted(jobsOf(run.id)));
}
// GitHub 은 병합 상태를 조회 시점에 늦게 계산한다 — 직후 조회는 unknown(잠깐 blocked)일 수 있다.
const MERGEABLE_RETRIES = 6;
const MERGEABLE_RETRY_MS = 10_000;
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
export async function orchestrate(mode, commandGh, wait = sleep) {
    const token = requireToken();
    // Authenticate object fetches without storing credentials in the checkout.
    process.env.GIT_CONFIG_COUNT = '1';
    process.env.GIT_CONFIG_KEY_0 = 'http.https://github.com/.extraheader';
    process.env.GIT_CONFIG_VALUE_0 = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`;
    const repo = process.env.GITHUB_REPOSITORY;
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo || '')) {
        throw new Error('GITHUB_REPOSITORY is required');
    }
    const gh = commandGh || ((args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: MAX_OUTPUT, env: { ...process.env, GH_TOKEN: token, GH_REPO: repo } }).trim());
    const api = (path) => JSON.parse(gh(['api', `repos/${repo}/${path}`]));
    const pages = (path) => JSON.parse(gh(['api', '--paginate', '--slurp', `repos/${repo}/${path}`])).flat();
    const branch = (name) => api(`branches/${name}`).commit.sha;
    const ci = (sha, event) => latestCI(api(`actions/workflows/ci.yml/runs?head_sha=${sha}&event=${event}&per_page=100`).workflow_runs, sha);
    const pulls = (base, head) => api(`pulls?state=open&base=${base}${head ? `&head=${repo.split('/')[0]}:${head}` : ''}&per_page=100`);
    const optionalOnly = (sha) => onlyOptionalUnfinished(api(`actions/runs?head_sha=${sha}&per_page=100`), sha, id => api(`actions/runs/${id}/jobs?per_page=100`).jobs);
    // 실제로 병합했을 때만 true.
    const merge = async (pr, sha, expectedBase) => {
        for (let attempt = 0; ; attempt++) {
            const fresh = api(`pulls/${pr.number}`);
            if (fresh.head.sha !== sha) {
                throw new Error('PR head changed before merge');
            }
            if (expectedBase && branch(pr.base.ref) !== expectedBase) {
                console.log(`Base changed for PR #${pr.number}; waiting for a new proof`);
                return;
            }
            if (fresh.mergeable_state === 'behind') {
                gh(['api', '--method', 'PUT', `repos/${repo}/pulls/${pr.number}/update-branch`, '-f', `expected_head_sha=${sha}`]);
                console.log(`Updated PR #${pr.number} base at head ${sha}; waiting for fresh CI`);
                return;
            }
            const prCI = ci(sha, 'pull_request');
            if (prCI && (fresh.mergeable_state === 'clean' || fresh.mergeable_state === 'unstable' && optionalOnly(sha))) {
                break;
            }
            // PR CI 미완료는 다음 CI 완료 이벤트가 다시 부른다. dirty·draft 는 기다려도 clean 이 되지 않는다.
            if (!prCI || ['dirty', 'draft'].includes(fresh.mergeable_state) || attempt >= MERGEABLE_RETRIES) {
                console.log(`Waiting for PR #${pr.number} at ${sha}: mergeable_state=${fresh.mergeable_state}, PR CI=${prCI}`);
                return;
            }
            await wait(MERGEABLE_RETRY_MS);
        }
        if (expectedBase && branch(pr.base.ref) !== expectedBase) {
            console.log(`Base changed before merge of PR #${pr.number}; waiting for a new proof`);
            return;
        }
        console.log(`Performing ordinary merge PR #${pr.number} exact head ${sha}`);
        // 본문을 직접 준다 — 기본값(PR 제목)이 `fix(..): ..` 이면 release-please 가 원래 커밋과 함께 두 번 적는다.
        gh(['pr', 'merge', String(pr.number), '--merge', '--match-head-commit', sha, '--body', `Merged head ${sha}`]);
        return true;
    };
    const protection = (name) => {
        const p = api(`branches/${name}/protection`);
        const checks = p.required_status_checks;
        if (!checks?.strict || !(checks.contexts || []).some(c => c === 'CI Gate (Test → Build → Size → Lint)') && !(checks.checks || []).some(c => c.context === 'CI Gate (Test → Build → Size → Lint)')) {
            throw new Error(`${name} must require strict CI Gate (Test → Build → Size → Lint) before automation`);
        }
    };
    const reviewAndMerge = async (pr, sha, proof) => {
        const files = pages(`pulls/${pr.number}/files?per_page=100`);
        // GitHub 은 파일을 3,000개까지만 준다 — 잘린 목록으로는 Ring 0 을 바꿨는지 알 수 없다. 전체 개수를 모를 때도 잘린 것으로 본다.
        if (!(files.length >= pr.changed_files)) {
            throw new Error(`File list is incomplete for PR #${pr.number}; manual review required`);
        }
        // Deterministic structural review; this does not claim a semantic or LLM review.
        if (!files.length || files.some(f => f.status === 'removed' && f.filename === 'package.json' || f.filename.includes('\n') || f.changes > 20000)) {
            throw new Error(`Structural quality review blocked PR #${pr.number}; manual review required`);
        }
        console.log(`Structural quality review passed PR #${pr.number} head ${sha}, ${files.length} files; ${proof}`);
        if (!ring0Allows(pr, files, { api, pages, gh, repo })) {
            return;
        }
        protection('dev');
        if (api(`pulls/${pr.number}`).head.sha !== sha) {
            throw new Error('PR head changed during review');
        }
        await merge(pr, sha);
    };
    if (mode === 'feature') {
        const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
        const run = event.workflow_run;
        if (run?.event !== 'pull_request' || run.conclusion !== 'success' || run.head_repository?.full_name !== repo) {
            return;
        }
        for (const summary of run.pull_requests || []) {
            const pr = api(`pulls/${summary.number}`);
            if (!eligiblePull(pr, run.head_sha, repo) || !ci(pr.head.sha, 'pull_request')) {
                continue;
            }
            await reviewAndMerge(pr, run.head_sha, `CI run ${run.id}`);
        }
    }
    else if (mode === 'dependabot') {
        // Dependabot 이 일으킨 CI 의 workflow_run 에는 저장소 비밀값이 오지 않아 위 feature 경로가 병합하지 못한다.
        // 예약 실행(일반 권한)이 열린 Dependabot PR 중 패치·마이너이고 지금 head 의 PR CI 가 통과한 것만 병합한다.
        for (const pr of pulls('dev')) {
            if (!pr.head.ref.startsWith('dependabot/')) {
                continue;
            }
            const kind = dependabotUpdate(pr.title);
            if (!eligiblePull(pr, pr.head.sha, repo)) {
                console.log(`Skip PR #${pr.number}: ${kind === 'minor' ? 'not eligible' : `${kind ?? 'unknown'} update needs human review`}`);
                continue;
            }
            if (!ci(pr.head.sha, 'pull_request')) {
                console.log(`Skip PR #${pr.number}: PR CI has not passed at ${pr.head.sha}`);
                continue;
            }
            try {
                // 목록 응답에는 changed_files 가 없다 — PR 을 하나씩 다시 읽는다
                await reviewAndMerge(api(`pulls/${pr.number}`), pr.head.sha, 'dependabot sweep');
            }
            catch (error) {
                console.log(`PR #${pr.number}: ${error instanceof Error ? error.message : error}`);
            }
        }
    }
    else if (mode === 'promote') {
        const jobsOf = id => api(`actions/runs/${id}/jobs?per_page=100`).jobs;
        await advancePromotion({ api, gh, git, repo, branch, pulls, merge, protection, jobsOf, onlyMetadataSince, isAncestor, headChecksFailed });
    }
    else if (mode === 'release') {
        const main = branch('main');
        // Fetch objects only. Candidate source is never checked out or executed.
        gh(['api', `repos/${repo}/git/matching-refs/omk/verified/`]);
        const refs = api('git/matching-refs/omk/verified/').filter(r => r.ref === `refs/omk/verified/${r.object.sha}`);
        if (!refs.length) {
            console.log(`No verified ancestor available for main ${main}; release waits`);
            return;
        }
        git('fetch', '--no-tags', 'origin', 'main', ...refs.map(r => `${r.ref}:${r.ref}`));
        const verified = refs.map(r => r.object.sha).find(sha => {
            try {
                return metadataRange(sha, main);
            }
            catch {
                return false;
            }
        });
        if (!verified) {
            console.log(`main ${main} has no verified ancestor with metadata-only intervening commits; release waits`);
            return;
        }
        for (const pr of pulls('main')) {
            if (!pr.labels.some(l => l.name === 'autorelease: pending') || pr.head.repo?.full_name !== repo || !pr.head.ref.startsWith('release-please--') || pr.draft) {
                continue;
            }
            git('fetch', '--no-tags', 'origin', pr.head.sha);
            if (!metadataRange(verified, pr.head.sha) || !ci(pr.head.sha, 'pull_request')) {
                continue;
            }
            protection('main');
            if (branch('main') !== main || api(`pulls/${pr.number}`).head.sha !== pr.head.sha) {
                throw new Error('Release base or head changed during verification');
            }
            console.log(`Release proof verified ${verified}, main ${main}, PR #${pr.number} head ${pr.head.sha}`);
            await merge(pr, pr.head.sha, main);
        }
    }
    else {
        throw new Error(`Unknown mode ${mode}`);
    }
}
if (isEntrypoint(import.meta.url)) {
    try {
        if (process.argv[2] === 'metadata-range') {
            if (metadataRange(process.argv[3], process.argv[4])) {
                // scripts/env/omk.sh 의 게이트는 이 줄이 있어야 통과로 본다 — 바꾸면 함께 고친다.
                console.log(`Metadata gate passed ${process.argv[3]}..${process.argv[4]}`);
            }
            else {
                process.exitCode = 1;
            }
        }
        else {
            await orchestrate(process.argv[2]);
        }
    }
    catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
