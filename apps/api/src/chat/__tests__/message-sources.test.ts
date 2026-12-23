import { recordMessageSources, takeMessageSources, normalizeSources, clearMessageSources } from '../message-sources';
import { MESSAGE_SOURCES_LIMITS } from '../../config/runtime-limits';

const src = (n: number) => ({ n, title: `t${n}`, url: `https://e.example/${n}`, snippet: 's' });

describe('message-sources', () => {
    beforeEach(() => clearMessageSources());

    it('기록 후 한 번만 꺼낸다, 같은 턴의 마지막 목록이 이긴다', () => {
        recordMessageSources('m1', [src(1)], 0);
        recordMessageSources('m1', [src(1), src(2)], 10);
        expect(takeMessageSources('m1', 20)?.map((s) => s.n)).toEqual([1, 2]);
        expect(takeMessageSources('m1', 30)).toBeUndefined();
        expect(takeMessageSources(undefined)).toBeUndefined();
    });

    it('TTL 이 지나면 저장하지 않는다', () => {
        recordMessageSources('m2', [src(1)], 0);
        expect(takeMessageSources('m2', MESSAGE_SOURCES_LIMITS.TTL_MS + 1)).toBeUndefined();
    });

    it('정규화 — 개수·길이 상한, 빈 목록은 기록하지 않는다', () => {
        const many = Array.from({ length: MESSAGE_SOURCES_LIMITS.MAX_SOURCES + 5 }, (_, i) => ({ ...src(i + 1), title: 'x'.repeat(1000) }));
        const n = normalizeSources(many);
        expect(n).toHaveLength(MESSAGE_SOURCES_LIMITS.MAX_SOURCES);
        expect(n[0].title).toHaveLength(MESSAGE_SOURCES_LIMITS.MAX_TITLE_CHARS);
        recordMessageSources('m3', [], 0);
        expect(takeMessageSources('m3', 1)).toBeUndefined();
    });

    it('정규화 — http·https 가 아닌 주소는 비우되, 번호 자리는 그대로 둔다', () => {
        const bad = ['javascript:alert(1)', ' javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', '//e.example/x', ''];
        const n = normalizeSources([src(1), ...bad.map((url, i) => ({ ...src(i + 2), url })), { ...src(8), url: 'HTTP://e.example/8' }]);
        expect(n.map((s) => s.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
        expect(n.map((s) => s.url)).toEqual(['https://e.example/1', '', '', '', '', '', '', 'HTTP://e.example/8']);
        expect(recordMessageSources('m4', [{ ...src(1), url: bad[0] }], 0)[0].url).toBe('');
        expect(takeMessageSources('m4', 1)?.[0].url).toBe('');
    });

    // 읽은 페이지 표시(readPage)는 답변 끝 출처 목록을 고르는 서버 내부용이다 — 저장·전송하는 배열의 모양·순서는 그대로(웹 칩은 sources[n - 1])
    it('정규화 — 서버 내부 표시 readPage 는 빼고, 순서와 번호는 그대로 둔다', () => {
        const n = normalizeSources([src(1), { ...src(2), readPage: true }, src(3)]);
        expect(n).toEqual([src(1), src(2), src(3)]);
        expect(n.some((s) => 'readPage' in s)).toBe(false);
    });
});
