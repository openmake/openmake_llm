// Ring 0(자기개선의 평가셋·채점기·게이트)이나 그것을 지키는 코드를 바꾼 PR 은 검토 라벨이 있어야 자동 병합한다 — 규칙은 docs/rsi/protocol.md 2절.
// 자동 병합(github.mjs)이 기본 브랜치에 있는 이 파일로 판정한다. PR 이 바꾼 코드는 실행하지 않고, PR 의 CI 가 해시 검사를 돌렸다고 믿지도 않는다.
import { createHash } from 'node:crypto';
import { MANIFEST_PATH, REVIEW_LABEL, REVIEWED_PATHS, roleOf } from '../ci/rsi-ring0.mjs';

// 해시 검사는 npm test → test:infra 로 돈다. package.json 은 자주 바뀌므로 그 스크립트 줄이 바뀐 때만 본다. 바뀐 줄을 알 수 없으면 바뀐 것으로 본다.
const TEST_SCRIPT_LINE = /^[-+]\s*"(?:scripts|(?:pre|post)?test(?::infra)?)"\s*:/m;
const pathsOf = f => (f.previous_filename && f.previous_filename !== f.filename ? [f.previous_filename, f.filename] : [f.filename]);
const isRing0 = f => pathsOf(f).some(roleOf);
const isGuard = f => pathsOf(f).some(path => REVIEWED_PATHS.includes(path))
    || pathsOf(f).includes('package.json') && (f.status !== 'modified' || !f.patch || TEST_SCRIPT_LINE.test(f.patch));
const goneOrMoved = f => f.status === 'removed' || pathsOf(f).length > 1;

// 지금 붙어 있는 라벨을 붙인 이벤트. 이미 있는 라벨은 다시 붙여도 이벤트가 생기지 않는다.
function currentLabeling(events) {
    const last = events
        .filter(e => (e.event === 'labeled' || e.event === 'unlabeled') && e.label?.name === REVIEW_LABEL)
        .sort((a, b) => a.id - b.id).at(-1);
    return last?.event === 'labeled' ? last : null;
}
// 워크플로 토큰은 actor 가 Bot 이고, GitHub App 이 사용자 대신 붙이면 performed_via_github_app 이 남는다.
// 개인 토큰(PAT)으로 붙인 것은 그 사용자가 붙인 것과 구별되지 않는다 — 검토 없이 이 라벨을 붙이는 자동화를 만들지 않는다.
const byPerson = event => event.actor?.type === 'User' && !event.performed_via_github_app;
// 그 시각에 브랜치가 가리키던 커밋. 커밋에 적힌 날짜는 꾸밀 수 있어 서버의 푸시 기록으로 본다.
function headBefore(pushes, time) {
    return pushes.filter(p => Date.parse(p.timestamp) < Date.parse(time))
        .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))[0]?.after ?? null;
}

// 라벨을 붙인 때의 커밋에 있던 내용이 지금 PR 의 내용과 같은가. 지우거나 옮긴 파일은 그때도 없어야 한다.
function sameAsReviewed(f, reviewed, blobAt) {
    if (f.status === 'removed') {
        return blobAt(f.filename, reviewed) === null;
    }
    return Boolean(f.sha) && blobAt(f.filename, reviewed) === f.sha && (!goneOrMoved(f) || blobAt(f.previous_filename, reviewed) === null);
}

/**
 * 검토할 파일(Ring 0 파일과 그것을 지키는 코드)을 바꾸지 않은 PR 이면 null, 바꿨으면 { approved, reason, paths, state, remedy }.
 * state 는 바뀐 내용의 지문, remedy 는 라벨로는 풀리지 않을 때 할 일이다(라벨로 풀리면 null). 라벨을 붙인 때와 내용이 모두 같아야 통과한다.
 * read 는 라벨로 풀릴 수 있는 PR 에서만 부른다: events()(이슈 이벤트), pushes()(브랜치 푸시 기록), blobAt(path, sha)(그 커밋의 blob sha, 없으면 null)
 */
