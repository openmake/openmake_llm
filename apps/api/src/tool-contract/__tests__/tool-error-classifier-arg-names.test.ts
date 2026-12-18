/**
 * 오류 분류 — 인자 이름·도구 이름 속 낱말이 분류를 흔들지 않는다(2026-12-19).
 *
 * 운영 v1.191.2 07:01:26: desktop-commander 가 `start_process` 를 zod 인자 오류로 거절했는데, 글에 든 인자 이름
 * `timeout_ms` 가 timeout 규칙에 걸려 `category=timeout retryable=true` 로 분류됐다. 모델에게 "도구가 제한 시간 내
 * 응답하지 않았습니다 … 재시도" 가 붙어 나갔고, 서킷은 이 실패를 도구 고장으로 셌다(invalid_args 는 세지 않는 분류).
 * 진짜 시간 초과 문구는 계속 timeout 이어야 한다.
 */
import { classifyToolError, formatToolError } from '../tool-error-classifier';
import { dispatchTool } from '../tool-dispatch';
import { __resetCircuitsForTest, isToolCircuitOpen } from '../tool-health';
import { TOOL_CIRCUIT } from '../../config/tool-health';

/** 운영 로그 원문(desktop-commander 0.x — zod v3 메시지를 `Error: ` 뒤에 그대로 싣는다) */
const DC_ZOD_V3 = 'Error: [\n  {\n    "code": "invalid_type",\n    "expected": "number",\n    "received": "undefined",\n    "path": [\n      "timeout_ms"\n    ],\n    "message": "Required"\n  }\n]';
/** MCP SDK 1.x 서버(McpServer.registerTool)의 입력 검증 실패 — McpError(-32602) 를 도구 결과 글로 돌려준다 */
const SDK_INPUT_VALIDATION = 'MCP error -32602: Input validation error: Invalid arguments for tool start_process: [\n  {\n    "code": "invalid_type",\n    "expected": "number",\n    "received": "undefined",\n    "path": [\n      "timeout_ms"\n    ],\n    "message": "Required"\n  }\n]';
/** zod v4 꼴 — 인자 이름이 낱말 그대로 `timeout` 이어도 검증 실패다 */
const ZOD_V4_BARE_TIMEOUT = '[{"expected":"number","code":"invalid_type","path":["timeout"],"message":"Invalid input: expected number, received undefined"}]';
/** Python(FastMCP·pydantic) 서버 */
const PYDANTIC = "Error executing tool start_process: 1 validation error for start_processArguments\ntimeout_ms\n  Field required [type=missing, input_value={'command': 'ls'}, input_type=dict]";
/** JSON-RPC -32602 일반 문구(클라이언트 2.x 는 서버 글을 그대로 던지고 실행기가 앞에 도구 이름을 붙인다) */
const JSONRPC_INVALID_PARAMS = '도구 실행 오류 (desktop-commander::start_process): Invalid params: timeout_ms must be a number';

describe('인자 검증 실패는 invalid_args — 인자 이름에 timeout 이 들어 있어도', () => {
    it.each([
        ['운영 로그 원문(zod v3, desktop-commander)', DC_ZOD_V3],
        ['SDK 1.x 서버 입력 검증(-32602)', SDK_INPUT_VALIDATION],
        ['zod v4 — 인자 이름이 낱말 timeout', ZOD_V4_BARE_TIMEOUT],
        ['pydantic(FastMCP)', PYDANTIC],
        ['JSON-RPC Invalid params', JSONRPC_INVALID_PARAMS],
        ['내장 도구 필수 인자 누락(디스패처 문구)', '필수 인자 누락 (srv_wait): timeout_ms — 누락된 인자를 모두 포함해 도구를 다시 호출하세요.'],
    ])('%s', (_label, raw) => {
        const c = classifyToolError(raw);
        expect(c.category).toBe('invalid_args');
        expect(c.retryable).toBe(false);
        const text = formatToolError(raw, c);
        expect(text).toContain('[오류 유형: invalid_args]');
        expect(text).toContain('인자를 수정한 뒤 다시 호출하세요');
        expect(text).not.toContain('제한 시간');
        expect(text).not.toContain('재시도 가능');
    });
});

