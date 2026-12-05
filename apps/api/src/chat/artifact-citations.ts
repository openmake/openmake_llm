/**
 * 아티팩트 본문의 인용 표시를 저장 전에 결정적으로 푼다.
 *
 * 채팅 본문의 `[출처 N]` 은 웹이 그 메시지의 출처 배열로 칩을 만든다(`apps/web/lib/citations.ts`). 아티팩트는 채팅 밖으로 나간다
 * (패널·갤러리·게시 뷰어·다운로드·복사) — 출처 배열을 모르는 자리라 `[출처 1]` 이 죽은 글자로 남았다(2026-12-05 운영 v1.162.9
 * 라이브: 보고서 아티팩트 안의 `[출처 1]`·`[출처 9]`). 그래서 문서 자체에 주소를 넣는다:
 * 인용 → `[\[N\]](주소)` 링크, 문서 끝에 인용된 출처 목록(문서에 이미 출처 머리줄이 있으면 목록은 생략).
 *
 * - 마크다운 문서형만 — `kind=markdown`, 또는 `kind=code`·`lang=markdown|md`(긴 ```markdown 펜스가 code 로 저장된다).
 *   코드·HTML·보고서 템플릿(reportdata → html) 아티팩트는 건드리지 않는다.
 * - 번호는 그 턴의 출처 배열(assistant 행 `sources` 에 저장될 것과 같은 것)의 `n` 으로 찾는다 — 없는 번호는 그대로 둔다(범위 검사).
 * - 라벨 인용(`[출처 3]`·`[Source 1, 2]` — `CITATION_MARKER_SRC`)을 먼저, 그다음 라벨 없는 `[N]`(웹 `linkCitations` 와 같은 순서).
 *   라벨 인용은 번호가 하나라도 없으면 통째로 둔다(웹 칩과 같은 규칙). 라벨 없는 `[N]` 은 문서의 다른 대괄호와 섞이므로 더 좁힌다 —
 *   앞 글자가 식별자(`arr[1]`), 줄 머리의 참조 정의(`[1]: …`), 이미 링크(`[1](…)`), 참조형 링크(`[글][1]`)면 두지 않는다.
 * - 코드펜스·인라인 코드 안은 건드리지 않는다.
 * - 주소가 http·https 인 출처만 링크로 바꾼다(앱 상대 딥링크는 문서 밖에서 열리지 않는다). 그런 번호의 인용은 글자 그대로 두고
 *   목록에 제목만 싣는다 — 글자가 목록의 같은 번호를 가리킨다.
 *
 * @module chat/artifact-citations
 */
import { CITATION_MARKER_SRC, SOURCE_LABEL_ALT } from '../tools/web-search/citation-markers';
import { WEB_SEARCH_TEMPLATES, getLocalizedTemplate, sourceListItem } from '../sockets/ws-chat-locales';
import type { SearchSourceRef } from '../tools/web-search/types';

/**
 * 건드리지 않는 구간 — 코드펜스(```…```, 닫히지 않으면 끝까지)·인라인 코드(웹 `citations.ts` 의 CODE_SPLIT_RE 와 같다)에 더해,
 * 문서에 영구히 남는 변환이라 주소 안도 막는다: 링크 대상 `](…)`·자동 링크 `<https://…>`·맨 주소. split 결과의 홀수 칸이 이 구간이다.
 */
