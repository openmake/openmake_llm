/**
 * 자동 도구 선택을 켜지 않은 OpenAI 호환 upstream 대역 — 외부 도구 판정(하네스 P1)의 격리 시험용.
 *
 * vLLM 계열 서버가 `--enable-auto-tool-choice` 없이 떠 있으면, 도구를 실었고 `tool_choice` 가 없거나 'auto' 인 요청을
 * HTTP 400 으로 거절한다(스트리밍·비스트리밍 같은 400). 도구 없는 요청과 named·required·none 선택은 받는다.
 * 이 대역은 그 규칙을 요청 모양으로 판단해 실제 HTTP 로 돌려준다 — 몇 번째 요청인지로 정하지 않는다.
 * 받은 요청의 모양(stream·도구 수·tool_choice)을 남겨, 경로마다 무엇을 보냈는지 시험이 단언할 수 있게 한다.
 *
 * 공급자 이름은 쓰지 않는다. 문구는 upstream 이 실제로 보내는 원문이다 — 제품의 판정 문구(llm/external-tool-policy)는
 * 이 원문의 앞부분이고 모듈 밖으로 내보내지 않는다. 대역이 제품 문구를 그대로 쓰면 "제품 문구가 실제 원문과 맞는가" 는
 * 시험되지 않으므로 원문을 여기 한 곳에만 둔다.
 */
import { startLlmFixture, sseChunk, type FixtureReply, type LlmFixture } from './llm-fixture-server';

/** upstream 이 거절할 때의 HTTP 상태 */
export const HTTP_BAD_REQUEST = 400;

/** vLLM 이 자동 도구 선택을 켜지 않았을 때 보내는 오류 원문(2026-12-13 운영 에이전트 경로에서 관측) */
export const AUTO_TOOL_CHOICE_UPSTREAM_MESSAGE = '"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set';

/** 대조군 — 도구 요청에 대한 400 이지만 문구가 다르다(스키마 오류). 판정 대상이 아니어야 한다 */
export const OTHER_TOOL_400_MESSAGE = "Invalid 'tools': function parameters schema validation failed";

/**
 * 거절 본문의 형태.
 * - direct: upstream 이 그대로 준 OpenAI 호환 오류 객체
 * - gateway-wrapped: 게이트웨이가 upstream 오류를 자기 접두어로 감싸 다시 준 형태(문구 앞에 다른 글이 붙는다)
 */
export type RejectionForm = 'direct' | 'gateway-wrapped';

const GATEWAY_WRAP_PREFIX = 'BadRequestError: upstream exception - ';

export function badRequestBody(message: string, form: RejectionForm = 'direct'): Record<string, unknown> {
    return form === 'direct'
        ? { error: { message, type: 'BadRequestError', param: null, code: HTTP_BAD_REQUEST } }
        : { error: { message: `${GATEWAY_WRAP_PREFIX}${message}`, type: null, param: null, code: String(HTTP_BAD_REQUEST) } };
}

/**
 * 도구를 실은 자동 선택 요청을 어떻게 다루는가.
 * - reject: 400(본문은 rejection) — 자동 도구 선택을 켜지 않은 서버
 * - empty-stop: 200 으로 본문·도구 호출 없이 stop — 운영 채팅(게이트웨이·스트리밍) 경로에서 관측된 증상
 * - accept: 받아서 대본대로 답한다 — 자동 도구 선택을 켠 서버(로컬 모델 등)
 */
export type AutoToolMode = 'reject' | 'empty-stop' | 'accept';

/** 받은 요청의 모양 — 본문·도구 인자는 남기지 않는다 */
export interface WireShape {
    stream: boolean;
    toolCount: number;
    /** 요청에 실린 tool_choice(없으면 undefined) */
    toolChoice: unknown;
    /** 이 요청을 400 으로 거절했는가 */
    rejected: boolean;
}

export interface AutoToolChoiceUpstream {
    fixture: LlmFixture;
    /** 자동 선택 + 도구 요청의 처리 방식 */
    mode: AutoToolMode;
    /** reject 일 때의 400 본문 */
    rejection: Record<string, unknown>;
    /** reject 모드에서도 앞의 N 건은 받는다 — 게이트웨이가 자동 도구 선택을 켠 배포와 끈 배포 사이를 오가는 경우 */
    acceptFirstToolRequests: number;
    /** 받은 요청의 대본 — n 은 받아들인(거절하지 않은) 요청 순번. 스트림 청크로 쓰면 비스트리밍 요청에는 같은 내용을 JSON 으로 준다 */
    reply: (n: number, body: Record<string, unknown>) => FixtureReply;
    shapes: WireShape[];
    rejectedCount(): number;
    /** 시험 사이 초기화 — 기록을 비우고 기본값(reject·direct 원문·대본 텍스트)으로 */
    reset(defaults?: Partial<Pick<AutoToolChoiceUpstream, 'mode' | 'rejection' | 'acceptFirstToolRequests' | 'reply'>>): void;
    close(): Promise<void>;
}

