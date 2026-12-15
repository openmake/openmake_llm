/**
 * 시험용 HTML→본문 변환 대역 — jest 설정은 jsdom·@mozilla/readability·turndown·turndown-plugin-gfm 을 **같은** 빈 파일
 * (__mocks__/empty.js)로 바꾼다(실물은 ESM 전용 의존성 때문에 jest CJS 런타임에서 못 읽는다). 네 이름이 한 파일로 풀리므로
 * `jest.mock('jsdom', () => require('./html-standin').htmlStandin)` 하나로 넷을 함께 대신한다.
 *
 * 대역은 `<title>` 과 `<body>` 안쪽만 꺼내고(Readability 는 늘 실패 → body 전체 변환 경로) 태그를 지운다 — 읽기 도구의
 * 번호·이어 읽기·문자셋·상태 처리를 시험하는 데 쓰고, 본문 추출 품질 자체는 실물로 따로 확인한다.
 */
export const htmlStandin = {
    __esModule: true,
    JSDOM: class {
        window: { document: { title: string; querySelectorAll: () => never[]; body: { innerHTML: string } } };
        constructor(html: string) {
            const title = /<title>([^<]*)<\/title>/i.exec(html)?.[1] ?? '';
            const body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html;
            this.window = { document: { title, querySelectorAll: () => [], body: { innerHTML: body } } };
        }
    },
    Readability: class { parse(): null { return null; } },
    default: class {
        use(): void { /* gfm 플러그인 자리 */ }
        turndown(html: string): string { return html.replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ').trim(); }
    },
    gfm: {},
};
