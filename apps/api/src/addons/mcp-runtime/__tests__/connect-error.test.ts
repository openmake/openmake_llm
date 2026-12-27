/**
 * MCP 연결 실패 분류기 테스트.
 *
 * 고정 케이스는 **2026-08-25 라이브에서 실제로 받은 응답**이다 — Linear·Asana·Slack 의
 * 원격 MCP 엔드포인트가 OAuth 없이 접근하면 401 을 준다. 이 셋이 `auth_required` 로
 * 분류되지 않으면 화면에 다시 원인 없는 "연결 안 됨"만 남는다.
 */
import { classifyConnectError, connectFailure, serializeConnectError, parseConnectError } from '../connect-error';
import { McpServerDisabledError } from '../server-disabled.error';
import { MCP_SANDBOX_EGRESS_REQUIRED_MESSAGE, MCP_SANDBOX_REQUIRED_MESSAGE } from '../sandbox-docker';

describe('classifyConnectError', () => {
    it.each([
        ['{"error":"invalid_token","error_description":"Missing or invalid access token"}', 'auth_required'],
        ['{"error":"invalid_request","error_description":"Authorization header is required for MCP V2 access"}', 'auth_required'],
        ['{"jsonrpc":"2.0","id":null,"error":{"code":-32001,"message":"missing_token"}}', 'auth_required'],
        ['Error POSTing to endpoint (HTTP 401): Unauthorized', 'auth_required'],
        ['HTTP 403 Forbidden', 'auth_required'],
    ])('401/403 계열은 auth_required 로 분류한다: %s', (msg, expected) => {
        expect(classifyConnectError(new Error(msg)).code).toBe(expected);
    });

    it('SDK UnauthorizedError 는 메시지가 비어도 auth_required (authProvider REDIRECT 경로)', () => {
        const e = new Error(''); e.name = 'UnauthorizedError';
        const r = classifyConnectError(e);
        expect(r.code).toBe('auth_required');
        expect(r.message.length).toBeGreaterThan(0); // 원문이 비면 안내문으로 채운다
    });

    it.each([
        // api.githubcopilot.com/mcp (2026-12-01 staging)
        'Incompatible auth server: does not support dynamic client registration',
        'Version negotiation failed: Incompatible auth server: does not support dynamic client registration',
        'Dynamic Client Registration rejected (HTTP 403): Access Denied',
        'Dynamic Client Registration rejected (HTTP 404): Not Found',
    ])('클라이언트 등록을 받지 않으면 sign_in_unsupported — 로그인을 눌러도 풀리지 않는다: %s', (msg) => {
        expect(classifyConnectError(new Error(msg))).toEqual({ code: 'sign_in_unsupported', message: msg });
    });

    it('동적 등록에서 콜백 주소만 거절되면 redirect_uri_not_allowed — 계정·입력값 문제가 아니다', () => {
        const msg = 'Dynamic Client Registration rejected (HTTP 400): invalid_redirect_uri — redirect_uri is not on the allowlist for dynamic registration: https://example.com/api/mcp/oauth/callback';
        expect(classifyConnectError(new Error(msg))).toEqual({ code: 'redirect_uri_not_allowed', message: msg });
    });

    it.each(['Dynamic Client Registration rejected (HTTP 429): slow down', 'Dynamic Client Registration rejected (HTTP 503): busy'])('등록을 잠깐 거절한 것은 다시 해 볼 수 있다: %s', (msg) => {
        expect(classifyConnectError(new Error(msg)).code).not.toBe('sign_in_unsupported');
    });

    it('404 는 not_found', () => {
        expect(classifyConnectError(new Error('HTTP 404 Not Found')).code).toBe('not_found');
    });

    it('연결 거부/DNS 실패는 unreachable', () => {
        expect(classifyConnectError(new Error('connect ECONNREFUSED 127.0.0.1:9999')).code).toBe('unreachable');
        expect(classifyConnectError(new Error('getaddrinfo ENOTFOUND mcp.example.invalid')).code).toBe('unreachable');
    });

    it('타임아웃은 timeout — unreachable 보다 먼저 잡는다', () => {
        expect(classifyConnectError(new Error('Request timed out after 30000ms')).code).toBe('timeout');
    });

    it('사용자 서버 격리 거부(MCP_SANDBOX_REQUIRED)는 sandbox_required', () => {
        expect(classifyConnectError(new Error(MCP_SANDBOX_REQUIRED_MESSAGE)).code).toBe('sandbox_required');
        expect(classifyConnectError(new Error('MCP_SANDBOX_REQUIRED')).code).toBe('sandbox_required');
    });

    it('사용자 서버 egress 프록시 거부(MCP_SANDBOX_EGRESS_REQUIRED)도 sandbox_required', () => {
        expect(classifyConnectError(new Error(MCP_SANDBOX_EGRESS_REQUIRED_MESSAGE)).code).toBe('sandbox_required');
        expect(classifyConnectError(new Error(`${MCP_SANDBOX_EGRESS_REQUIRED_MESSAGE}: egress 프록시가 준비되지 않았습니다(10000ms)`)).code).toBe('sandbox_required');
        expect(classifyConnectError(new Error('MCP_SANDBOX_EGRESS_REQUIRED')).code).toBe('sandbox_required');
    });

    it('분류 불가는 unknown 이되 원문을 버리지 않는다', () => {
        const r = classifyConnectError(new Error('something entirely unexpected'));
        expect(r.code).toBe('unknown');
        expect(r.message).toBe('something entirely unexpected');
    });

    it('Error 가 아닌 값도 처리한다', () => {
        expect(classifyConnectError('missing_token').code).toBe('auth_required');
        expect(classifyConnectError(null).code).toBe('unknown');
    });

    describe('HTTP 오류', () => {
        const httpError = (status: number, text: string) => Object.assign(new Error(`Error POSTing to endpoint: ${text}`), { name: 'SdkHttpError', data: { status, text } });
        const page = (title: string) => `<!DOCTYPE html>\n<html><head><title>${title}</title></head><body>access token 404 ${'x'.repeat(5000)}</body></html>`;

        it('상태 코드는 문구에 없어도 분류에 쓰고 앞에 적는다', () => {
            expect(classifyConnectError(httpError(403, 'nope'))).toEqual({ code: 'auth_required', message: 'HTTP 403: Error POSTing to endpoint: nope' });
            expect(classifyConnectError(httpError(404, '{"detail":"gone"}')).code).toBe('not_found');
            expect(classifyConnectError(Object.assign(new Error('Server returned 401 after re-authentication'), { status: 401 })).message).toBe('Server returned 401 after re-authentication');
        });

        it('웹 페이지로 답하면 제목만 남긴다 — 본문의 낱말이 원인을 바꾸지 않는다', () => {
            expect(classifyConnectError(httpError(500, page('Service  Error')))).toEqual({ code: 'unknown', message: 'HTTP 500: Error POSTing to endpoint: Service Error' });
            expect(classifyConnectError(httpError(403, '<html><body>denied</body></html>'))).toEqual({ code: 'auth_required', message: 'HTTP 403: Error POSTing to endpoint:' });
            expect(classifyConnectError(new Error(`Dynamic Client Registration rejected (HTTP 403): ${page('Access Denied')}`)).message)
                .toBe('Dynamic Client Registration rejected (HTTP 403): Access Denied');
            expect(classifyConnectError(new Error('<?xml version="1.0"?><Error><Code>AccessDenied</Code></Error>')).message).not.toContain('<');
        });

        it('닫히지 않은 태그가 많아도 오래 걸리지 않는다', () => {
            const started = Date.now();
            classifyConnectError(new Error(`Error: <html>${'<title>'.repeat(200_000)}`));
            expect(Date.now() - started).toBeLessThan(1000);
        });
    });

    it('이 서버가 띄운 프로세스(stdio)의 인증 실패는 로그인으로 풀리지 않는다 — 문구를 그대로 남긴다', () => {
        expect(classifyConnectError(new Error('MCP error -32000: Unauthorized: API_KEY is invalid'), { remote: false }))
            .toEqual({ code: 'unknown', message: 'MCP error -32000: Unauthorized: API_KEY is invalid' });
        expect(classifyConnectError(Object.assign(new Error('x'), { name: 'UnauthorizedError' }), { remote: false }).code).toBe('unknown');
        expect(classifyConnectError(new Error('Request timed out'), { remote: false }).code).toBe('timeout');
    });

    it('원문이 길어도 상한을 넘기지 않는다 (HTML 본문 통째 유출 방지)', () => {
        const r = classifyConnectError(new Error('x'.repeat(5000)));
        expect(r.message.length).toBe(300);
    });
});