describe('timeout 은 식별자 조각에 걸리지 않는다', () => {
    it.each([
        ['인자 이름 snake', 'unknown argument timeout_ms', 'execution'],
        ['인자 이름 camel', 'argument timeoutMs must be a positive integer', 'execution'],
        ['CLI 플래그', "error: unknown option '--timeout'", 'execution'],
        ['설정 키 lowerCamel', 'requestTimeout must be set', 'execution'],
        ['도구 이름 속 timeout(not-found)', '외부 도구를 찾을 수 없습니다: srv::set_timeout', 'not_found'],
        ['서버 도구 목록 속 timeout(앞 건 §8-4)', "'srv' 서버에서 'run' 도구를 찾을 수 없습니다. 이 서버의 도구(3개): get_config, set_timeout, start_process. 이 목록에 있는 이름 그대로 다시 호출하세요.", 'not_found'],
    ])('%s', (_label, raw, expected) => {
        expect(classifyToolError(raw).category).toBe(expected);
    });

    it.each([
        ['라우터 마감', '외부 도구 타임아웃: postgres::query (30000ms 초과)'],
        ['elicitation 마감', 'MCP request timed out (60000ms)'],
        ['SDK 요청 마감', 'Request timed out'],
        ['SDK 총 마감', 'Maximum total timeout exceeded'],
        ['axios', 'timeout of 30000ms exceeded'],
        ['소켓', 'connect ETIMEDOUT 10.0.0.1:443'],
        ['AbortSignal.timeout', 'TimeoutError: The operation was aborted due to timeout'],
        ['undici', 'Connect Timeout Error (attempted address: example.com:443, timeout: 10000ms)'],
        ['웹검색 fetch', 'timeout(15000ms 초과)'],
        ['httpx', 'httpx.ReadTimeout'],
        ['asyncio', 'asyncio.TimeoutError'],
        ['한국어', '리랭킹 임베딩 타임아웃(3000ms)'],
        ['낱말 그대로', 'Request timeout'],
        ['gRPC 꼴', 'deadline exceeded'],
    ])('진짜 시간 초과는 timeout 이다 — %s', (_label, raw) => {
        const c = classifyToolError(raw);
        expect(c.category).toBe('timeout');
        expect(c.retryable).toBe(true);
    });
});

describe('permission 낱말도 식별자 조각이면 세지 않는다(앞 건 §8-4)', () => {
    it('서버 도구 목록에 든 forbidden·unauthorized 는 not_found 를 가로채지 않는다', () => {
        const raw = "'srv' 서버에서 'run' 도구를 찾을 수 없습니다. 이 서버의 도구(2개): check_unauthorized, forbidden_words. 이 목록에 있는 이름 그대로 다시 호출하세요.";
        expect(classifyToolError(raw).category).toBe('not_found');
    });

    it('시간 초과 글의 도구 이름에 든 unauthorized 도 timeout 을 가로채지 않는다', () => {
        expect(classifyToolError('외부 도구 타임아웃: srv::list_unauthorized (30000ms 초과)').category).toBe('timeout');
    });

    it.each([
        '403 Forbidden',
        'HTTP 401 Unauthorized',
        'UnauthorizedError: token expired',
        'permission denied',
        '🔒 권한 없음',
    ])('진짜 권한 오류는 permission 이다 — %s', (raw) => {
        expect(classifyToolError(raw).category).toBe('permission');
    });
});

describe('안쪽 도구의 오류가 바깥 도구(mcp_call 등)를 거쳐도 안내는 한 번만', () => {
    it('이미 안내가 붙은 글은 같은 분류로 읽고 다시 붙이지 않는다', () => {
        const once = formatToolError(DC_ZOD_V3);
        expect(formatToolError(once)).toBe(once);
        expect(classifyToolError(once).category).toBe(classifyToolError(DC_ZOD_V3).category);
    });

    it('바깥 디스패처가 안쪽 실패 글을 받으면 [오류 유형] 과 환각 방지 지시가 한 번씩만 남는다', async () => {
        const inner = formatToolError(DC_ZOD_V3);
        const meta = {
            tool: { name: 'meta_call', description: '시험용', inputSchema: { type: 'object' as const, properties: {} } },
            handler: async () => ({ content: [{ type: 'text' as const, text: inner }], isError: true }),
        };
        const r = await dispatchTool('meta_call', {}, { userId: '3', role: 'user' }, { builtInTools: () => [meta] });
        const text = r.content.map((c) => ('text' in c ? c.text : '')).join('');
        expect(text.split('[오류 유형:').length - 1).toBe(1);
        expect(text.split('지어내지 마세요').length - 1).toBe(1);
        expect(r.errorCategory).toBe('invalid_args');
    });
});

describe('서킷 — 인자 오류는 도구 고장으로 세지 않는다', () => {
    const name = 'desktop-commander::start_process';
    beforeEach(() => __resetCircuitsForTest());

    it(`같은 인자 오류를 ${TOOL_CIRCUIT.FAILURE_THRESHOLD}번 넘게 받아도 서킷이 열리지 않는다`, async () => {
        const external = {
            execute: async () => ({ content: [{ type: 'text' as const, text: DC_ZOD_V3 }], isError: true }),
            knownToolNames: async () => [name],
        };
        let last;
        for (let i = 0; i < TOOL_CIRCUIT.FAILURE_THRESHOLD + 1; i++) {
            last = await dispatchTool(name, { command: 'ls' }, { userId: '3', role: 'user' }, { builtInTools: () => [], external });
        }
        expect(last?.errorCategory).toBe('invalid_args');
        expect(last?.retryable).toBe(false);
        expect(isToolCircuitOpen(name)).toBe(false);
    });
});