export function ring0Review(files, read) {
    const changed = files.filter(f => isRing0(f) || isGuard(f));
    if (!changed.length) {
        return null;
    }
    const paths = changed.map(f => pathsOf(f).join(' → ')).sort();
    const state = createHash('sha256').update(JSON.stringify(changed.map(f => [f.filename, f.status, f.sha]).sort())).digest('hex').slice(0, 16);
    const result = (reason, remedy = null) => ({ approved: !reason, reason, paths, state, remedy });
    if (changed.some(f => isGuard(f) && goneOrMoved(f))) {
        return result('지키는 코드를 지우거나 옮겼다', '매니페스트나 그것을 지키는 코드를 지우거나 옮겼습니다. 되돌려 주세요. 꼭 옮겨야 하면 사람이 검토하고 직접 병합합니다.');
    }
    // 검사가 돌았다면 있을 수 없는 상태다 — PR 이 자기 CI 에서 해시 검사를 뺐거나 무력하게 했다.
    if (changed.some(isRing0) && !changed.some(f => f.filename === MANIFEST_PATH)) {
        return result('Ring 0 파일이 바뀌었는데 매니페스트가 그대로다', 'Ring 0 파일이 바뀌었는데 매니페스트가 그대로이고, CI 의 해시 검사도 이를 잡지 못했습니다. '
            + '파일을 되돌리거나 `node scripts/ci/rsi-ring0.mjs --write --reason "<왜 바꿨는지 한 줄>"` 로 매니페스트를 함께 고쳐 주세요. 그 뒤에 검토 라벨이 필요합니다.');
    }
    const label = currentLabeling(read.events());
    if (!label) {
        return result(`${REVIEW_LABEL} 라벨이 없다`);
    }
    if (!byPerson(label)) {
        return result('라벨을 봇이나 앱이 붙였다');
    }
    const reviewed = headBefore(read.pushes(), label.created_at);
    if (!reviewed || !changed.every(f => sameAsReviewed(f, reviewed, read.blobAt))) {
        return result('라벨을 붙인 뒤 검토할 파일이 바뀌었다');
    }
    return result(null);
}

// 평가 과제 폴더를 통째로 바꾸면 수백 개가 된다 — 주석의 길이 제한에 걸리지 않게 앞부분만 적는다.
const MAX_LISTED = 50;
// 바뀐 내용마다 한 번만 남긴다 — 검토한 뒤 또 바뀌면 새 주석으로 다시 알린다.
export const commentMarker = state => `<!-- omk-ring0-review:${state} -->`;
export const reviewRequest = ({ paths, state, remedy }) => [
    commentMarker(state),
    remedy ? '**Ring 0 변경 — 이대로는 라벨을 붙여도 자동 병합하지 않습니다.**' : '**Ring 0 변경 — 검토 라벨이 필요합니다.**',
    '',
    '이 PR 은 자기개선(RSI)의 평가셋·채점기·게이트나 그것을 지키는 코드를 바꿉니다. CI 가 통과해도 자동 병합하지 않습니다.',
    '',
    ...paths.slice(0, MAX_LISTED).map(path => `- \`${path}\``),
    ...(paths.length > MAX_LISTED ? [`- 그 밖에 ${paths.length - MAX_LISTED}개`] : []),
    '',
    ...(remedy ? [remedy] : [
        `위 파일과 매니페스트에 적힌 사유(\`history\` 의 마지막 항목)를 검토하고 \`${REVIEW_LABEL}\` 라벨을 붙이면 자동 병합이 이어집니다.`,
        '봇이 붙인 라벨은 세지 않습니다. 라벨을 붙인 뒤 위 파일이 또 바뀌었거나 라벨이 이미 붙어 있으면, 다시 읽고 라벨을 떼었다가 붙여 주세요.',
    ]),
].join('\n');

// 라벨을 붙인 뒤 새로 넣은 파일은 그때의 커밋에 없다(404). 그 밖의 실패는 알 수 없는 것이라 그대로 던진다.
function blobSha(api, path, sha) {
    try {
        return api(`contents/${path}?ref=${sha}`).sha;
    }
    catch (error) {
        if (/HTTP 404/.test(`${error?.stderr ?? ''} ${error?.message ?? ''}`)) {
            return null;
        }
        throw error;
    }
}

/** 자동 병합해도 되는가. 안 되면 PR 에 이유를 남기고 false. 주석을 남기지 못해도 병합은 막는다. */
export function ring0Allows(pr, files, { api, pages, gh, repo }) {
    const review = ring0Review(files, {
        events: () => pages(`issues/${pr.number}/events?per_page=100`),
        pushes: () => api(`activity?ref=${encodeURIComponent(`refs/heads/${pr.head.ref}`)}&per_page=100`),
        blobAt: (path, sha) => blobSha(api, path, sha),
    });
    if (!review) {
        return true;
    }
    if (review.approved) {
        console.log(`PR #${pr.number}: Ring 0 change reviewed (${review.paths.length} files)`);
        return true;
    }
    console.log(`PR #${pr.number}: Ring 0 변경이라 자동 병합하지 않는다 — ${review.reason}`);
    try {
        const marker = commentMarker(review.state);
        if (!pages(`issues/${pr.number}/comments?per_page=100`).some(c => c.body?.startsWith(marker))) {
            gh(['api', '--method', 'POST', `repos/${repo}/issues/${pr.number}/comments`, '-f', `body=${reviewRequest(review)}`]);
        }
    }
    catch (error) {
        console.log(`PR #${pr.number}: 안내 주석을 남기지 못했다 — ${error instanceof Error ? error.message : error}`);
    }
    return false;
}
