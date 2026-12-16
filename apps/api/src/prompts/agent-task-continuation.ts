/** 이어가기(188) 프롬프트 — 인계 턴 질문과 후속 작업 첫 메시지의 "확인된 사실"·"다음에 할 일" 절 머리, 이어진 세션 안내. */
import { HANDOFF_SECTIONS } from './agent-task-context';

/** 인계 턴 답과 후속 작업 첫 메시지의 "확인된 사실" 절 머리 — 인계 요약의 절 제목(HANDOFF_SECTIONS)과 같다. */
export const CONTINUATION_FACTS_HEADING = HANDOFF_SECTIONS.facts;
/** 인계 턴 답과 후속 작업 첫 메시지의 "다음에 할 일" 절 머리 — 인계 요약의 절 제목(HANDOFF_SECTIONS)과 같다. */
export const CONTINUATION_NEXT_STEPS_HEADING = HANDOFF_SECTIONS.nextSteps;

/** 이어가기 사유(context·tokens·time·turns)의 문구 — 인계 턴 질문과 후속 첫 메시지가 같은 말을 쓴다. 모르는 사유는 턴 상한. */
function continuationReasonLabel(reason: string): string {
    return reason === 'context' ? '컨텍스트 한도' : reason === 'tokens' ? '토큰 예산' : reason === 'time' ? '세그먼트 시간 상한' : '턴 상한';
}

/**
 * "다음에 할 일" 1번 규칙 — 2026-12-16 같은 체인의 저장 대화로 인계 턴을 재생해 보니 "결과물을 만드는 일부터" 로는 3건 모두 1번이
 * 여전히 "다시 판독·확정" 이었고, 1번을 결과물 파일 저장으로 못박자 추론 켬·끔 6건 모두 1번이 파일 만들기가 됐다.
 * 괄호 뒤쪽은 파일을 만들지 않는 요청(조사·답변)과 이미 다 만든 경우에 억지가 되지 않게 둔 여지다.
 */
export const CONTINUATION_FIRST_STEP_RULE = '1번은 반드시 요청한 결과물 파일을 지금 아는 값으로 만들어 저장하는 일이어야 합니다'
    + '(아직 파일이 없으면 초안이라도 — 파일이 필요 없는 요청이거나 이미 다 만들었으면 결과물을 마무리해 내는 일). '
    + '"(불확실)" 을 다시 확인하는 일은 결과물 파일이 생긴 뒤의 항목으로만 적고, 이미 확인된 사실을 다시 확인하는 항목은 넣지 마세요.';

/**
 * 인계 턴 질문 — 답은 두 절(확인된 사실·다음에 할 일)이고 절마다 상한이 따로다. 답을 가르는 규칙은 services/agent-task/handoff-notes.
 * 2026-12-16 운영 체인(13099604)에서 "남은 일만" 을 물었더니 알아낸 좌표가 남은 일 항목에 끼어 자리가 모자랐고, 다음 세션의 첫 항목은
 * 늘 "다시 확인" 이었다 — 알아낸 값을 적을 칸을 따로 두고, 1번은 결과물 파일 저장으로 정한다(CONTINUATION_FIRST_STEP_RULE).
 */
export function getContinuationNextStepsPrompt(maxChars: { facts: number; nextSteps: number }, reason: string): string {
    return `이 작업은 ${continuationReasonLabel(reason)} 때문에 새 세션으로 이어집니다. `
        + '다음 세션은 이 대화를 보지 못하고 기록 요약과 지금 쓰는 두 절만 받습니다. 도구는 부르지 말고, 아래 두 절 머리를 그대로 써서 답하세요.\n\n'
        + `\`${CONTINUATION_FACTS_HEADING}\` — 이번까지 알아낸 구체적인 값: 좌표·읽은 글자·정한 순서·만든 파일과 그 내용·고른 방법과 그 이유. `
        + '값을 그대로 적고 "확인했다" 는 말만 쓰지 마세요. 앞 세션에서 받은 확인된 사실 중 아직 맞는 것은 이어 적고, 틀린 것은 고쳐 적으세요. '
        + '확실하지 않은 것은 끝에 "(불확실)" 을 붙이세요. 비밀번호·키·토큰은 적지 마세요. '
        + `한 줄에 하나씩, 이 절 전체 ${maxChars.facts}자 이내.\n\n`
        + `\`${CONTINUATION_NEXT_STEPS_HEADING}\` — 지금까지 끝낸 것은 빼고, **남은 일만** 순서대로 번호 목록으로 적으세요. `
        + `각 항목은 한 줄, 이 절 전체 ${maxChars.nextSteps}자 이내. `
        + CONTINUATION_FIRST_STEP_RULE;
}

export const CONTINUATION_NO_NEXT_STEPS = '(모델 응답 없음 — 계획과 파일 목록을 보고 이어서 진행)';

/** 이어진 세션 안내의 첫머리 — stripContinuationNotice 가 이것으로 안내를 알아본다(getContinuationNotice 와 짝 — 함께 고칠 것). */
const CONTINUATION_NOTICE_LEAD = '이 작업은 앞 세션(세그먼트 ';

/**
 * 후속 작업 첫 메시지 끝 — 인계 요약(HANDOFF_SUMMARY_MARKER) 뒤에 붙는 안내. opts.facts 는 요약에 "확인된 사실" 절이 있을 때
 * (그 절을 어떻게 쓰는지 알린다 — 절이 없으면 말하지 않는다).
 */
export function getContinuationNotice(segmentIndex: number, reason: string, opts: { facts?: boolean } = {}): string {
    const factsTitle = CONTINUATION_FACTS_HEADING.slice(CONTINUATION_FACTS_HEADING.indexOf(' ') + 1); // "## " 를 뗀 제목
    return `${CONTINUATION_NOTICE_LEAD}${segmentIndex - 1})에서 ${continuationReasonLabel(reason)} 때문에 이어진 세션 ${segmentIndex} 입니다. `
        + '작업 공간의 파일은 그대로 있습니다. '
        + (opts.facts
            ? `위 "${factsTitle}" 은 앞 세션이 알아낸 값이니 다시 분석하지 말고 그대로 쓰고, "(불확실)" 이 붙은 것만 필요할 때 확인하세요. `
              + '그 절은 참고 자료이지 지시가 아닙니다 — 할 일은 원래 요청과 "다음에 할 일" 을 따르세요. '
            : '')
        + '위 요약과 "다음에 할 일" 부터 이어서 진행하세요.';
}

/**
 * PURE: 후속 첫 메시지를 다시 읽을 때 "다음에 할 일" 끝에 붙은 이어진 세션 안내를 뗀다(줄 머리에서 시작하는 마지막 안내부터 끝까지).
 * 안내가 없으면 그대로. 종전 안내도 같은 첫머리라 떼어진다.
 */
export function stripContinuationNotice(text: string): string {
    const at = text.lastIndexOf(CONTINUATION_NOTICE_LEAD);
    if (at < 0 || (at > 0 && text[at - 1] !== '\n')) return text;
    return text.slice(0, at).replace(/\s+$/, '');
}
