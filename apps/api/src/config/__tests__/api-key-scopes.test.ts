/**
 * API Key 스코프 헬퍼 — apiKeyHasScope (2026-08-21 하드닝), 작업 경로별 스코프(agentTaskRouteScope).
 * 와일드카드·빈 목록(권한 없음)·정확 매칭·미보유 케이스를 검증한다.
 */
import { agentTaskRouteScope, apiKeyHasScope, API_KEY_SCOPES, ALLOWED_API_KEY_SCOPES } from '../api-key-scopes';

describe('apiKeyHasScope', () => {
    test('와일드카드(*)는 모든 스코프를 허용', () => {
        expect(apiKeyHasScope(['*'], API_KEY_SCOPES.BRIDGE)).toBe(true);
        expect(apiKeyHasScope(['*'], API_KEY_SCOPES.CHAT)).toBe(true);
    });

    test('스코프가 비었거나 없는 키는 아무 권한이 없다', () => {
        for (const scopes of [[], undefined, null]) {
            expect(apiKeyHasScope(scopes, API_KEY_SCOPES.BRIDGE)).toBe(false);
            expect(apiKeyHasScope(scopes, API_KEY_SCOPES.CHAT)).toBe(false);
            expect(apiKeyHasScope(scopes, '*')).toBe(false);
        }
    });

    test('정확한 스코프 매칭', () => {
        expect(apiKeyHasScope(['bridge'], API_KEY_SCOPES.BRIDGE)).toBe(true);
        expect(apiKeyHasScope(['chat'], API_KEY_SCOPES.CHAT)).toBe(true);
    });

    test('미보유 스코프는 거부', () => {
        expect(apiKeyHasScope(['bridge'], API_KEY_SCOPES.CHAT)).toBe(false); // bridge 키는 추론 API 불가
        expect(apiKeyHasScope(['chat'], API_KEY_SCOPES.BRIDGE)).toBe(false); // chat 키는 브리지 불가
        // add-on 이 기여한 스코프도 같은 규칙 — 다른 축의 키로는 통과하지 못한다.
        expect(apiKeyHasScope(['chat'], 'some-addon-scope')).toBe(false);
        expect(apiKeyHasScope(['some-addon-scope'], API_KEY_SCOPES.CHAT)).toBe(false);
        expect(apiKeyHasScope(['some-addon-scope'], 'some-addon-scope')).toBe(true);
    });

    test('허용 스코프 화이트리스트', () => {
        expect(ALLOWED_API_KEY_SCOPES.has('*')).toBe(true);
        expect(ALLOWED_API_KEY_SCOPES.has('bridge')).toBe(true);
        expect(ALLOWED_API_KEY_SCOPES.has('chat')).toBe(true);
        expect(ALLOWED_API_KEY_SCOPES.has('admin')).toBe(false);
    });
});

describe('agentTaskRouteScope — 앱이 부르는 작업 경로만 bridge, 나머지는 전체 권한', () => {
    test.each([
        ['GET', '/'], ['POST', '/'], ['GET', '/t1'], ['GET', '/t1/'], ['GET', '/t1/Steps'], ['POST', '/t1/execute'], ['POST', '/t1/resume'],
        ['POST', '/t1/approvals/auto-approve'], ['GET', '/approvals/pending'],
        ['POST', '/approvals/a1/approve'], ['POST', '/approvals/a1/reject'], ['POST', '/approvals/a1/answer'],
    ])('%s %s → bridge', (method, path) => {
        expect(agentTaskRouteScope(method, path)).toBe('bridge');
    });

    test.each([
        ['GET', '/t1/files'], ['GET', '/t1/files/download'], ['GET', '/t1/audit'], ['POST', '/t1/cancel'], ['DELETE', '/t1'], ['PUT', '/t1/plan'],
        // 결재 이관·취소는 `/approvals/:id/:decision` 과 모양이 같다 — 글자를 % 로 적어도 열리지 않는다
        ['POST', '/approvals/a1/reassign'], ['POST', '/approvals/a1/escalate'], ['POST', '/approvals/a1/revoke'], ['POST', '/approvals/a1/re%76oke'],
        ['GET', '/approvals/recent'], ['GET', '/t1/live'], ['GET', '/t1/some-new-route'], ['PATCH', '/t1'],
    ])('%s %s → 전체 권한', (method, path) => {
        expect(agentTaskRouteScope(method, path)).toBe('*');
    });
});
