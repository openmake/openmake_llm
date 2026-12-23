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
