/**
 * 설치 도구가 채팅 답변에 그대로 싣는 조각 — 확인 링크(웹은 카드로 그린다)와 후보 목록.
 * 이름·설명은 남의 저장소에서 온 글이므로 마크다운이 될 수 있는 글자를 뺀 뒤 싣는다.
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

/** 확인할 계획 한 건 */
export function planAnswer(id: string, plan: InstallPlan, language: string | undefined): string {
    const t = textOf(language);
    const kind = differsFromSource(plan) ? 'differs' : plan.mode;
    const link = `[${kind === 'current' ? t.openCurrent : t.open}](${INSTALL_PAGE_PATH}/${id})`;
    return `${fill(t[kind], { name: titleOf(plan), parts: partsOf(plan, t, kind === 'differs') })}\n\n${link}`;
}

/** 이 주소로 열리는 설치 화면 — 괄호는 encodeURIComponent 가 남겨 두어 링크를 일찍 닫는다 */
const pageLink = (label: string, address: string): string =>
    `[${label}](${INSTALL_PAGE_PATH}?address=${encodeURIComponent(address).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'))})`;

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

/** 앞 답변이 낸 후보 목록 — 번호·이름으로 답한 다음 턴이 읽는다 */
export function installChoicesIn(answer: string | undefined): { address: string; names: string[] } | null {
    const text = answer ?? '';
    for (const link of text.matchAll(CHOICES_LINK_RE)) {
        // 목록은 링크 바로 앞 문단이다 — 모델이 쓴 번호 목록과 섞지 않는다
        const list = text.slice(0, link.index).split(/\n{2,}/).at(-2) ?? '';
        const names = [...list.matchAll(CHOICE_LINE_RE)].filter((m, i) => Number(m[1]) === i + 1).map((m) => m[2]);
        try {
            if (names.length > 0) return { address: decodeURIComponent(link[1]), names };
        } catch { /* 깨진 주소 */ }
    }
    return null;
}
