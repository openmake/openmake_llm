// dev → main 승격: dev 커밋 하나를 promote/<SHA> 브랜치에 고정해 올린다.
// 깨어난 이벤트를 근거로 삼지 않는다 — 매번 지금 상태를 읽고 한 걸음만 정하므로, 이벤트를 놓치거나 겹쳐도 결과가 같다.
export const PROMOTE_PREFIX = 'promote/';
export const SYNC_PREFIX = 'chore/sync-main-';
const FULL_SHA = /^[0-9a-f]{40}$/;

export function candidateSha(ref) {
    const sha = ref?.startsWith(PROMOTE_PREFIX) ? ref.slice(PROMOTE_PREFIX.length) : '';
    return FULL_SHA.test(sha) ? sha : null;
}

// 고정한 dev 커밋의 Dev checks(push). 다시 돌리면 같은 id 의 conclusion 이 비워져 pending 으로 돌아간다.
export function devCheckState(response, sha) {
    const latest = (response?.workflow_runs ?? []).filter(run => run.head_sha === sha && run.event === 'push').sort((a, b) => b.id - a.id)[0];
    if (!latest) {
        return 'missing';
    }
    if (!latest.conclusion) {
        return 'pending';
    }
    return latest.conclusion === 'success' ? 'passed' : 'failed';
}

// dev: 지금 dev 머리 · devCheck: 그 머리의 Dev checks · hasChanges: main 에 없는 dev 변경이 있는가
// metadataOnly: main 에만 있는 변경이 릴리스 메타데이터뿐인가(후보 쪽은 후보 커밋 기준)
export function nextStep({ dev, devCheck, hasChanges, metadataOnly, candidate }) {
    if (candidate) {
        if (candidate.draft) {
            return { step: 'wait', reason: 'promotion PR is a draft (paused by a person)' };
        }
        if (candidate.conflicted) {
            return { step: 'close', reason: 'promotion PR conflicts with main' };
        }
        if (!candidate.metadataOnly) {
            return { step: 'close', reason: 'main gained code the pinned dev commit was never checked with' };
        }
        if (candidate.failed || candidate.devCheck === 'failed') {
            const what = candidate.failed ? 'promotion PR checks failed' : 'Dev checks failed on the pinned commit';
            return candidate.sha === dev
                ? { step: 'wait', reason: `${what}; no newer dev commit to try` }
                : { step: 'close', reason: `${what}; dev has a newer commit` };
        }
        return candidate.devCheck === 'passed'
            ? { step: 'merge', reason: 'Dev checks passed on the pinned commit' }
            : { step: 'wait', reason: `Dev checks ${candidate.devCheck} on the pinned commit` };
    }
    if (!hasChanges) {
        return { step: 'idle', reason: 'main already has every dev change' };
    }
    if (devCheck === 'missing' || devCheck === 'failed') {
        return { step: 'wait', reason: `Dev checks ${devCheck} on dev head` };
    }
    return metadataOnly
        ? { step: 'create', reason: `Dev checks ${devCheck} on dev head` }
        : { step: 'sync', reason: 'main has code that dev lacks' };
}

const errorText = error => `${error?.message ?? ''} ${error?.stderr ?? ''}`;

