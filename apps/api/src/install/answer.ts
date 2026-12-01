/**
 * 설치 도구가 채팅 답변에 그대로 싣는 조각 — 확인 링크(웹은 카드로 그린다)와 후보 목록.
 * 이름·설명은 남의 저장소에서 온 글이므로 마크다운이 될 수 있는 글자를 뺀 뒤 싣는다.
 * 링크는 무엇을 설치하려던 것인지(주소·고른 이름)를 함께 담는다 — 다음 턴이 답변만 보고 그 호출을 되살린다.
 *
 * @module install/answer
 */
import { INSTALL_ANSWER, INSTALL_PAGE_PATH, UNVERSIONED } from '../config/install';
import { INSTALL_ANSWER_TEXT, type InstallAnswerText } from './answer-locales';
import type { InstallChoices, InstallComponentKind, InstallPlan } from './types';

const textOf = (language: string | undefined): InstallAnswerText => INSTALL_ANSWER_TEXT[(language ?? '').toLowerCase().split('-')[0]] ?? INSTALL_ANSWER_TEXT.en;

const fill = (template: string, values: Record<string, string | number>): string =>
    template.replace(/\{(\w+)\}/g, (whole, key: string) => (key in values ? String(values[key]) : whole));

/** 남의 글 한 줄 — 링크·이미지·강조·HTML 이 될 수 있는 글자와 주소를 뺀다 */
export function plainLine(text: string, max: number): string {
    const flat = text
        .replace(/(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.)\S*/gi, '')
        .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
        .replace(/[[\]()<>{}*`~|\\!$^"]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/** 후보 목록에 적는 이름 — 다음 턴이 이 글자로 고른다 */
export const choiceLabel = (name: string): string => plainLine(name, INSTALL_ANSWER.NAME_MAX_CHARS);

/** 고른 구성요소 수 — 종류별. `changedOnly` 면 원본과 다른 것만 */
function partsOf(plan: InstallPlan, t: InstallAnswerText, changedOnly: boolean): string {
    const count = (kind: InstallComponentKind): number =>
        plan.components.filter((c) => c.kind === kind && !c.blocked && c.selected && (!changedOnly || c.change === 'changed')).length;
    const parts = (['skill', 'agent', 'mcp'] as const).map((kind) => [kind, count(kind)] as const).filter(([, n]) => n > 0).map(([kind, n]) => fill(t[kind], { n }));
    return parts.length > 0 ? parts.join(', ') : t.nothingSelectable;
}

const titleOf = (plan: InstallPlan): string => {
    const name = plainLine(plan.extension.name, INSTALL_ANSWER.NAME_MAX_CHARS);
    // 선언에 버전이 없는 저장소는 자리 표시 버전을 갖는다 — 보여 주지 않는다
    return plan.extension.version === UNVERSIONED ? name : `${name} ${plainLine(plan.extension.version, INSTALL_ANSWER.NAME_MAX_CHARS)}`;
};

/** 원본은 같은 판인데 설치된 내용이 다르다 — 설치한 뒤 고쳤거나 예전 설치기가 쓴 내용 */
export const differsFromSource = (plan: InstallPlan): boolean => plan.mode === 'current' && plan.components.some((c) => c.selected && c.change === 'changed');

/** 무엇을 설치하려던 것인지 — 설치 도구의 인자 */
export interface InstallAsk {
    address: string;
    choice?: string;
}

/** 링크에 싣는 인자 — 괄호는 encodeURIComponent 가 남겨 두어 링크를 일찍 닫는다 */
const askQuery = ({ address, choice }: InstallAsk): string =>
    Object.entries({ address, ...(choice ? { choice } : {}) })
        .map(([key, value]) => `${key}=${encodeURIComponent(value).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'))}`)
        .join('&');

/** 이 주소로 열리는 설치 화면 */
const pageLink = (label: string, address: string): string => `[${label}](${INSTALL_PAGE_PATH}?${askQuery({ address })})`;

/** 확인할 계획 한 건 — 주소의 `?…` 에는 접속 값이 있을 수 있어 싣지 않는다(계획이 이미 갖고 있다) */
export function planAnswer(id: string, plan: InstallPlan, asked: InstallAsk, language: string | undefined): string {
    const t = textOf(language);
    const kind = differsFromSource(plan) ? 'differs' : plan.mode;
    const query = askQuery({ address: asked.address.split('?')[0], ...(asked.choice ? { choice: choiceLabel(asked.choice) } : {}) });
    const link = `[${kind === 'current' ? t.openCurrent : t.open}](${INSTALL_PAGE_PATH}/${id}?${query})`;
    return `${fill(t[kind], { name: titleOf(plan), parts: partsOf(plan, t, kind === 'differs') })}\n\n${link}`;
}

/** 읽지 못한 원본 — 접근 토큰을 넣을 설치 화면을 알린다 */
export function accessAnswer(address: string, code: string, language: string | undefined): string {
    const t = textOf(language);
    const name = plainLine(address.replace(/^[a-z+]+:\/\//i, ''), INSTALL_ANSWER.NAME_MAX_CHARS);
    return `${fill(code === 'GITHUB_RATE_LIMITED' ? t.limited : t.unreadable, { name })}\n\n${pageLink(t.openPage, address)}`;
}

/** 하나로 정해지지 않은 주소 — 고를 목록 */
export function choicesAnswer(address: string, found: InstallChoices, language: string | undefined): string {
    const t = textOf(language);
    const shown = found.choices.slice(0, INSTALL_ANSWER.MAX_CHOICES);
    const lines = shown.map((c, i) => {
        const about = c.description ? plainLine(c.description, INSTALL_ANSWER.DESCRIPTION_MAX_CHARS) : '';
        return `${i + 1}. **${choiceLabel(c.name)}**${about ? ` — ${about}` : ''}`;
    });
    const rest = found.choices.length - shown.length;
    return [
        fill(t.choices, { name: plainLine(found.name, INSTALL_ANSWER.NAME_MAX_CHARS) }),
        [...lines, ...(rest > 0 ? [`- ${fill(t.more, { n: rest })}`] : [])].join('\n'),
        pageLink(t.choose, address),
    ].join('\n\n');
}

const CHOICES_LINK_RE = new RegExp(`\\]\\(${INSTALL_PAGE_PATH}\\?address=([^)\\s]+)\\)`, 'g');
const CHOICE_LINE_RE = /^(\d{1,3})\. \*\*(.+?)\*\*/gm;
const INSTALL_LINK_LINE_RE = new RegExp(`^\\[[^\\]\\n]+\\]\\(${INSTALL_PAGE_PATH}(?:/|\\?address=)[^)\\s]+\\)[ \\t]*$`, 'm');
const INSTALL_ASK_LINK_RE = new RegExp(`^\\[[^\\]\\n]+\\]\\(${INSTALL_PAGE_PATH}(/[\\w-]+)?\\?([^)\\s]+)\\)$`);

/** 답변에 적힌 후보 목록 */
export interface OfferedChoices {
    address: string;
    names: string[];
}

/** 앞 답변이 낸 후보 목록 — 번호·이름으로 답한 다음 턴이 읽는다 */
export function installChoicesIn(answer: string | undefined): OfferedChoices | null {
    const text = answer ?? '';
    // 이력은 클라이언트가 보낸 값일 수 있다 — 여기서 만들 수 없는 크기는 읽지 않는다
    for (const link of [...text.matchAll(CHOICES_LINK_RE)].slice(0, INSTALL_ANSWER.MAX_CHOICES)) {
        // 목록은 링크 바로 앞 문단이다 — 모델이 쓴 번호 목록과 섞지 않는다
        const list = text.slice(0, link.index).split(/\n{2,}/).at(-2) ?? '';
        const names = listIn(list);
        if (names.length === 0 || names.length > INSTALL_ANSWER.MAX_CHOICES || names.some((n) => n.length > INSTALL_ANSWER.NAME_MAX_CHARS)) continue;
        try {
            return { address: decodeURIComponent(link[1]), names };
        } catch { /* 깨진 주소 */ }
    }
    return null;
}

/** 설치 답변인가 — 확인 카드나 설치 화면 링크가 한 줄을 차지한다 */
export const isInstallAnswer = (answer: string): boolean => INSTALL_LINK_LINE_RE.test(answer);

/** 답변에 실린 설치 도구의 결과 하나 — 무엇으로 불렀고 무엇이 나왔나 */
export interface ToldInstall {
    asked: InstallAsk;
    /** 어느 언어의 대화에도 섞이지 않게 값으로만 적는다 */
    result: { status: 'review' | 'choose' | 'needs_access'; name?: string; choices?: string[] };
}

const listIn = (paragraph: string): string[] => [...paragraph.matchAll(CHOICE_LINE_RE)].filter((m, i) => Number(m[1]) === i + 1).map((m) => m[2]);

/**
 * 설치 답변을 도구의 결과와 글로 나눈다 — 모델이 보는 이력에서 그 턴을 도구를 부른 턴으로 되살리기 위해서다.
 * 결과가 글로만 남아 있으면 모델은 도구를 부르지 않고 그 글을 흉내 낸다(없는 계획의 확인 링크까지 지어낸다).
 * 글은 모델이 쓴 것이고, 없으면 사용자가 본 글에서 링크만 뺀 것이다.
 */
export function splitInstallAnswer(answer: string): { told: ToldInstall[]; text: string } | null {
    const told: ToldInstall[] = [];
    const text: string[] = [];
    const shown: string[] = [];
    // 문단은 앞의 빈 줄과 함께 둔다 — 남는 글은 들여쓰기까지 그대로다
    for (const paragraph of answer.split(/(?<!\n)(?=\n\n)/)) {
        const link = INSTALL_ASK_LINK_RE.exec(paragraph.trim());
        const asked = new URLSearchParams(link?.[2]);
        const address = asked.get('address');
        if (!link || !address) {
            text.push(paragraph);
            continue;
        }
        // 링크 바로 앞 문단이 그 결과의 글이다 — 후보 목록은 제목과 목록 두 문단
        const choices = listIn(text.at(-1) ?? '');
        const head = text.splice(choices.length > 0 ? -2 : -1);
        shown.push(...head);
        const name = /\*\*(.+?)\*\*/.exec(head[0] ?? '')?.[1];
        const choice = asked.get('choice');
        told.push({
            asked: { address, ...(choice ? { choice } : {}) },
            result: { status: link[1] ? 'review' : choices.length > 0 ? 'choose' : 'needs_access', ...(name ? { name } : {}), ...(choices.length > 0 ? { choices } : {}) },
        });
    }
    return told.length > 0 && told.length <= INSTALL_ANSWER.MAX_CHOICES ? { told, text: text.join('').trim() || shown.join('').trim() } : null;
}