/** 스트림 대본 → 비스트리밍 요청이면 같은 내용의 JSON 응답으로 바꾼다. */
export function asRequested(body: Record<string, unknown>, r: FixtureReply): FixtureReply {
    if (body.stream || r.kind !== 'stream') return r;
    const message: Record<string, unknown> = { role: 'assistant', content: '' };
    let finish: string | null = null;
    let usage: unknown;
    for (const c of r.chunks) {
        const choice = (c.choices as Array<{ delta: Record<string, unknown>; finish_reason: string | null }>)[0];
        if (typeof choice.delta.content === 'string') message.content = String(message.content) + choice.delta.content;
        if (choice.delta.tool_calls) message.tool_calls = (choice.delta.tool_calls as Array<Record<string, unknown>>).map(({ index: _i, ...tc }) => tc);
        if (choice.finish_reason) finish = choice.finish_reason;
        if (c.usage) usage = c.usage;
    }
    return { kind: 'json', body: { id: 'chatcmpl-fixture', object: 'chat.completion', model: 'fixture', choices: [{ index: 0, message, finish_reason: finish }], ...(usage ? { usage } : {}) } };
}

export const textReply = (text: string): FixtureReply => ({ kind: 'stream', chunks: [sseChunk({ role: 'assistant', content: text }), sseChunk({}, { finish_reason: 'stop' })] });
/** 확정된 빈 stop — 본문·도구 호출·추론 없이 정상 종료 */
export const emptyStopReply = (): FixtureReply => ({ kind: 'stream', chunks: [sseChunk({ role: 'assistant' }), sseChunk({}, { finish_reason: 'stop' })] });
/** args 가 문자열이면 그대로 보낸다 — 모델이 깨진 JSON 인자를 낸 경우를 흉내 낼 때 */
export const toolCallReply = (id: string, name: string, args: Record<string, unknown> | string): FixtureReply => ({
    kind: 'stream',
    chunks: [
        sseChunk({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } }] }),
        sseChunk({}, { finish_reason: 'tool_calls' }),
    ],
});

const toolCountOf = (body: Record<string, unknown>): number => (Array.isArray(body.tools) ? body.tools.length : 0);
/** vLLM 규칙: 도구가 있고 tool_choice 가 없거나 'auto' 면 자동 선택이다(없을 때의 기본값이 auto) */
const isAutoToolRequest = (body: Record<string, unknown>): boolean => toolCountOf(body) > 0 && (body.tool_choice === undefined || body.tool_choice === 'auto');

export async function startAutoToolChoiceUpstream(): Promise<AutoToolChoiceUpstream> {
    let accepted = 0;
    let autoSeen = 0;
    const u: AutoToolChoiceUpstream = {
        fixture: undefined as unknown as LlmFixture,
        mode: 'reject',
        rejection: badRequestBody(AUTO_TOOL_CHOICE_UPSTREAM_MESSAGE),
        acceptFirstToolRequests: 0,
        reply: () => textReply('upstream text'),
        shapes: [],
        rejectedCount: () => u.shapes.filter((s) => s.rejected).length,
        reset(defaults = {}) {
            u.fixture.requests.length = 0;
            u.fixture.headers.length = 0;
            u.shapes.length = 0;
            accepted = 0;
            autoSeen = 0;
            u.mode = defaults.mode ?? 'reject';
            u.rejection = defaults.rejection ?? badRequestBody(AUTO_TOOL_CHOICE_UPSTREAM_MESSAGE);
            u.acceptFirstToolRequests = defaults.acceptFirstToolRequests ?? 0;
            u.reply = defaults.reply ?? (() => textReply('upstream text'));
        },
        close: () => u.fixture.close(),
    };
    u.fixture = await startLlmFixture((_i, body) => {
        const auto = isAutoToolRequest(body);
        const passThrough = auto && autoSeen++ < u.acceptFirstToolRequests;
        const reject = auto && !passThrough && u.mode === 'reject';
        u.shapes.push({ stream: body.stream === true, toolCount: toolCountOf(body), toolChoice: body.tool_choice, rejected: reject });
        if (reject) return { kind: 'error', status: HTTP_BAD_REQUEST, body: u.rejection };
        if (auto && !passThrough && u.mode === 'empty-stop') return asRequested(body, emptyStopReply());
        return asRequested(body, u.reply(accepted++, body));
    });
    return u;
}