// 한 번에 한 걸음씩 나아간다. 병합하거나 닫은 뒤에는 상태를 다시 읽어 다음 후보까지 이어 간다 —
// 그러지 않으면 그 사이 dev 에 쌓인 커밋은 다음 이벤트가 올 때까지 기다린다.
export async function advancePromotion({ api, gh, git, repo, branch, pulls, merge, protection, jobsOf, onlyMetadataSince, headChecksFailed }) {
    const write = (method, path, fields = {}) => gh(['api', '--method', method, `repos/${repo}/${path}`, ...Object.entries(fields).flatMap(([key, value]) => ['-f', `${key}=${value}`])]);
    const devCheck = sha => devCheckState(api(`actions/workflows/dev-checks.yml/runs?head_sha=${sha}&event=push&per_page=100`), sha);
    const own = pr => pr.head.repo?.full_name === repo;
    const deleteBranch = name => {
        try {
            write('DELETE', `git/refs/heads/${name}`);
        }
        catch (error) {
            // 병합 뒤 GitHub 이 먼저 지웠을 수 있다.
            if (!/HTTP (404|422)/.test(errorText(error))) {
                throw error;
            }
        }
    };
    // 도중에 끊긴 실행이 PR 없이 남긴 브랜치를 치우고 새로 만든다.
    const createBranch = (prefix, name, sha) => {
        for (const { ref } of api(`git/matching-refs/heads/${prefix}`)) {
            deleteBranch(ref.replace('refs/heads/', ''));
        }
        write('POST', 'git/refs', { ref: `refs/heads/${name}`, sha });
    };
    const sync = main => {
        const open = pulls('dev').find(pr => own(pr) && pr.head.ref.startsWith(SYNC_PREFIX));
        if (open) {
            console.log(`Sync PR #${open.number} is already open; promotion waits for it`);
            return;
        }
        const name = `${SYNC_PREFIX}${main.slice(0, 9)}`;
        createBranch(SYNC_PREFIX, name, main);
        gh(['pr', 'create', '--base', 'dev', '--head', name, '--title', 'chore: main 의 변경을 dev 로 가져온다', '--body', `main ${main} 에 dev 에 없는 코드가 있거나 dev 와 충돌해 승격을 만들 수 없습니다. 이 PR 이 dev 에 병합되면 승격이 이어집니다. 충돌이면 이 브랜치에서 풀어 주세요.`]);
    };
    const create = (dev, main) => {
        const name = `${PROMOTE_PREFIX}${dev}`;
        createBranch(PROMOTE_PREFIX, name, dev);
        try {
            write('POST', 'merges', { base: name, head: main, commit_message: `Merge main into ${PROMOTE_PREFIX}${dev.slice(0, 9)}` });
        }
        catch (error) {
            if (!/HTTP 409/.test(errorText(error))) {
                throw error;
            }
            console.log(`main ${main} conflicts with dev ${dev}`);
            deleteBranch(name);
            sync(main);
            return;
        }
        gh(['pr', 'create', '--base', 'main', '--head', name, '--title', 'release: dev → main', '--body', `Promote dev ${dev}, pinned. Later dev merges go into the next promotion. Dev checks on that commit and this PR's own CI must both pass before ordinary merge. Mark this PR as a draft to pause promotion.`]);
    };

    protection('main');
    const handled = new Set(), promoted = new Set();
    for (;;) {
        const dev = branch('dev'), main = branch('main');
        git('fetch', '-q', '--no-tags', 'origin', 'main', 'dev');
        const pr = pulls('main').filter(p => own(p) && candidateSha(p.head.ref) && !handled.has(p.number)).sort((a, b) => a.number - b.number)[0];
        const pinned = pr && candidateSha(pr.head.ref);
        const { step, reason } = nextStep(pr
            ? {
                dev,
                candidate: {
                    sha: pinned,
                    draft: pr.draft,
                    conflicted: api(`pulls/${pr.number}`).mergeable_state === 'dirty',
                    metadataOnly: onlyMetadataSince(pinned, main),
                    failed: headChecksFailed(api(`actions/runs?head_sha=${pr.head.sha}&per_page=100`), pr.head.sha, jobsOf),
                    devCheck: devCheck(pinned),
                },
            }
            : { dev, candidate: null, ...headState(dev, main) });
        console.log(`Promotion ${pr ? `#${pr.number} (dev ${pinned})` : `from dev ${dev}`}: ${step} — ${reason}`);
        if (step === 'merge') {
            if (!await merge(pr, pr.head.sha, main)) {
                return;
            }
            handled.add(pr.number);
            promoted.add(pinned);
        }
        else if (step === 'close') {
            write('POST', `issues/${pr.number}/comments`, { body: `Closing this promotion: ${reason}. dev is at ${dev}.` });
            write('PATCH', `pulls/${pr.number}`, { state: 'closed' });
            deleteBranch(pr.head.ref);
            handled.add(pr.number);
        }
        else {
            if (step === 'create') {
                create(dev, main);
            }
            else if (step === 'sync') {
                sync(main);
            }
            return;
        }
    }

    function headState(dev, main) {
        // 방금 승격한 커밋은 GitHub 의 비교 결과가 늦게 바뀌어도 다시 고르지 않는다.
        const compare = promoted.has(dev) ? null : api('compare/main...dev');
        return { hasChanges: !!compare && compare.ahead_by > 0 && compare.files?.length !== 0, devCheck: devCheck(dev), metadataOnly: onlyMetadataSince(dev, main) };
    }
}
