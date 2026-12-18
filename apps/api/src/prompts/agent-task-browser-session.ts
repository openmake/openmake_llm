/**
 * 공유 샌드박스 브라우저(작업마다 하나, 사용자와 함께 씀)의 모델·사용자에게 보이는 문구.
 *
 * 영역 전용 파일이다 — 공용 프롬프트 파일에 줄을 더하지 않으려고 따로 둔다.
 *
 * @module prompts/agent-task-browser-session
 */
import type { BrowserNotRunReason } from '../utils/browser-call-rules';

/**
 * 호출 전체를 실행하지 않은 결과의 머리 — 반복 감지·실행 증거가 이 결과를 세지 않으려고 알아보는 표지다.
 * 바꾸면 이전 대화의 미실행 결과를 실행 결과로 읽는다.
 */
export const BROWSER_NOT_RUN_PREFIX = '[브라우저 미실행]';

const NOT_RUN_NOTICE: Record<BrowserNotRunReason, string> = {
    user_control: '사용자가 브라우저를 직접 조작하고 있어 이 호출을 실행하지 않았습니다. 브라우저를 쓰지 않는 다른 일을 먼저 하거나, '
        + 'ask_human 으로 조작이 끝났는지 물은 뒤 현재 화면을 확인하고 다시 호출하세요.',
    stale_screen: '사용자가 브라우저를 조작한 뒤의 화면을 아직 보지 않아 이 호출을 실행하지 않았습니다. 아래 현재 화면(주소·제목·요소)을 '
        + '확인한 뒤 다시 호출하세요.',
    user_takeover: '실행하기 전에 사용자가 브라우저를 넘겨받아 이 호출을 실행하지 않았습니다. 현재 화면을 확인한 뒤 다시 호출하세요.',
    unresolved_write: '결과를 알 수 없는 이전 브라우저 쓰기가 있고 사용자가 다시 쓰기를 승인하지 않아 이 호출을 실행하지 않았습니다. '
        + '같은 쓰기를 다시 시도하지 말고 읽기 액션(snapshot·extractText)으로 결과를 확인하세요.',
    prior_running: '앞서 보낸 브라우저 호출의 결과를 아직 확인하지 못해 이 쓰기 호출을 실행하지 않았습니다(같은 쓰기가 두 번 나가지 않게). '
        + '같은 쓰기를 바로 다시 보내지 말고 읽기 액션(snapshot·extractText)으로 화면을 확인한 뒤, 잠시 뒤 다시 호출하세요.',
    record_failed: '실행 기록을 저장하거나 읽지 못해 이 브라우저 호출을 실행하지 않았습니다(같은 쓰기가 두 번 나가지 않게). 잠시 뒤 다시 호출하세요.',
    capacity: '동시에 쓸 수 있는 브라우저가 모두 사용 중이라 이 호출을 실행하지 않았습니다. 다른 일을 먼저 한 뒤 다시 호출하세요.',
    task_ended: '작업이 끝나 브라우저를 열 수 없습니다.',
};

/** 호출 전체를 실행하지 않았을 때의 안내. returned — 사용자 조작 중이었다가 기다리는 동안 돌려받았다(현재 화면을 함께 준다). */
export function getBrowserNotRunNotice(reason: BrowserNotRunReason, opts: { returned?: boolean } = {}): string {
    if (reason === 'user_control' && opts.returned) {
        return '사용자가 조작하던 브라우저를 돌려받았지만 이 호출은 실행하지 않았습니다. 아래 현재 화면을 확인한 뒤 다시 호출하세요.';
    }
    return NOT_RUN_NOTICE[reason];
}

/** 같은 호출을 다시 받았는데 이미 끝나 있다(재개·재시작) — 다시 실행하지 않는다. */
export function getBrowserSettledNotice(state: 'failed' | 'unknown'): string {
    return state === 'failed'
        ? '이 브라우저 호출은 이미 실패로 끝났습니다 — 다시 실행하지 않았습니다. 현재 화면을 확인한 뒤 필요하면 새로 호출하세요.'
        : '이 브라우저 호출은 결과를 알 수 없는 상태로 끝났습니다 — 쓰기가 이미 반영됐을 수 있어 다시 실행하지 않았습니다. 화면으로 결과를 확인하세요.';
}

export const BROWSER_RESULT_LOST_NOTICE =
    '이 브라우저 호출은 이미 실행이 끝났지만 결과를 다시 받을 수 없습니다 — 다시 실행하지 않았습니다. snapshot 으로 현재 화면을 확인하세요.';

export const BROWSER_SPEC_MISMATCH_MESSAGE = '이 호출 id 로 기록된 액션과 지금 액션이 다릅니다 — 실행하지 않았습니다.';

/** 이 세대에서 브라우저를 새로 열었다(컨테이너가 사라졌거나 다시 띄움). */
export const BROWSER_RESTORED_NOTICE =
    '브라우저를 새로 열었습니다(로그인 상태와 마지막 주소로 열림) — 작성 중이던 폼 입력과 열린 탭은 사라졌습니다.';

