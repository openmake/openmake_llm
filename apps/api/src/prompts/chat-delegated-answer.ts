/**
 * 작업을 맡긴 턴의 답변 — 무엇을 맡겼는지, 맡긴 때의 상태, 사용자가 할 일만 적는다. 모델에게 쓰게 하면 아직 하지 않은 일(판독 결과·장수)을
 * 했다고 적는다. 모델이 쓴 글이 아니므로 다음 턴 이력에는 도구를 부른 턴으로 되살려 넣는다(external-messages) — 글로 남기면 모델이
 * 도구를 부르지 않고 이 모양만 흉내 낸다.
 *
 * @module prompts/chat-delegated-answer
 */
import { resolvePromptLocale } from '../chat/language-policy';

/** 작업 화면·승인함 주소 — 웹 라우트와 같다 */
const TASK_PAGE_PATH = '/agent-tasks';
const APPROVALS_PAGE_PATH = '/approvals';
/** 답변에 적는 목표 글자 수 — 긴 지시문은 앞부분만 */
const GOAL_EXCERPT_CHARS = 80;

export interface DelegatedAnswerInput {
    taskId: string;
    goal: string;
    /** 위임 결과 상태 — started·queued·duplicate */
    status: string;
    /** 작업 공간으로 넘긴 첨부 이름 */
    attachments: readonly string[];
    /** 도구를 실행하기 전에 사용자 승인을 받는 작업인가 */
    needsApproval: boolean;
    /** 사용자가 웹 검색을 켰는데 검색하지 않고 맡긴 턴인가 */
    webSearchOn?: boolean;
}

const TEXT = {
    ko: {
        head: '요청하신 일을 에이전트 작업으로 맡겼어요. 아직 결과는 나오지 않았어요.',
        duplicate: '같은 요청을 방금 맡긴 작업이 있어 새로 만들지 않았어요. 그 작업이 이어서 처리해요.',
        goal: '맡긴 일',
        attachments: '함께 넘긴 첨부',
        state: '지금 상태',
        started: '시작함',
        queued: '차례를 기다리는 중',
        existing: '이미 맡긴 작업',
        search: '웹 검색',
        searchByTask: '이 답변에서는 검색하지 않았어요. 필요한 검색은 맡긴 작업이 해요.',
        todo: '하실 일',
        approve: '작업이 명령을 실행하기 전에 승인을 요청해요. 작업 카드에 "승인 대기"가 보이면 카드나 승인함에서 승인해 주세요. 승인하기 전에는 다음으로 넘어가지 않아요.',
        nothing: '없어요. 끝나면 작업 카드에서 결과 파일을 받을 수 있어요.',
        openTask: '작업 보기',
        openApprovals: '승인함 열기',
    },
    en: {
        head: 'I handed this over to an agent task. There is no result yet.',
        duplicate: 'You just handed over the same request, so I did not create another task. The existing one continues.',
        goal: 'Handed over',
        attachments: 'Attachments passed along',
        state: 'Status now',
        started: 'started',
        queued: 'waiting for its turn',
        existing: 'already handed over',
        search: 'Web search',
        searchByTask: 'not used for this reply. The task searches when it needs to.',
        todo: 'What you need to do',
        approve: 'The task asks for approval before it runs commands. When the task card shows "Awaiting approval", approve it there or in the approvals page. It does not move on until you do.',
        nothing: 'nothing. When it finishes, download the result files from the task card.',
        openTask: 'Open task',
        openApprovals: 'Open approvals',
    },
} as const;

const localeOf = (lang: string | undefined): keyof typeof TEXT => (resolvePromptLocale(lang ?? 'ko') === 'ko' ? 'ko' : 'en');

const MARKDOWN_SPECIAL_RE = /[\\`*_[\]<>|~&]/g;

/** 사용자가 쓴 글(목표·파일 이름)을 글자 그대로 보이게 한다 — 링크·HTML·굵은 글씨로 읽히거나 아래 작업 링크를 흉내 내지 못한다 */
const plain = (text: string): string => text.replace(/\s+/g, ' ').trim().replace(MARKDOWN_SPECIAL_RE, '\\$&');

function excerptOf(goal: string): string {
    const chars = Array.from(goal.replace(/\s+/g, ' ').trim());
    return plain(chars.length > GOAL_EXCERPT_CHARS ? `${chars.slice(0, GOAL_EXCERPT_CHARS).join('').trimEnd()}…` : chars.join(''));
}

/** 맡긴 턴의 답변 글 */
export function getDelegatedAnswer(input: DelegatedAnswerInput, lang: string | undefined): string {
    const t = TEXT[localeOf(lang)];
    const duplicate = input.status === 'duplicate';
    const links = [`[${t.openTask}](${TASK_PAGE_PATH}?task=${encodeURIComponent(input.taskId)})`, ...(input.needsApproval ? [`[${t.openApprovals}](${APPROVALS_PAGE_PATH})`] : [])];
    return [
        duplicate ? t.duplicate : t.head,
        [
            `- **${t.goal}**: ${excerptOf(input.goal)}`,
            ...(input.attachments.length > 0 ? [`- **${t.attachments}**: ${input.attachments.map(plain).join(', ')}`] : []),
            `- **${t.state}**: ${duplicate ? t.existing : input.status === 'queued' ? t.queued : t.started}`,
            ...(input.webSearchOn ? [`- **${t.search}**: ${t.searchByTask}`] : []),
            `- **${t.todo}**: ${input.needsApproval ? t.approve : t.nothing}`,
        ].join('\n'),
        links.join(' · '),
    ].join('\n\n');
}

const HEADS: readonly string[] = Object.values(TEXT).flatMap((t) => [t.head, t.duplicate]);
/** 이 파일이 쓴 링크만 — 이스케이프한 목표 글의 `\\](` 는 링크가 아니다 */
const TASK_LINK_RE = new RegExp(`(?<!\\\\)\\]\\(${TASK_PAGE_PATH}\\?task=([^)\\s]+)\\)`);

/** PURE: 이력의 답변이 맡긴 턴의 답변이면 그 작업 id 와 앞에 모델이 쓴 글, 아니면 null */
export function splitDelegatedAnswer(answer: string): { taskId: string; before: string } | null {
    const at = Math.max(...HEADS.map((h) => answer.lastIndexOf(h)));
    if (at < 0) return null;
    const link = TASK_LINK_RE.exec(answer.slice(at));
    return link ? { taskId: decodeURIComponent(link[1]), before: answer.slice(0, at).trim() } : null;
}