describe('serialize/parse 라운드트립', () => {
    it('코드와 원문이 보존된다', () => {
        const original = classifyConnectError(new Error('HTTP 401 invalid_token'));
        const parsed = parseConnectError(serializeConnectError(original));
        expect(parsed).toEqual(original);
    });

    it('접두 코드가 없는 구 데이터는 unknown 으로 읽는다', () => {
        expect(parseConnectError('legacy raw message')).toEqual({ code: 'unknown', message: 'legacy raw message' });
    });

    it('빈 값은 null — "원인 없음"과 구분된다', () => {
        expect(parseConnectError(null)).toBeNull();
        expect(parseConnectError('')).toBeNull();
    });
});

describe('connectFailure — 상대가 준 상태 코드·본문을 우리 응답으로 내보내지 않는다', () => {
    const refused = Object.assign(new Error('Error POSTing to endpoint: <html><head><title>Sign in</title></head><body>secret page</body></html>'), { status: 401, data: { status: 401 } });

    it('424 로 답하고, 본문 대신 정리한 사유를 싣는다', () => {
        const failure = connectFailure(refused);
        expect(failure).toMatchObject({ statusCode: 424, code: 'MCP_CONNECT_FAILED', cause: refused });
        expect((failure as { status?: unknown }).status).toBeUndefined();
        expect(failure.message).toContain('HTTP 401');
        expect(failure.message).not.toMatch(/<|secret page/);
    });

    it('화면이 제 언어의 글에 끼울 값 — 원인의 갈래와 상대의 글만, 우리가 적은 한국어 글은 싣지 않는다', () => {
        expect(connectFailure(refused).details).toEqual({ connectCode: 'auth_required', detail: 'HTTP 401: Error POSTing to endpoint: Sign in' });
        const silent = connectFailure(Object.assign(new Error(''), { name: 'UnauthorizedError' }));
        expect(silent.message).toBe('MCP 서버에 연결하지 못했습니다 — OAuth 로그인이 필요합니다');
        expect(silent.details).toEqual({ connectCode: 'auth_required' });
    });

    it('다시 분류해도 사유가 같다', () => {
        expect(classifyConnectError(connectFailure(refused))).toEqual(classifyConnectError(refused));
        const unauthorized = Object.assign(new Error(''), { name: 'UnauthorizedError' });
        expect(classifyConnectError(connectFailure(unauthorized)).code).toBe('auth_required');
        // 우리가 띄운 프로세스의 인증 실패는 로그인으로 풀리지 않는다 — 감싼 뒤에도 그대로
        const own = new Error('HTTP 401');
        expect(classifyConnectError(connectFailure(own, { remote: false })).code).toBe(classifyConnectError(own, { remote: false }).code);
    });

    it('우리가 거절한 것은 그대로 둔다', () => {
        const disabled = new McpServerDisabledError();
        expect(connectFailure(disabled)).toBe(disabled);
    });
});