export function getBrowserInterruptedNotice(kind: 'user_takeover' | 'cancelled' | 'reset', callTimeoutMs: number): string {
    if (kind === 'user_takeover') {
        return '실행 도중 사용자가 브라우저를 넘겨받아 남은 액션을 실행하지 않았습니다(notRun). 끝난 액션의 결과는 위와 같습니다 — '
            + '돌려받은 뒤에는 현재 화면을 먼저 확인합니다.';
    }
    if (kind === 'cancelled') return `호출 시간 상한(${Math.round(callTimeoutMs / 1000)}초)을 넘어 남은 액션을 실행하지 않았습니다(notRun).`;
    return '브라우저가 다시 열려 남은 액션을 실행하지 않았습니다(notRun). 현재 화면을 확인하세요.';
}

export const BROWSER_UNKNOWN_WRITE_NOTICE =
    '결과를 알 수 없는 쓰기 액션(status: unknown)이 있습니다 — 이미 반영됐을 수 있습니다. 같은 쓰기를 다시 하기 전에 화면으로 결과를 확인하세요. '
    + '다음 브라우저 쓰기 전에는 사용자 확인을 받습니다.';

/** 브라우저를 열거나 다시 잇지 못했다(데몬 시작 실패 등) — 실행하지 않았다. */
export function getBrowserOpenFailedMessage(detail: string): string {
    return `공유 브라우저를 열지 못해 이 호출을 실행하지 않았습니다: ${detail}`;
}

/** 실행 결과를 확인하지 못한 채 조회를 멈췄다(서버가 내려가는 중·실행 소유권을 잃음) — 결과는 재개 때 다시 확인한다. */
export const BROWSER_POLL_STOPPED_MESSAGE = '브라우저 실행 결과를 확인하는 중에 실행이 멈췄습니다 — 재개 때 같은 호출의 결과를 다시 확인합니다.';

/** 미해결 쓰기 뒤 다음 쓰기 전에 묻는 확인 — 승인만 허가다(글 답변·거절·만료는 실행하지 않음). */
export function getBrowserUnresolvedWriteQuestion(count: number): string {
    return `이전 브라우저 쓰기 ${count}건이 실제로 반영됐는지 알 수 없습니다. 에이전트가 브라우저에 다시 쓰기(클릭·입력)를 해도 될까요? `
        + '승인하면 실행하고, 거절하거나 글로 답하면 실행하지 않습니다. 먼저 브라우저 화면에서 결과를 확인해 보세요.';
}

/** 사용자에게 브라우저를 넘기는 질문의 끝에 붙이는 줄 — 질문 카드를 모르는 클라이언트(CLI·iOS)용. */
export const BROWSER_HANDOFF_LINE = '(웹 작업 화면에서 "브라우저 열기"로 이 작업의 브라우저를 직접 조작한 뒤 돌려줄 수 있습니다.)';

export const ASK_HUMAN_HANDOFF_DESCRIPTION =
    '"browser" 를 넣으면 사용자가 이 작업의 브라우저를 넘겨받아 직접 조작(로그인·캡차·결제 확인 등)한 뒤 돌려줍니다. '
    + '이때도 question 에 사용자가 할 일을 적습니다. '
    + '돌려받은 뒤의 첫 browser 호출은 현재 화면을 먼저 보여 줍니다.';

/** 샌드박스 browser 도구 설명 — 페이지가 호출 사이에 이어진다. */
export function getSharedBrowserToolDescription(flowNote: string): string {
    return '작업마다 하나인 샌드박스 chromium 으로 웹 브라우저를 자동화합니다. 페이지·탭·폼 입력·로그인이 호출 사이에 그대로 이어지고, '
        + '사용자가 같은 브라우저를 넘겨받아 직접 조작할 수 있습니다(그동안 호출은 실행되지 않고 현재 화면을 돌려줍니다). actions 배열을 순서대로 실행: '
        + 'goto{url} · click{selector} · fill{selector,text} · press{key} · wait{ms} · waitFor{selector} · '
        + 'screenshot{path?} · extractText{selector?} · extractHtml{selector?} · snapshot. 결과는 JSON 이며 액션마다 status(done·failed·not_run·unknown)가 있습니다 — '
        + 'unknown 은 쓰기가 반영됐을 수 있다는 뜻이니 다시 하기 전에 화면으로 확인하세요. '
        + flowNote
        + '페이지가 띄운 확인창은 그 액션 결과의 dialogs 에 실립니다 — confirm·prompt 는 기본으로 취소되고, 수락하려면 '
        + '확인창을 띄우는 액션 앞에 dialog{accept:true,promptText?} 를 넣으세요. '
        + 'CSS 셀렉터(click/fill)가 실패하면 snapshot 으로 상호작용 요소를 {role,name,index} 목록으로 얻은 뒤 '
        + 'smartClick{role,name,nth?}·smartFill{role,name,text,nth?} 로 재시도하세요(CSS 변동에 견고). '
        + '네트워크는 샌드박스 정책(none/restricted)에 따라 제한됩니다.';
}
