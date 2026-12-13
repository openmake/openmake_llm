/**
 * 외부 도구 판정(하네스 P1 작업 1) — R1~R4.
 * fixture 는 비식별 합성 값이다(실제 키·사용자 본문·원문 로그 없음). 공급자 오류 문구만 실측 그대로 둔다.
 */
import { APIError } from 'openai';
import { mapOpenAIError } from '../../providers/openai-compat-errors';
import { canFallback, modelFailure } from '../execution-policy';
import {
    classifyToolFailure, classifyToolSuccess, decideToolRoute, isConfirmedEmptyStop, wireToolChoice,
    providerErrorMessages, tagToolRoute, toolRouteOf, ExternalToolRouteError, type ToolAttempt,
} from '../external-tool-policy';

/** 실측(2026-12-13): 자동 도구 선택을 켜지 않은 vLLM 계열 서버가 도구 요청에 돌려준 400 의 error 필드 */
const AUTO_CHOICE_400_BODY = {
    error: {
        message: '"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set',
        type: 'BadRequestError', param: null, code: 400,
    },
};
const sdk400 = (body: Record<string, unknown>) => APIError.generate(400, body, undefined, new Headers());
const sdkStatus = (status: number, message = 'x') => APIError.generate(status, { error: { message } }, undefined, new Headers());

const sent = (over: Partial<ToolAttempt> = {}): ToolAttempt => ({ external: true, toolCount: 2, choice: 'implicit-auto', requirement: 'optional', ...over });

describe('wireToolChoice — 실제 전송 방식', () => {
    it('tools 를 보내고 tool_choice 를 생략하면 implicit-auto, 도구가 없으면 none', () => {
        expect(wireToolChoice(3, undefined)).toBe('implicit-auto');
        expect(wireToolChoice(3, 'auto')).toBe('auto');
        expect(wireToolChoice(3, { type: 'function', function: { name: 'web_search' } })).toBe('named');
        expect(wireToolChoice(3, 'required')).toBe('required');
        expect(wireToolChoice(0, 'auto')).toBe('none');
    });
});

describe('R1 — 관측된 자동 선택 미지원 400 (SDK 원본·래핑)', () => {
    const original = sdk400(AUTO_CHOICE_400_BODY);
    const wrapped = mapOpenAIError(original);

    it('래핑 전후 모두 status 400 과 공급자 error 필드가 남는다', () => {
        expect(modelFailure(original).status).toBe(400);
        expect(modelFailure(wrapped).status).toBe(400);
        expect((wrapped as { code?: string }).code).toBe('UPSTREAM_ERROR');
        expect(providerErrorMessages(wrapped)).toEqual([AUTO_CHOICE_400_BODY.error.message]);
    });

    it.each([['원본', original], ['래핑', wrapped]])('%s: 도구를 보낸 auto·implicit-auto 만 unsupported', (_label, err) => {
        expect(classifyToolFailure(err, sent({ choice: 'implicit-auto' }))).toBe('unsupported');
        expect(classifyToolFailure(err, sent({ choice: 'auto' }))).toBe('unsupported');
        expect(classifyToolFailure(err, sent({ choice: 'named' }))).toBe('unknown');
        expect(classifyToolFailure(err, sent({ choice: 'required' }))).toBe('unknown');
        expect(classifyToolFailure(err, sent({ toolCount: 0, choice: 'none' }))).toBe('unknown');
        expect(classifyToolFailure(err, sent({ external: false }))).toBe('unknown');
    });

    it('공백·인용부호 차이만 정규화한다(대소문자·문구는 그대로)', () => {
        const spaced = sdk400({ error: { message: "  'auto'  tool choice requires\n--enable-auto-tool-choice and   --tool-call-parser" } });
        expect(classifyToolFailure(spaced, sent())).toBe('unsupported');
        const cased = sdk400({ error: { message: '"AUTO" Tool Choice Requires --enable-auto-tool-choice and --tool-call-parser' } });
        expect(classifyToolFailure(cased, sent())).toBe('unknown');
    });

    it('일반 400 정책은 그대로 — canFallback(400) 은 false', () => {
        expect(canFallback(400)).toBe(false);
        expect(canFallback(401)).toBe(true);
    });
});

describe('R2 — 다른 400·도구 없음·named 는 미확정', () => {
    it.each([
        ['비전', { error: { message: 'Image input is not supported for this model' } }],
        ['스키마', { error: { message: "Invalid schema for function 'save_note': 'type' is required" } }],
        ['잔액', { error: { code: 'insufficient_user_quota', message: 'credit insufficient balance: balance=0 required=18' } }],
        ['문맥 초과', { error: { message: "This model's maximum context length is 8192 tokens" } }],
        ['일반 invalid_request_error', { error: { type: 'invalid_request_error', message: 'Invalid request' } }],
    ])('%s 400 → unknown', (_label, body) => {
        const err = sdk400(body);
        expect(classifyToolFailure(err, sent())).toBe('unknown');
        expect(classifyToolFailure(mapOpenAIError(err), sent())).toBe('unknown');
    });

    it('문구가 앱 메시지(err.message)에만 있고 공급자 error 필드에 없으면 unknown — 프롬프트·임의 문자열 제외', () => {
        const err = Object.assign(new Error('"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser'), { status: 400 });
        expect(classifyToolFailure(err, sent())).toBe('unknown');
    });

    it('도구를 보내지 않은 요청에 같은 400 본문이 와도 unknown', () => {
        expect(classifyToolFailure(sdk400(AUTO_CHOICE_400_BODY), sent({ toolCount: 0, choice: 'none' }))).toBe('unknown');
    });
});

