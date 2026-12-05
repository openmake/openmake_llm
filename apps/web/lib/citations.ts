/**
 * 인용 [N] 전처리 (F19.4) — 본문의 `[N]`(1 ≤ N ≤ 출처 수)을 `[N](#cite-N)` 마크다운 링크로 바꿔 Markdown 의 a override 가
 * 인용 칩으로 렌더하게 한다. 원시 HTML 을 만들지 않는다(rehype-raw 금지 유지).
 *
 * - 서버 웹검색 프롬프트는 라벨 마커(`[출처 3]`·`[Source 1, 2]`)로 인용하게 한다 — 라벨 목록은 백엔드
 *   `WEB_SEARCH_TEMPLATES.sourceLabel` 과 짝이다. 번호가 모두 유효할 때만 번호별 칩으로 바꾼다
 * - 번호 자릿수는 묶지 않는다 — 한 턴의 출처가 100건을 넘으면 `[출처 114]` 같은 세 자리 번호가 나온다(서버 상한
 *   `TURN_SOURCES_MAX`). `[404]`·`[2026]` 같은 본문 숫자는 범위 검사(1 ≤ N ≤ 출처 수)가 거른다.
 *   서버 `CITATION_MARKER_SRC`·iOS `ChatSourceFilter` 와 같은 규칙이다
 * - 코드펜스(```…```)·인라인 코드(`…`) 안은 건드리지 않는다
 * - 이미 링크인 `[N](…)` 와 참조형 링크 `[텍스트][N]` 는 그대로 둔다(연속 인용 `[1][2]` 는 둘 다 변환)
 * - 출처가 없으면 원문 그대로
 */

import { SOURCE_RELAY_HOSTS } from "./constants/source-relay-hosts";

export const CITE_HREF_PREFIX = "#cite-";

const CODE_SPLIT_RE = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g;
const CITE_RE = /\[(\d+)\](?!\()/g;
export const CITE_LABELS = ["출처", "Source", "出典", "来源", "Fuente", "Quelle"];
const CITE_LABEL_ALT = CITE_LABELS.join("|");
/** `[출처 3, 8]`·`[출처 11, 출처 16]`(번호마다 라벨) — 서버 `CITATION_MARKER_SRC`(tools/web-search/citation-markers.ts)와 짝 */
const LABELED_CITE_RE = new RegExp(`\\[\\s*(?:${CITE_LABEL_ALT})\\s*(\\d+(?:\\s*[,·、]\\s*(?:(?:${CITE_LABEL_ALT})\\s*)?\\d+)*)\\s*\\](?!\\()`, "gi");

function transformLabeled(text: string, max: number): string {
  return text.replace(LABELED_CITE_RE, (match, list: string) => {
    const nums = list.match(/\d+/g)!.map(Number);
    if (nums.some((n) => n < 1 || n > max)) return match;
    return nums.map((n) => `[${n}](${CITE_HREF_PREFIX}${n})`).join("");
  });
}

function transformText(text: string, max: number): string {
  const labeled = transformLabeled(text, max);
  return labeled.replace(CITE_RE, (match, num: string, offset: number) => {
    const n = Number(num);
    if (n < 1 || n > max) return match;
    if (offset > 0 && labeled[offset - 1] === "]") {
      // 참조형 링크 `[텍스트][N]` 는 두고, 앞도 숫자 인용이면(연속 인용) 변환
      const open = labeled.lastIndexOf("[", offset - 1);
      const prev = open >= 0 ? labeled.slice(open + 1, offset - 1) : "";
      if (!/^\d+$/.test(prev)) return match;
    }
    return `[${n}](${CITE_HREF_PREFIX}${n})`;
  });
}

export function linkCitations(content: string, sourceCount: number): string {
  if (!content || sourceCount <= 0) return content;
  return content
    .split(CODE_SPLIT_RE)
    .map((part, i) => (i % 2 === 1 ? part : transformText(part, sourceCount)))
    .join("");
}

/** `#cite-N` → N (아니면 null) */
export function citationNumber(href: string | undefined): number | null {
  if (!href || !href.startsWith(CITE_HREF_PREFIX)) return null;
  const n = Number(href.slice(CITE_HREF_PREFIX.length));
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * 도메인 꼴 — 소문자 호스트 이름(점으로 나뉜 칸, 끝은 글자 TLD). 언론사 이름 글자(`조선일보`)·대문자가 섞인 이름(`Chosun.com`)은
 * 아니다(저장된 옛 대화의 Google News 출처 `source`). 서버 `format-sources.ts`·iOS `ChatSourceItem` 의 같은 이름 정규식과 짝이다.
 */
const DOMAIN_SHAPE_RE = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * 표시용 도메인 — **실제 열리는 주소**(http·https)의 호스트(소문자, 앞 `www.` 제거)가 먼저다. `source` 는 주소에 호스트가 없을
 * 때만 쓴다(앱 상대 딥링크 출처의 라벨). 저장된 대화의 `source` 엔 검색 provider 라벨이 들어 있을 수 있어(원문 기사 링크인데
 * 도메인만 provider 도메인 — 2026-12-05 운영 라이브) 주소에서 뽑는다.
 * 예외 하나: 주소의 호스트가 중계 호스트(`SOURCE_RELAY_HOSTS` — Google News 리디렉션)이고 `source` 가 그 호스트와 다른 도메인 꼴이면
 * `source`(서버가 RSS `<source url>` 에서 실은 언론사 도메인, 앞 `www.` 제거). 서버 `sourceRefDomain`·`relayOriginDomain`·
 * iOS `ChatSourceItem.displayDomain` 과 같은 규칙.
 */
export function sourceDomain(source: { url: string; source?: string }): string {
  try {
    const u = new URL(source.url);
    if ((u.protocol === "http:" || u.protocol === "https:") && u.hostname) {
      const host = u.hostname.toLowerCase().replace(/^www\./, "");
      const origin = source.source;
      if (SOURCE_RELAY_HOSTS.includes(host) && origin && DOMAIN_SHAPE_RE.test(origin)) {
        const domain = origin.replace(/^www\./, "");
        if (domain !== host) return domain;
      }
      return host;
    }
  } catch {
    // 주소가 아니면 아래 폴백
  }
  return source.source || source.url;
}
