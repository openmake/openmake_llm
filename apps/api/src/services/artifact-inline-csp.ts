/**
 * 게시 문서에 이미 적혀 있는 인라인 스크립트·이벤트 핸들러를 CSP 해시로 바꾼다(artifact-viewer-service 전용).
 *
 * 핸들러(`onclick="…"`)는 해시만으로는 허용되지 않고 `'unsafe-hashes'` 가 함께 있어야 한다. 이름과 달리 `'unsafe-inline'`
 * 처럼 모든 인라인 코드를 열지 않는다 — 여기서 뽑은 글자와 똑같은 핸들러만 실행된다.
 *
 * **문서의 태그에 적힌 것만** 뽑는다. 스크립트 안 문자열(`innerHTML = '<button onclick=…>'`)·주석·다른 속성의 값에 든 것은
 * 뽑지 않는다 — 그 자리에는 아티팩트가 담은 남의 데이터도 들어 있어, 해시를 만들면 데이터 속 핸들러까지 허용하게 된다.
 *
 * 태그는 HTML 파서 대신 앞에서부터 한 번 훑는다. jsdom 은 태그가 깊게 겹친 문서(2만 겹) 하나에 십여 초를 쓰며 서버를 멈춘다.
 * 브라우저와 다르게 읽은 자리는 해시가 맞지 않아 막힌 채로 남을 뿐, 허용이 넓어지지 않는다.
 *
 * @module services/artifact-inline-csp
 */
import { createHash } from 'crypto';

/** 브라우저는 문서를 읽을 때 CRLF·CR 을 LF 로 바꾼 뒤 해시를 잰다 — 맞추지 않으면 스크립트가 통째로 막힌다. */
const normalizeNewlines = (s: string): string => s.replace(/\r\n?/g, '\n');

/** CSP 해시 소스 — 스크립트 본문(소스 그대로)·핸들러 값(문자 참조를 푼 것)의 sha256-base64. */
export function cspHash(code: string): string {
    return `'sha256-${createHash('sha256').update(normalizeNewlines(code), 'utf8').digest('base64')}'`;
}

/** 안을 태그로 읽지 않는 요소 — 닫는 태그까지 글자다. */
const RAW_TEXT_ELEMENTS: ReadonlySet<string> = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes']);

const TAG_NAME = /[a-z][^\s/>]*/iy;
/** 속성 하나 — 이름, 그리고 있으면 큰따옴표·작은따옴표·따옴표 없는 값. */
const ATTRIBUTE = /[\s/]*([^\s/>][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"'][^\s>]*)))?/y;
const EVENT_ATTRIBUTE = /^on[a-z]/i;

const NAMED_REFERENCES: ReadonlyMap<string, string> = new Map([['quot', '"'], ['apos', "'"], ['amp', '&'], ['lt', '<'], ['gt', '>'], ['nbsp', '\u00A0']]);
const MAX_CODE_POINT = 0x10FFFF;

/** 속성 값의 문자 참조를 푼다 — 핸들러에 쓰이는 것만. 모르는 이름은 그대로 둔다(해시가 맞지 않아 막힌 채로 남는다). */
function decodeReferences(value: string): string {
    return value.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (whole, hex?: string, dec?: string, name?: string) => {
        if (name) return NAMED_REFERENCES.get(name) ?? whole;
        const code = hex ? parseInt(hex, 16) : parseInt(dec ?? '', 10);
        return code > 0 && code <= MAX_CODE_POINT ? String.fromCodePoint(code) : whole;
    });
}

/** `at` 이후에서 `<요소 이름` 을 닫는 자리(`</이름`) — 없으면 문서 끝. */
function rawTextEnd(html: string, element: string, at: number): number {
    const close = new RegExp(`</${element}(?=[\\s/>])`, 'gi');
    close.lastIndex = at;
    return close.exec(html)?.index ?? html.length;
}

/** 문서의 태그에 적힌 이벤트 핸들러 값(중복 없이, 나온 순서). */
export function inlineHandlers(html: string): string[] {
    const found = new Set<string>();
    let at = html.indexOf('<');
    while (at !== -1) {
        if (html.startsWith('<!--', at)) {
            // `<!-->` 도 닫힌 주석이다 — 여는 `<!--` 의 `--` 를 닫는 데 함께 쓴다
            const end = html.indexOf('-->', at + 2);
            if (end === -1) break;
            at = html.indexOf('<', end + 3);
            continue;
        }
        TAG_NAME.lastIndex = at + 1;
        const element = TAG_NAME.exec(html)?.[0].toLowerCase();
        if (!element) {
            at = html.indexOf('<', at + 1);
            continue;
        }
        let next = TAG_NAME.lastIndex;
        for (;;) {
            ATTRIBUTE.lastIndex = next;
            const attribute = ATTRIBUTE.exec(html);
            if (!attribute) break;
            next = ATTRIBUTE.lastIndex;
            const value = attribute[2] ?? attribute[3] ?? attribute[4];
            if (value && EVENT_ATTRIBUTE.test(attribute[1])) found.add(decodeReferences(value));
        }
        if (RAW_TEXT_ELEMENTS.has(element)) next = rawTextEnd(html, element, next);
        at = html.indexOf('<', next);
    }
    return [...found];
}

/** 문서에 적힌 핸들러를 허용하는 script-src 소스 — 핸들러가 없으면 빈 목록(`'unsafe-hashes'` 도 넣지 않는다). */
export function inlineHandlerSources(html: string): string[] {
    const hashes = inlineHandlers(html).map(cspHash);
    return hashes.length ? ["'unsafe-hashes'", ...hashes] : [];
}
