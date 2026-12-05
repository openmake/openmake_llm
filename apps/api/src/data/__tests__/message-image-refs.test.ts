/**
 * 사용자 메시지 첨부 이미지(225) — 같은 출처 경로·메타 변환(순수 함수).
 */
import {
    countInlineImages, exportMessageImageRefs, isStoredMessageImageUrl, messageImageUrl, messageImageUrls, parseMessageImageRefs,
    parseStoredMessageImageUrl,
} from '../message-image-refs';

const FILE = `${'a'.repeat(32)}.png`;
const ref = (over: Record<string, unknown> = {}) => ({ file: FILE, mime: 'image/png', sizeBytes: 10, sha256: 'f'.repeat(64), ...over });

describe('messageImageUrl·isStoredMessageImageUrl', () => {
    it('세션 API 아래 같은 출처 경로를 만들고, 그 모양만 저장 이미지 경로로 본다', () => {
        const url = messageImageUrl('s-1', 42, 0);
        expect(url).toBe('/api/chat/sessions/s-1/messages/42/images/0');
        expect(isStoredMessageImageUrl(url)).toBe(true);
    });

    it('data URL·raw base64·외부 주소·다른 경로·꼬리 붙은 경로는 아니다', () => {
        for (const v of [
            'data:image/png;base64,AAAA', 'iVBORw0KGgo=', 'https://x.test/api/chat/sessions/s/messages/1/images/0',
            '/api/chat/sessions/s/messages/1/images/0?x=1', '/api/chat/sessions/s/messages/a/images/0',
            '/api/chat/sessions/s/messages/1/images/0/../../x', '//api/chat/sessions/s/messages/1/images/0', 7, null, undefined,
        ]) expect(isStoredMessageImageUrl(v)).toBe(false);
    });

    it('세션 id 는 경로 성분으로 인코딩한다', () => {
        expect(messageImageUrl('a/b', 1, 2)).toBe('/api/chat/sessions/a%2Fb/messages/1/images/2');
    });
});

describe('countInlineImages', () => {
    it('저장 이미지 경로는 세지 않는다', () => {
        expect(countInlineImages(['data:image/png;base64,AA', messageImageUrl('s', 1, 0), 'AAAA'])).toBe(2);
        expect(countInlineImages(undefined)).toBe(0);
    });
});

describe('parseMessageImageRefs·messageImageUrls·exportMessageImageRefs', () => {
    it('형식이 틀린 항목은 null 로 자리를 지킨다 — 경로 번호가 행의 자리와 맞는다', () => {
        const raw = [ref(), { file: '../../etc/passwd', mime: 'image/png' }, ref({ file: `${'b'.repeat(32)}.jpg`, mime: 'image/jpeg' })];
        expect(parseMessageImageRefs(raw).map((r) => r?.file ?? null)).toEqual([FILE, null, `${'b'.repeat(32)}.jpg`]);
        expect(messageImageUrls('s', 9, raw)).toEqual(['/api/chat/sessions/s/messages/9/images/0', '/api/chat/sessions/s/messages/9/images/2']);
    });

    it('없거나 배열이 아니거나 전부 틀리면 필드를 싣지 않는다', () => {
        expect(messageImageUrls('s', 1, null)).toBeUndefined();
        expect(messageImageUrls('s', 1, { file: FILE })).toBeUndefined();
        expect(messageImageUrls('s', 1, [{ file: 'x.png', mime: 'image/png' }])).toBeUndefined();
        expect(parseMessageImageRefs('[]')).toEqual([]);
    });

    it('내보내기는 경로·형식·크기·sha256 만 — 내부 파일명은 싣지 않는다', () => {
        const out = exportMessageImageRefs('s', 3, [ref()]);
        expect(out).toEqual([{ url: '/api/chat/sessions/s/messages/3/images/0', mime: 'image/png', sizeBytes: 10, sha256: 'f'.repeat(64) }]);
        expect(JSON.stringify(out)).not.toContain(FILE);
    });
});

describe('parseStoredMessageImageUrl', () => {
    it('messageImageUrl 이 만든 경로를 자리(세션·메시지·장)로 되돌린다 — 인코딩한 세션 id 도', () => {
        expect(parseStoredMessageImageUrl(messageImageUrl('s-1', 42, 3))).toEqual({ sessionId: 's-1', messageId: 42, index: 3 });
        expect(parseStoredMessageImageUrl(messageImageUrl('a b', 7, 0))).toEqual({ sessionId: 'a b', messageId: 7, index: 0 });
    });

    it('경로가 아니거나 성분이 틀리면 null', () => {
        for (const v of [
            undefined, 42, 'data:image/png;base64,AAAA', '/api/chat/sessions/s/messages/1/images/0?x=1',
            '/api/chat/sessions/s/messages/x/images/0', '/api/chat/sessions/%E0%A4%A/messages/1/images/0',
            `/api/chat/sessions/s/messages/${'9'.repeat(20)}/images/0`,
        ]) expect(parseStoredMessageImageUrl(v)).toBeNull();
    });
});
