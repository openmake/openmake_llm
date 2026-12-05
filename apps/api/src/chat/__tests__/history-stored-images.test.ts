/**
 * 다시 연 대화의 이력 이미지(chat/history-stored-images) — history 의 저장 이미지 경로를 요청 세션의 것만 저장 파일에서 읽어 싣는다.
 * 저장 파일 읽기(data/message-images loadStoredMessageImages)와 모델 상한(llm/prompt-image-cap resolvePromptImageCap)은 가짜로 막는다
 * (실제 파일·DB 판은 data/__tests__/message-images.db.test.ts ⑬, 상한 해석은 llm/__tests__/prompt-image-cap.test.ts).
 */
const mockLoad = jest.fn();
const mockCap = jest.fn();
jest.mock('../../data/message-images', () => ({ loadStoredMessageImages: (...a: unknown[]) => mockLoad(...a) }));
jest.mock('../../llm/prompt-image-cap', () => ({ resolvePromptImageCap: (...a: unknown[]) => mockCap(...a) }));
jest.mock('../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
}));

import { attachStoredHistoryImages, storedHistoryImageBudget } from '../history-stored-images';
import { FILE_ATTACH_LIMITS } from '../../config/runtime-limits';

type H = { role: string; content: string; images?: string[] };
const SID = 'sess-1';
const path = (mid: number, i: number, sid = SID) => `/api/chat/sessions/${sid}/messages/${mid}/images/${i}`;
const dataOf = (mid: number, i: number) => `data:image/png;base64,M${mid}I${i}`;
const inline = (tag: string) => `data:image/png;base64,${tag}`;
const STORED_RE = /^\/api\/chat\/sessions\//;

/** 요청한 자리마다 data URL 을 돌려주는 기본 가짜 — missing 에 든 자리는 뺀다(파일 없음) */
function loadAll(missing: string[] = []) {
    mockLoad.mockImplementation(async (_sid: string, addrs: Array<{ messageId: number; index: number }>) => new Map(
        addrs.filter((a) => !missing.includes(`${a.messageId}:${a.index}`)).map((a) => [`${a.messageId}:${a.index}`, dataOf(a.messageId, a.index)]),
    ));
}
const requested = () => (mockLoad.mock.calls[0]?.[1] ?? []).map((a: { messageId: number; index: number }) => `${a.messageId}:${a.index}`).sort();
const noStoredPaths = (out: H[] | undefined) => (out ?? []).every((h) => !(h.images ?? []).some((x) => STORED_RE.test(x)));

beforeEach(() => {
    mockLoad.mockReset();
    mockCap.mockReset();
    mockCap.mockReturnValue(8);
    loadAll();
});