describe('R3 — 인증·한도·5xx·시간 초과·취소는 판정하지 않고 기존 분류 유지', () => {
    it.each([
        [401, 'denied'], [403, 'denied'], [429, 'rate_limit'], [500, 'transient'], [503, 'transient'], [408, 'transient'],
    ])('%s → unknown, modelFailure kind=%s 유지', (status, kind) => {
        const err = sdkStatus(status, AUTO_CHOICE_400_BODY.error.message);
        expect(classifyToolFailure(err, sent())).toBe('unknown');
        expect(modelFailure(err).kind).toBe(kind);
    });

    it('연결 시간 초과·취소 → unknown', () => {
        expect(classifyToolFailure(new Error('Request timed out.'), sent())).toBe('unknown');
        const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
        expect(classifyToolFailure(abort, sent())).toBe('unknown');
        expect(modelFailure(abort).kind).toBe('cancelled');
    });
});

describe('R4 — 정상 응답의 지원 판정', () => {
    const tools = [{ function: { name: 'qa_lookup', parameters: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] } } }];

    it('본문만 온 200 은 unknown', () => {
        expect(classifyToolSuccess([], sent(), tools)).toBe('unknown');
        expect(classifyToolSuccess(undefined, sent(), tools)).toBe('unknown');
    });

    it('잘못된 도구 인자(필수 키 없음·파싱 실패 강등 {}·배열·null)·모르는 이름은 unknown', () => {
        expect(classifyToolSuccess([{ name: 'qa_lookup', args: {} }], sent(), tools)).toBe('unknown');
        expect(classifyToolSuccess([{ name: 'qa_lookup', args: null }], sent(), tools)).toBe('unknown');
        expect(classifyToolSuccess([{ name: 'qa_lookup', args: ['x'] }], sent(), tools)).toBe('unknown');
        expect(classifyToolSuccess([{ name: 'other', args: { code: 'SYN-01' } }], sent(), tools)).toBe('unknown');
    });

    it('기대한 이름과 필수 인자를 갖춘 호출만 supported', () => {
        expect(classifyToolSuccess([{ name: 'qa_lookup', args: { code: 'SYN-01' } }], sent(), tools)).toBe('supported');
    });

    it('내부 모델 호출은 판정하지 않는다', () => {
        expect(classifyToolSuccess([{ name: 'qa_lookup', args: { code: 'SYN-01' } }], sent({ external: false }), tools)).toBe('unknown');
    });
});

describe('decideToolRoute', () => {
    it('미지원이 확인되지 않으면 언제나 normal', () => {
        for (const req of ['none', 'optional', 'required'] as const) {
            expect(decideToolRoute(req, 'unknown', true)).toBe('normal');
            expect(decideToolRoute(req, 'supported', false)).toBe('normal');
        }
    });
    it('미지원: 선택적은 text-only, 필수는 내부(local) 또는 중단(blocked), 도구 없음은 normal', () => {
        expect(decideToolRoute('none', 'unsupported', true)).toBe('normal');
        expect(decideToolRoute('optional', 'unsupported', true)).toBe('text-only');
        expect(decideToolRoute('required', 'unsupported', true)).toBe('local');
        expect(decideToolRoute('required', 'unsupported', false)).toBe('blocked');
    });
});

describe('isConfirmedEmptyStop — 신규 빈 응답 전환 대상', () => {
    it('stop + 본문·도구·추론 없음만 참', () => {
        expect(isConfirmedEmptyStop({ finishReason: 'stop', content: '', toolCallCount: 0 })).toBe(true);
    });
    it.each([
        ['길이 제한', { finishReason: 'length', content: '' }],
        ['거절', { finishReason: 'content_filter', content: '' }],
        ['종료 사유 미상', { finishReason: null, content: '' }],
        ['표시된 본문', { finishReason: 'stop', content: '부분' }],
        ['추론만', { finishReason: 'stop', content: '', thinking: '생각' }],
        ['도구 조각 유실', { finishReason: 'stop', content: '', droppedToolFragment: true }],
        ['취소', { finishReason: 'stop', content: '', aborted: true }],
        ['도구 호출', { finishReason: 'stop', content: '', toolCallCount: 1 }],
    ])('%s → false', (_label, shape) => {
        expect(isConfirmedEmptyStop(shape)).toBe(false);
    });
});

describe('내부 분류 표식', () => {
    it('원래 오류의 메시지·status·code 를 바꾸지 않고 열거되지 않는 표식만 붙인다', () => {
        const err = mapOpenAIError(sdk400(AUTO_CHOICE_400_BODY));
        const before = { message: err.message, code: (err as { code?: string }).code, status: modelFailure(err).status, keys: Object.keys(err) };
        tagToolRoute(err, 'local', 'tool_unsupported');
        expect(toolRouteOf(err)).toEqual({ route: 'local', reason: 'tool_unsupported' });
        expect({ message: err.message, code: (err as { code?: string }).code, status: modelFailure(err).status, keys: Object.keys(err) }).toEqual(before);
        expect(toolRouteOf(new Error('plain'))).toBeNull();
    });
    it('ExternalToolRouteError 는 NOT_SUPPORTED 코드와 경로 표식을 갖는다', () => {
        const e = new ExternalToolRouteError('empty_tool_turn', 'x', 'blocked');
        expect(e.code).toBe('NOT_SUPPORTED');
        expect(e.reason).toBe('empty_tool_turn');
        expect(toolRouteOf(e)).toEqual({ route: 'blocked', reason: 'empty_tool_turn' });
    });
});
