/**
 * MCP 카탈로그 템플릿 입력 검증.
 *
 * 핵심 동작:
 *   - validateCatalogArgs: 실행 인자는 args_schema.properties 키만 허용
 *   - assertNoControlEnv: 값 수정·초안 승인이 쓰는 같은 제어 키 검사
 *
 */
import { isControlEnvKey, McpCatalogInputError } from '../../../security/spawn-env-policy';
import type { McpCatalogTemplate } from '../schemas/mcp-catalog.schema';

// 라우트와 템플릿 렌더가 이 모듈 하나로 검사와 오류 형식을 쓰게 다시 내보낸다(add-on 경계 — 새 Base import 없이).
export { isControlEnvKey, McpCatalogInputError };

/**
 * 저장 전 제어 env 검사 — 제어 키(spawn-env-policy)가 있으면 키 이름만 담아 McpCatalogInputError(라우트 400)를 던진다.
 * 값은 메시지에 넣지 않는다. spawn 의 strip 은 과거에 저장된 행을 위한 방어선으로 그대로 둔다.
 * @throws {McpCatalogInputError}
 */
export function assertNoControlEnv(env: Record<string, unknown> | undefined | null): void {
    const control = Object.keys(env ?? {}).filter(isControlEnvKey);
    if (control.length > 0) throw new McpCatalogInputError(`허용되지 않은 환경변수 키: ${control.join(', ')}`);
}

type SchemaShape = { properties?: Record<string, unknown>; required?: unknown };

function schemaOf(raw: unknown): { keys: Set<string>; required: string[] } {
    const s = (raw ?? {}) as SchemaShape;
    const keys = new Set(Object.keys(s.properties ?? {}));
    const required = Array.isArray(s.required) ? s.required.filter((k): k is string => typeof k === 'string') : [];
    return { keys, required };
}

/**
 * 템플릿 실행 인자 검증 — args_schema.properties 안의 키만, 필수는 빠짐없이. 값의 모양은 렌더(assertCatalogArgValue)가 본다.
 * @throws {McpCatalogInputError}
 */
export function validateCatalogArgs(template: Pick<McpCatalogTemplate, 'args_schema'>, args: Readonly<Record<string, unknown>>): void {
    const schema = schemaOf(template.args_schema);
    const unknown = Object.keys(args).filter((k) => !schema.keys.has(k));
    if (unknown.length > 0) throw new McpCatalogInputError(`허용되지 않은 args 키: ${unknown.join(', ')}`);
    const missing = schema.required.filter((k) => args[k] === undefined);
    if (missing.length > 0) throw new McpCatalogInputError(`필수 args 누락: ${missing.join(', ')}`);
}
