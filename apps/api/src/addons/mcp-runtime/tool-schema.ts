/**
 * 외부 MCP 도구 스키마 → 내부 MCPTool 변환 (external-client 에서 분리 — 파일 크기 가드).
 *
 * 내부 도구 스키마는 type·properties·required 만 싣는다. 외부 서버(Pydantic·zod 생성 스키마)는 공용 타입을
 * 최상위 `$defs`(draft-07 은 `definitions`)에 두고 `$ref` 로 가리키는데, 최상위 정의가 버려지면 properties 안의
 * 참조가 끊긴 채 모델에 간다 — 모델은 그 인자의 모양을 모르고, 엄격한 문법 컴파일러는 스키마를 거절한다.
 * 그래서 로컬 참조를 정의 내용으로 풀어 넣는다(인라인).
 *
 * @module addons/mcp-runtime/tool-schema
 */
import type { MCPTool, MCPToolResult } from '../../tool-contract/types';
import { MCP_HIDDEN_TOOL_ARGS } from '../../config/runtime-limits';
import { MCP_TOOL_SCHEMA } from '../../config/agent-task-browser-web';
import { createLogger } from '../../utils/logger';

const logger = createLogger('ExternalMCP');

/** MCP 클라이언트(SDK)가 돌려주는 도구 형식. */
export interface SDKTool {
    name: string;
    description?: string;
    annotations?: { readOnlyHint?: unknown };
    inputSchema?: {
        type: string;
        properties?: Record<string, unknown>;
        required?: string[];
        [key: string]: unknown;
    };
}

type Json = Record<string, unknown>;

/** 스키마 키워드로서의 정의 저장소 — 풀고 나면 버린다. */
const DEF_KEYS: ReadonlySet<string> = new Set(['$defs', 'definitions']);
/** 값이 "이름 → 스키마" 인 키워드 — 이름은 키워드가 아니므로(인자 이름이 definitions 일 수 있다) 값만 내려간다. */
const SCHEMA_MAP_KEYS: ReadonlySet<string> = new Set(['properties', 'patternProperties', 'dependentSchemas']);

