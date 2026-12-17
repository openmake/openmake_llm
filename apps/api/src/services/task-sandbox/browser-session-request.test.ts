/** 브라우저 넘겨받기 요청 검증 — 화면 밖 좌표·알 수 없는 명령·http(s) 아닌 주소·내부망 주소를 걸러 낸다. */
import { BROWSER_SESSION } from '../../config/task-sandbox';
import { browserSessionInputSchema, browserSessionReleaseSchema, browserSessionStartSchema, isBlockedSessionUrl } from './browser-session-request';

describe('browserSessionInputSchema', () => {
    const ok = (v: Record<string, unknown>) => browserSessionInputSchema.safeParse({ epoch: 1, ...v }).success;
    it('허용 입력', () => {
        expect(ok({ op: 'click', x: 10, y: 20 })).toBe(true);
        expect(ok({ op: 'type', text: '안녕' })).toBe(true);
        expect(ok({ op: 'key', key: 'Enter' })).toBe(true);
        expect(ok({ op: 'key', key: 'Control+a' })).toBe(true);
        expect(ok({ op: 'scroll', dy: -300 })).toBe(true);
        expect(ok({ op: 'goto', url: 'https://example.com/login' })).toBe(true);
        expect(ok({ op: 'back' })).toBe(true);
    });
    it('화면 밖 좌표·알 수 없는 명령은 거절', () => {
        expect(ok({ op: 'click', x: -1, y: 0 })).toBe(false);
        expect(ok({ op: 'click', x: BROWSER_SESSION.VIEWPORT.width + 1, y: 0 })).toBe(false);
        expect(ok({ op: 'eval', code: '1' })).toBe(false);
        expect(ok({ op: 'close' })).toBe(false);
        expect(ok({ op: 'shot' })).toBe(false);
    });
    it('http(s) 가 아닌 주소는 거절', () => {
        expect(ok({ op: 'goto', url: 'file:///etc/passwd' })).toBe(false);
        expect(ok({ op: 'goto', url: 'javascript:alert(1)' })).toBe(false);
        expect(ok({ op: 'goto', url: 'chrome://settings' })).toBe(false);
    });
    it('너무 긴 입력·이상한 키 이름은 거절', () => {
        expect(ok({ op: 'type', text: 'a'.repeat(BROWSER_SESSION.TEXT_MAX + 1) })).toBe(false);
        expect(ok({ op: 'key', key: 'Enter; rm -rf' })).toBe(false);
    });
    it('세대가 없거나 정수가 아니면 거절', () => {
        expect(ok({ op: 'back', epoch: undefined })).toBe(false);
        expect(ok({ op: 'back', epoch: 1.5 })).toBe(false);
        expect(ok({ op: 'back', epoch: '1' })).toBe(false);
    });
});

it('넘겨받기 — 시작 주소는 선택이고 http(s) 만, 강제 인계는 세대가 필수', () => {
    const ok = (v: unknown) => browserSessionStartSchema.safeParse(v).success;
    expect(ok({})).toBe(true);
    expect(ok({ url: 'https://example.com' })).toBe(true);
    expect(ok({ url: 'file:///x' })).toBe(false);
    expect(ok({ force: true })).toBe(false);
    expect(ok({ force: true, epoch: 2 })).toBe(true);
});

it('돌려주기 — 질문 id 를 보내면 답이 필요하다(앞뒤 공백은 뺀다)', () => {
    expect(browserSessionReleaseSchema.safeParse({ epoch: 1 }).success).toBe(true);
    expect(browserSessionReleaseSchema.parse({ epoch: 1, approvalId: 'a', text: ' 완료 ' }).text).toBe('완료');
    const empty = browserSessionReleaseSchema.safeParse({ epoch: 1, approvalId: 'a', text: ' ' });
    expect(empty.error?.issues[0]?.message).toBe('text 가 필요합니다');
});

describe('isBlockedSessionUrl — 에이전트 브라우저와 같은 기준', () => {
    it('검사가 막는 주소만 true', async () => {
        const validate = async (u: string) => { if (u.includes('169.254.')) throw new Error('blocked'); };
        expect(await isBlockedSessionUrl('http://169.254.169.254/', validate)).toBe(true);
        expect(await isBlockedSessionUrl('https://example.com/', validate)).toBe(false);
    });
    it('실제 가드로 루프백·메타데이터 주소를 막는다(이름 풀이 없는 IP)', async () => {
        expect(await isBlockedSessionUrl('http://127.0.0.1:52418/')).toBe(true);
        expect(await isBlockedSessionUrl('http://169.254.169.254/latest/meta-data/')).toBe(true);
    });
});
