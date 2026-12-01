/**
 * ============================================================
 * MCP Schema - Model Context Protocol Zod 검증 스키마
 * ============================================================
 *
 * MCP 도구 실행 및 서버 변경 요청의 유효성을 검증하는
 * Zod 스키마와 추론된 TypeScript 타입을 정의합니다.
 *
 * @module schemas/mcp.schema
 */
import { z } from 'zod';
import { SCHEMA_LIMITS } from '../config/http-data-limits';

const { mcp: M } = SCHEMA_LIMITS;

/**
 * MCP 도구 실행 스키마
 * @property {Record<string, unknown>} [arguments] - 도구 인수 (선택, 기본값: {})
 */
export const mcpToolExecuteSchema = z.object({
    arguments: z.record(z.string(), z.unknown()).optional().default({})
});

/**
 * 기존 MCP 서버의 env 교체 (자격증명 로테이션) 요청 스키마.
 *
 * 부분 갱신이라 전달된 키만 바뀐다. 빈 문자열은 거부 — "값을 지운다"와 "안 바꾼다"가
 * 구분되지 않아 실수로 자격증명을 날리는 경로가 되기 때문이며, 안 바꿀 키는 아예 빼면 된다.
 * 키 이름은 환경변수 관례(영문 대문자/숫자/밑줄)로 제한해 spawn 인자 오염을 차단한다.
 */
export const mcpServerEnvUpdateSchema = z.object({
    env: z.record(
        z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, '환경변수 키 형식이 올바르지 않습니다').max(M.ENV_KEY_MAX),
        z.string().min(1, '값은 비울 수 없습니다').max(M.ENV_VALUE_MAX),
    ).refine((v) => Object.keys(v).length > 0, { message: '변경할 환경변수를 1개 이상 지정하세요' })
        .refine((v) => Object.keys(v).length <= M.ENV_COUNT_MAX, { message: `한 번에 최대 ${M.ENV_COUNT_MAX}개까지 변경할 수 있습니다` }),
});

/**
 * MCP 서버 사용 여부 토글 (PATCH /api/mcp/servers/:id/enabled)
 *
 * `enabled=false` 는 "이 서버를 쓰지 않는다"는 사용자 의사표시다 — 삭제와 달리 되돌릴 수
 * 있어, 연결이 안 되는 서버(예: OAuth 미지원 원격 MCP)를 목록에서 치우되 설정은 보존한다.
 */
export const mcpServerEnabledUpdateSchema = z.object({
    enabled: z.boolean(),
});

/**
 * MCP 서버 자동 연결 토글 (PATCH /api/mcp/servers/:id/auto-spawn)
 *
 * `auto_spawn=true` 면 로그인/채팅 시작/재시작 복구 때 supervisor 가 알아서 띄운다.
 * false 는 "필요할 때만 손으로 [연결]" — 사용 여부(`enabled`)와는 별개 축.
 */
export const mcpServerAutoSpawnUpdateSchema = z.object({
    auto_spawn: z.boolean(),
});

/**
 * 서버 이름 변경 요청 스키마.
 *
 * 이름은 곧 **도구 네임스페이스**(displayName::tool)이자 tool-merger 의 의도 매칭 키다.
 * 같은 카탈로그 템플릿을 여러 접속처에 설치할 때 서로 구분하는 유일한 수단이라, 설치 후에도
 * 바꿀 수 있어야 한다. 문자 집합은 카탈로그 설치의 이름과 동일하게 제한한다 —
 * 네임스페이스 구분자·셸 인자 오염을 막기 위함.
 */
export const mcpServerRenameSchema = z.object({
    name: z.string().min(1).max(M.NAME_MAX).regex(/^[a-zA-Z0-9_-]+$/, {
        message: 'name 은 영숫자/언더스코어/하이픈만 허용',
    }),
});