const PROTECTED_SPLIT_RE = /(```[\s\S]*?(?:```|$)|`[^`\n]*`|\]\([^)\n]*\)|<https?:\/\/[^>\s]*>|https?:\/\/[^\s<>()]+)/g;
const LABELED_RE = new RegExp(`${CITATION_MARKER_SRC}(?!\\()`, 'gi');
const BARE_RE = /\[(\d+)\](?!\()/g;
/** 라벨 없는 `[N]` 앞에 오면 인용이 아니다 — 배열·식별자 첨자(`arr[1]`·`x_2[3]`·`$a[1]`) */
const IDENT_BEFORE_RE = /[A-Za-z0-9_$]/;
/** 문서에 이미 출처 머리줄(제목 `#`·굵은 글씨 `**`)이 있으면 목록을 덧붙이지 않는다 — 7개 언어 라벨 */
const SOURCE_HEADER_RE = new RegExp(`(^|\\n)[ \\t]*(#{1,6}[ \\t]*|\\*\\*[ \\t]*)(?:${SOURCE_LABEL_ALT})`, 'i');
const DOCUMENT_CODE_LANGS = new Set(['markdown', 'md']);

export interface ArtifactCitationInput {
    kind: string;
    lang: string | null;
    content: string;
    /** 그 턴의 출처 배열 — 없거나 비면 아무것도 하지 않는다 */
    sources: readonly SearchSourceRef[] | undefined;
    /** 답변 언어 — 목록 머리줄 라벨(`WEB_SEARCH_TEMPLATES.sourceLabel`) */
    language?: string;
}

/** 인용을 풀어 넣을 문서형 아티팩트인가 — 마크다운 문서만(코드·HTML·보고서 템플릿 제외) */
export function isDocumentArtifact(kind: string, lang: string | null | undefined): boolean {
    if (kind === 'markdown') return true;
    return kind === 'code' && !!lang && DOCUMENT_CODE_LANGS.has(lang.toLowerCase().trim());
}

function isWebUrl(url: string): boolean {
    try {
        const u = new URL(url);
        return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
        return false;
    }
}

/** 링크 대상 — 마크다운 링크를 끊거나 인용으로 다시 읽힐 글자(공백·괄호·꺾쇠·대괄호)만 퍼센트 인코딩한다 */
function linkDestination(url: string): string {
    // encodeURIComponent 는 괄호를 그대로 두므로 ASCII 는 직접 %XX 로 바꾼다
    return url.replace(/[\s()<>[\]]/g, (c) => {
        const code = c.charCodeAt(0);
        return code < 0x80 ? `%${code.toString(16).toUpperCase().padStart(2, '0')}` : encodeURIComponent(c);
    });
}

/** 링크 글자 — 대괄호·역슬래시를 이스케이프하고 줄바꿈은 공백으로 */
function linkText(text: string): string {
    return text.replace(/\s*\n\s*/g, ' ').replace(/[\\[\]]/g, (c) => `\\${c}`);
}

/**
 * 마크다운 문서형 아티팩트의 인용을 링크로 바꾸고, 인용된 출처 목록을 문서 끝에 붙인다.
 * `linked` = 링크로 바꾼 인용 번호 개수(목록만 붙은 경우는 0) — `changed` 가 false 면 `content` 는 입력 그대로다.
 */
export function linkArtifactCitations(input: ArtifactCitationInput): { content: string; linked: number; changed: boolean } {
    const { content, sources } = input;
    const unchanged = { content, linked: 0, changed: false };
    if (!content || !sources?.length || !isDocumentArtifact(input.kind, input.lang)) return unchanged;
    const byNum = new Map<number, SearchSourceRef>();
    for (const s of sources) if (Number.isInteger(s.n) && s.n > 0 && !byNum.has(s.n)) byNum.set(s.n, s);

    const cited = new Set<number>();
    let linked = 0;
    /** 번호 → 링크(웹 주소일 때) 또는 null(주소가 문서 밖에서 열리지 않음 — 글자로 둔다) */
    const linkFor = (n: number): string | null => {
        const s = byNum.get(n)!;
        return isWebUrl(s.url) ? `[\\[${n}\\]](${linkDestination(s.url)})` : null;
    };

    const transform = (text: string): string => {
        const labeled = text.replace(LABELED_RE, (match: string) => {
            const nums = (match.match(/\d+/g) ?? []).map(Number);
            if (nums.length === 0 || nums.some((n) => !byNum.has(n))) return match;
            nums.forEach((n) => cited.add(n));
            const links = nums.map(linkFor);
            if (links.some((l) => l === null)) return match;
            linked += nums.length;
            return links.join('');
        });
        return labeled.replace(BARE_RE, (match: string, num: string, offset: number) => {
            const n = Number(num);
            if (!byNum.has(n)) return match;
            const before = offset > 0 ? labeled[offset - 1] : '';
            if (IDENT_BEFORE_RE.test(before)) return match;
            const lineStart = labeled.lastIndexOf('\n', offset - 1) + 1;
            if (labeled[offset + match.length] === ':' && /^ {0,3}$/.test(labeled.slice(lineStart, offset))) return match;
            if (before === ']') {
                // 참조형 링크 `[글][N]` 는 두고, 앞도 숫자 인용이면(연속 인용 `[1][2]`) 바꾼다 — 웹 linkCitations 와 같다
                const open = labeled.lastIndexOf('[', offset - 1);
                const prev = open >= 0 ? labeled.slice(open + 1, offset - 1) : '';
                if (!/^\d+$/.test(prev)) return match;
            }
            cited.add(n);
            const link = linkFor(n);
            if (link === null) return match;
            linked += 1;
            return link;
        });
    };

    let out = content
        .split(PROTECTED_SPLIT_RE)
        .map((part, i) => (i % 2 === 1 ? part : transform(part)))
        .join('');
    if (cited.size === 0) return unchanged;

    if (!SOURCE_HEADER_RE.test(out)) {
        const label = getLocalizedTemplate(WEB_SEARCH_TEMPLATES, input.language || 'en').sourceLabel;
        const entries = [...cited].sort((a, b) => a - b).map((n) => {
            const s = byNum.get(n)!;
            const title = linkText(s.title || s.url);
            return isWebUrl(s.url)
                ? sourceListItem('numbered', { n: String(n), title, url: linkDestination(s.url) })
                : `- **${n}.** ${title}`;
        });
        out = `${out.trimEnd()}\n\n---\n\n**${label}**\n${entries.join('\n')}`;
    }
    return { content: out, linked, changed: out !== content };
}