function isObject(v: unknown): v is Json {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 로컬 JSON 포인터(`#/$defs/Name`)를 root 에서 찾는다. 외부 참조·없는 경로는 undefined. */
function lookupLocalRef(root: Json, ref: string): unknown {
    if (!ref.startsWith('#/')) return undefined;
    let cur: unknown = root;
    for (const raw of ref.slice(2).split('/')) {
        if (!isObject(cur)) return undefined;
        cur = cur[raw.replace(/~1/g, '/').replace(/~0/g, '~')];
    }
    return cur;
}

function resolveNode(node: unknown, root: Json, stack: readonly string[]): unknown {
    if (Array.isArray(node)) return node.map((item) => resolveNode(item, root, stack));
    if (!isObject(node)) return node;
    const out: Json = {};
    const ref = node.$ref;
    if (typeof ref === 'string') {
        // 순환(자기 참조)·깊이 상한·찾을 수 없는 참조는 풀지 않고 참조만 뗀다 — 제약 없는 스키마로 남는다.
        const target = stack.includes(ref) || stack.length >= MCP_TOOL_SCHEMA.REF_MAX_DEPTH ? undefined : lookupLocalRef(root, ref);
        if (isObject(target)) Object.assign(out, resolveNode(target, root, [...stack, ref]));
    }
    for (const [key, value] of Object.entries(node)) {
        if (key === '$ref' && typeof value === 'string') continue;
        if (DEF_KEYS.has(key) && isObject(value)) continue;
        out[key] = SCHEMA_MAP_KEYS.has(key) && isObject(value)
            ? Object.fromEntries(Object.entries(value).map(([name, schema]) => [name, resolveNode(schema, root, stack)]))
            : resolveNode(value, root, stack);
    }
    return out;
}

/** PURE: 스키마의 로컬 `$ref` 를 정의 내용으로 풀고 최상위 정의(`$defs`·`definitions`)를 뺀 새 스키마. */
export function inlineLocalRefs(schema: Json): Json {
    return resolveNode(schema, schema, []) as Json;
}

/** SDK 도구 → 내부 MCPTool. 참조를 풀고, 호스트 프로토콜용 인자(MCP_HIDDEN_TOOL_ARGS)는 모델에게 보이지 않게 뺀다 — 보이면 지어낸다. */
export function sdkToolToMCPTool(sdkTool: SDKTool): MCPTool {
    const schema: Json = sdkTool.inputSchema ?? {};
    const resolved = MCP_TOOL_SCHEMA.INLINE_REFS_ENABLED ? inlineLocalRefs(schema) : schema;
    const properties = Object.fromEntries(
        Object.entries(isObject(resolved.properties) ? resolved.properties : {})
            .filter(([key]) => !MCP_HIDDEN_TOOL_ARGS.has(key)),
    );
    return {
        name: sdkTool.name,
        description: sdkTool.description || '',
        inputSchema: {
            type: 'object',
            properties,
            required: (sdkTool.inputSchema?.required || []).filter((key) => !MCP_HIDDEN_TOOL_ARGS.has(key)),
        },
    };
}

/** 스키마에서 숨긴 인자가 들어와도(mcp_call 메타 도구 경유·이전 턴 기억) 서버로 보내지 않는다. */
export function dropHiddenArgs(args: Record<string, unknown>, tool: string): Record<string, unknown> {
    const hidden = Object.keys(args).filter((key) => MCP_HIDDEN_TOOL_ARGS.has(key));
    if (hidden.length === 0) return args;
    logger.info(`"${tool}" 호출에서 숨김 인자 제거: ${hidden.join(', ')}`);
    return Object.fromEntries(Object.entries(args).filter(([key]) => !MCP_HIDDEN_TOOL_ARGS.has(key)));
}

/**
 * SDK callTool 결과 타입
 *
 * MCP 클라이언트의 callTool 반환값입니다.
 * sdkResultToMCPToolResult()에서 MCPToolResult로 변환합니다.
 *
 * @interface SDKCallToolResult
 */
export interface SDKCallToolResult {
    /** 결과 콘텐츠 배열 */
    content?: Array<{
        /** 콘텐츠 타입 */
        type: string;
        /** 텍스트 콘텐츠 */
        text?: string;
        /** 바이너리 데이터 */
        data?: string;
        /** MIME 타입 */
        mimeType?: string;
    }>;
    /**
     * 구조화 출력 (MCP 2025-06-18 리비전) — `outputSchema` 를 선언한 도구가 돌려주는 JSON.
     * 규약상 서버는 같은 내용을 `content` 텍스트로도 실어야 하지만, 그러지 않는 서버가 있다.
     */
    structuredContent?: unknown;
    /** 에러 발생 여부 */
    isError?: boolean;
}

/**
 * SDK CallToolResult → MCPToolResult 변환
 *
 * SDK 결과의 content 타입을 MCPToolResult 호환 타입으로 매핑합니다.
 * 빈 결과인 경우 '(empty result)' 텍스트를 추가합니다.
 *
 * @param result - SDK callTool 결과
 * @returns MCPToolResult 형식의 결과
 */
export function sdkResultToMCPToolResult(result: SDKCallToolResult): MCPToolResult {
    const content = (result.content || []).map((item) => {
        const entry: { type: 'text' | 'image' | 'resource'; text?: string; data?: string; mimeType?: string } = {
            type: item.type === 'image' ? 'image' : item.type === 'resource' ? 'resource' : 'text',
        };
        if (item.text !== undefined) entry.text = item.text;
        if (item.data !== undefined) entry.data = item.data;
        if (item.mimeType !== undefined) entry.mimeType = item.mimeType;
        return entry;
    });

    // 빈 결과 방지 — content 가 비었는데 구조화 출력(MCP 2025-06-18)이 있으면 그것을 싣는다.
    // (규약은 텍스트 폴백 동반을 요구하지만 지키지 않는 서버가 있고, 그때 모델에게
    //  '(empty result)' 만 가면 도구가 실패한 것처럼 보인다 — 조용한 실패)
    if (content.length === 0) {
        const structured = serializeStructuredContent(result.structuredContent);
        content.push({ type: 'text', text: structured ?? '(empty result)' });
    }

    return {
        content,
        isError: result.isError || false,
    };
}

/**
 * 구조화 출력(structuredContent)을 도구 결과 텍스트로 직렬화한다.
 *
 * content 가 비었을 때의 폴백 전용 — 값이 없거나 직렬화할 수 없으면 null 을 돌려
 * 호출부가 종전 '(empty result)' 를 쓰게 한다. 상한은 도구 결과 절단이 뒤에서
 * 처리하므로 여기서 따로 자르지 않는다.
 */
export function serializeStructuredContent(value: unknown): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value === 'string') return value.length > 0 ? value : null;
    try {
        const json = JSON.stringify(value, null, 2);
        return json && json !== '{}' && json !== '[]' ? json : null;
    } catch {
        return null;
    }
}

/**
 * LLM Function Calling 도구 형식 (OpenAI 호환)
 *
 * vLLM/LiteLLM 의 chat.completions.create({ tools }) 가 요구하는 형식입니다.
 * MCPTool 을 이 형식으로 변환하여 LLM 에 전달합니다.
 *
 * @interface LLMTool
 */
export interface LLMTool {
    /** 도구 타입 (항상 'function') */
    type: 'function';
    /** 도구 함수 정의 */
    function: {
        /** 도구 이름 */
        name: string;
        /** 도구 설명 */
        description: string;
        /** 입력 파라미터 스키마 */
        parameters: {
            /** 스키마 타입 */
            type: string;
            /** 파라미터 속성 정의 */
            properties: Record<string, unknown>;
            /** 필수 파라미터 목록 */
            required?: string[];
        };
    };
}

/** MCPTool → LLM 도구 형식 */
export function toLLMTool(tool: MCPTool): LLMTool {
    return {
        type: 'function' as const,
        function: {
            name: tool.name,
            description: tool.description,
            parameters: {
                type: tool.inputSchema.type,
                properties: tool.inputSchema.properties,
                required: tool.inputSchema.required,
            },
        },
    };
}
