/**
 * 대화에 연결된 자료를 작업에 넘기는 글 — 목표 메시지 끝에 붙는다(services/chat-service/delegate-turn-context 가 만들고
 * agent-task/task-inputs 가 붙인다).
 *
 * 안쪽 글(근거·지침)은 통합이 채팅용으로 만든 것 그대로다. 채팅과 다른 점만 앞에 적는다: `[N]` 은 이 글에서만 통하는 번호라
 * 파일로 남는 결과물에는 문서 이름을 적어야 하고, 작업에는 이 자료를 더 찾는 도구가 없다.
 *
 * @module prompts/agent-task-turn-context
 */

/** 경계 태그 — 사용자가 쓴 목표가 어디서 끝나는지도 이 태그로 가른다(userWrittenGoal) */
export const TASK_TURN_CONTEXT_TAG = 'delegating_conversation_context';

const OPENING = `<${TASK_TURN_CONTEXT_TAG}>`;
const CLOSING = `</${TASK_TURN_CONTEXT_TAG}>`;
const ANY_TAG = new RegExp(`<\\s*(/?)\\s*${TASK_TURN_CONTEXT_TAG}\\s*>`, 'gi');
/** 닫히지 않은 자료의 글 — 줄이 접힌 요약이면 그 줄 끝까지(뒤는 수행한 호출과 인계 노트다), 아니면 글 끝까지 */
const UNCLOSED = new RegExp(`${OPENING}(?:\\n[\\s\\S]*|[^\\n]*)`, 'g');

const NOTE = {
    ko: [
        '## 이 작업을 맡긴 대화에 연결된 자료',
        '아래는 작업을 맡길 때 그 대화에 연결된 자료에서 목표로 찾은 근거와, 자료 소유자가 적어 둔 안내입니다.',
        '- 목표와 관계있는 내용은 이 근거를 먼저 쓰세요. 일부만 발췌한 것이고, 작업 중에 이 자료를 더 찾는 도구는 없습니다.',
        '- `[N]` 번호는 이 글에서만 통합니다. 파일이나 최종 답변에 출처를 적을 때는 번호 대신 문서 이름을 쓰세요.',
        '- 목표에 필요한 내용이 여기 없으면 없다고 밝히세요.',
    ],
    en: [
        '## Material connected to the conversation that delegated this task',
        'Below is the evidence found for this goal in the material connected to that conversation at the time of delegation, and guidance written by its owner.',
        '- Prefer this evidence for anything related to the goal. These are excerpts, and there is no tool to search this material further during the task.',
        '- The `[N]` numbers only have meaning in this text. When you cite a source in a file or in the final answer, write the document name instead of the number.',
        '- If something the goal needs is not here, say so.',
    ],
} as const;

/** PURE: 넘길 글을 만든다. 넘길 것이 없으면 '' */
export function buildTaskTurnContext(parts: { evidence: string; instructions: string; userLang: string }): string {
    // 문서에 적힌 같은 태그가 경계를 닫지 못하게 한다
    const body = [parts.instructions, parts.evidence].map((s) => s.trim()).filter(Boolean).join('\n\n').replace(ANY_TAG, `[$1${TASK_TURN_CONTEXT_TAG}]`);
    if (!body) return '';
    const note = NOTE[parts.userLang.toLowerCase().startsWith('ko') ? 'ko' : 'en'];
    return `${OPENING}\n${note.join('\n')}\n\n${body}\n${CLOSING}`;
}

const WITHDRAWN = {
    ko: '작업을 맡길 때 이 자리에 대화에 연결된 자료가 있었지만, 지금은 그 자료를 읽을 수 없어 뺐습니다. 이 자료에 기댄 내용은 확인할 수 없다고 밝히세요.',
    en: 'Material connected to the delegating conversation was here when the task was delegated. It can no longer be read, so it was removed. Say that anything relying on it cannot be verified.',
} as const;

/** PURE: 넘겼던 자료를 뺀 자리에 남기는 글 — 모델이 있던 근거를 지어내 잇지 않게 뺐다고 알린다 */
export function buildWithdrawnTurnContext(userLang: string): string {
    return `${OPENING}\n${WITHDRAWN[userLang.toLowerCase().startsWith('ko') ? 'ko' : 'en']}\n${CLOSING}`;
}

/**
 * PURE: 메시지에 붙은 연결된 자료의 글을 바꾼다. 없으면 그대로다 — 목표 끝에 붙고 안쪽 글의 같은 태그는 만들 때 바꿔 두어, 마지막 여는 태그부터 그 글이다.
 * 닫는 태그가 없으면 앞머리만 남은 조각이다(종전의 인계 요약은 목표를 자료까지 한 줄로 접어 앞 몇백 자를 옮겼고, 저장된 대화에 남아 있을 수 있다).
 */
export function replaceTaskTurnContext(message: string, replacement: string): string {
    const from = message.lastIndexOf(OPENING);
    if (from < 0) return message;
    const to = message.indexOf(CLOSING, from);
    // 바꿀 글을 함수로 준다 — 문자열로 주면 그 안의 `$` 를 치환 기호로 읽는다
    return to < 0 ? message.replace(UNCLOSED, () => replacement) : message.slice(0, from) + replacement + message.slice(to + CLOSING.length);
}

/** PURE: 목표 메시지에서 사용자가 준 부분 — 연결된 자료의 글을 사용자의 요청으로 읽지 않게 잘라 낸다 */
export function userWrittenGoal(goalMessage: string): string {
    const at = goalMessage.indexOf(OPENING);
    return at < 0 ? goalMessage : goalMessage.slice(0, at);
}