describe('attachStoredHistoryImages', () => {
    it('저장 경로가 없으면 읽지 않고 같은 배열을 돌려준다', async () => {
        const history: H[] = [{ role: 'user', content: 'a', images: [inline('x')] }, { role: 'assistant', content: 'b' }];
        expect(await attachStoredHistoryImages(history, { sessionId: SID, currentImageCount: 0 })).toBe(history);
        expect(await attachStoredHistoryImages(undefined, { sessionId: SID, currentImageCount: 0 })).toBeUndefined();
        expect(mockLoad).not.toHaveBeenCalled();
    });

    it('요청 세션의 경로는 저장 파일에서 읽은 data URL 로 자리 그대로 바꾸고, 이미지 없는 항목은 같은 참조를 둔다', async () => {
        const plain: H = { role: 'assistant', content: '답' };
        const out = await attachStoredHistoryImages<H>([
            { role: 'user', content: '봐', images: [path(7, 0), path(7, 1)] },
            plain,
            { role: 'user', content: '이것도', images: [path(9, 0), inline('z')] },
        ], { sessionId: SID, currentImageCount: 1, modelId: 'm-x' });
        expect(out).toEqual([
            { role: 'user', content: '봐', images: [dataOf(7, 0), dataOf(7, 1)] },
            plain,
            { role: 'user', content: '이것도', images: [dataOf(9, 0), inline('z')] },
        ]);
        expect(out![1]).toBe(plain);
        expect(mockLoad).toHaveBeenCalledTimes(1);
        expect(mockLoad.mock.calls[0][0]).toBe(SID);
        expect(requested()).toEqual(['7:0', '7:1', '9:0']);
        expect(mockCap).toHaveBeenCalledWith('m-x');
    });

    it('다른 세션의 경로는 읽지 않고 버린다 — 그 세션의 접근 검사를 거치지 않았다', async () => {
        const out = await attachStoredHistoryImages<H>([
            { role: 'user', content: '남의 것', images: [path(3, 0, 'other-sess')] },
            { role: 'user', content: '섞임', images: [path(4, 0, 'other-sess'), path(5, 0)] },
        ], { sessionId: SID, currentImageCount: 0 });
        expect(out).toEqual([{ role: 'user', content: '남의 것' }, { role: 'user', content: '섞임', images: [dataOf(5, 0)] }]);
        expect(requested()).toEqual(['5:0']);
    });

    it('예산(모델 상한 − 현재 턴)을 최신 메시지부터, 한 메시지 안에서는 뒤쪽 장부터 채운다 — data URL 이력 이미지도 예산을 쓴다', async () => {
        mockCap.mockReturnValue(8);
        const out = await attachStoredHistoryImages<H>([
            { role: 'user', content: '가장 오래됨', images: [1, 2, 3, 4, 5].map((i) => path(1, i)) },
            { role: 'assistant', content: 'a1' },
            { role: 'user', content: '중간', images: [0, 1, 2].map((i) => path(2, i)) },
            { role: 'assistant', content: 'a2' },
            { role: 'user', content: '최신(이번 브라우저)', images: [inline('n')] },
        ], { sessionId: SID, currentImageCount: 2 });
        // 8 − 현재 2 − 최신 data URL 1 = 5 → 중간 3장 + 가장 오래된 메시지의 뒤쪽 2장
        expect(requested()).toEqual(['1:4', '1:5', '2:0', '2:1', '2:2']);
        expect(out![0].images).toEqual([dataOf(1, 4), dataOf(1, 5)]);
        expect(out![2].images).toEqual([0, 1, 2].map((i) => dataOf(2, i)));
        expect(out![4].images).toEqual([inline('n')]);
        expect(noStoredPaths(out)).toBe(true);
    });

    it('현재 턴이 예산을 다 쓰면 하나도 읽지 않고 저장 경로를 모두 버린다', async () => {
        const out = await attachStoredHistoryImages<H>([{ role: 'user', content: 'q', images: [path(1, 0)] }], { sessionId: SID, currentImageCount: 8 });
        expect(mockLoad).not.toHaveBeenCalled();
        expect(out).toEqual([{ role: 'user', content: 'q' }]);
    });

    it('사용자 메시지의 장만 읽는다 — assistant 항목의 경로는 버리고, assistant 의 data URL 은 예산을 쓰지 않는다(wire 가 싣지 않는다)', async () => {
        mockCap.mockReturnValue(2);
        const out = await attachStoredHistoryImages<H>([
            { role: 'user', content: 'q', images: [path(1, 0), path(1, 1)] },
            { role: 'assistant', content: 'a', images: [path(2, 0), inline('a1'), inline('a2')] },
        ], { sessionId: SID, currentImageCount: 0 });
        expect(requested()).toEqual(['1:0', '1:1']);
        expect(out).toEqual([
            { role: 'user', content: 'q', images: [dataOf(1, 0), dataOf(1, 1)] },
            { role: 'assistant', content: 'a', images: [inline('a1'), inline('a2')] },
        ]);
    });

    it('읽지 못한 장은 빼고, 남는 게 없는 항목은 images 키를 뺀다', async () => {
        loadAll(['1:0', '2:1']);
        const out = await attachStoredHistoryImages<H>([
            { role: 'user', content: '없어짐', images: [path(1, 0)] },
            { role: 'user', content: '일부', images: [path(2, 0), path(2, 1)] },
        ], { sessionId: SID, currentImageCount: 0 });
        expect(out).toEqual([{ role: 'user', content: '없어짐' }, { role: 'user', content: '일부', images: [dataOf(2, 0)] }]);
    });

    it('읽기가 실패하면(DB 오류 등) 저장 경로만 빼고 던지지 않는다 — 채팅은 이미지 없이 계속된다', async () => {
        mockLoad.mockRejectedValue(new Error('db down'));
        const out = await attachStoredHistoryImages<H>([
            { role: 'user', content: 'q1', images: [path(1, 0), inline('keep')] },
            { role: 'user', content: 'q2', images: [path(2, 0)] },
        ], { sessionId: SID, currentImageCount: 0 });
        expect(out).toEqual([{ role: 'user', content: 'q1', images: [inline('keep')] }, { role: 'user', content: 'q2' }]);
    });

    it('경로 모양이지만 세션 id 인코딩이 깨진 값도 남기지 않는다', async () => {
        const out = await attachStoredHistoryImages<H>([{ role: 'user', content: 'q', images: ['/api/chat/sessions/%E0%A4%A/messages/1/images/0'] }], { sessionId: SID, currentImageCount: 0 });
        expect(out).toEqual([{ role: 'user', content: 'q' }]);
        expect(mockLoad).not.toHaveBeenCalled();
    });

    it('세션 id 성분에 숨긴 경로 조작(인코딩한 ..·/·절대 경로)은 요청 세션과 같지 않아 읽지 않고 버린다', async () => {
        const forged = [
            `/api/chat/sessions/..%2F${SID}/messages/1/images/0`,
            `/api/chat/sessions/${SID}%2F..%2Fother-sess/messages/2/images/0`,
            '/api/chat/sessions/%2E%2E/messages/3/images/0',
            `/api/chat/sessions/${encodeURIComponent(`/abs/${SID}`)}/messages/4/images/0`,
        ];
        const out = await attachStoredHistoryImages<H>([{ role: 'user', content: 'q', images: [...forged, path(5, 0)] }], { sessionId: SID, currentImageCount: 0 });
        expect(out).toEqual([{ role: 'user', content: 'q', images: [dataOf(5, 0)] }]);
        expect(mockLoad).toHaveBeenCalledTimes(1);
        expect(mockLoad.mock.calls[0][0]).toBe(SID);
        expect(requested()).toEqual(['5:0']);
    });

    it('API 밖 절대 경로·꼬리에 ../ 를 붙인 경로는 저장 경로가 아니라 이 단계가 읽지 않는다', async () => {
        const history: H[] = [{ role: 'user', content: 'q', images: ['/etc/passwd', `${path(1, 0)}/../../x`] }];
        expect(await attachStoredHistoryImages(history, { sessionId: SID, currentImageCount: 0 })).toBe(history);
        expect(mockLoad).not.toHaveBeenCalled();
    });
});

describe('storedHistoryImageBudget', () => {
    it('모델 상한과 요청 상한(MAX_IMAGES) 중 작은 값에서 현재 턴을 뺀다 — 0 이하 상한은 "없음"이라 요청 상한을 쓴다', () => {
        mockCap.mockReturnValue(8);
        expect(storedHistoryImageBudget(3)).toBe(5);
        expect(storedHistoryImageBudget(9)).toBe(0);
        mockCap.mockReturnValue(FILE_ATTACH_LIMITS.MAX_IMAGES + 50);
        expect(storedHistoryImageBudget(0)).toBe(FILE_ATTACH_LIMITS.MAX_IMAGES);
        mockCap.mockReturnValue(0);
        expect(storedHistoryImageBudget(1)).toBe(FILE_ATTACH_LIMITS.MAX_IMAGES - 1);
    });
});
