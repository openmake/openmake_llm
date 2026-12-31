/**
 * 파일로 내보낼 때 필요한 저장 기록 — 스킬의 판과 도구 사용 규칙. 내려받기와 마켓플레이스 게시가 함께 쓴다.
 * 실패는 던진다 — "이 도구는 쓰지 않는다"는 규칙이 빠진 파일을 말없이 주지 않는다.
 *
 * @module addons/skill-runtime/data/skill-file-record
 */
import type { SkillFileRecord, SkillToolBinding } from '../../../runtime-ports/component-stores';
import { SKILL_VERSION_LATEST_ORDER_SQL } from './skill-manifest-sync';

type QueryFn = <T extends Record<string, unknown>>(sql: string, params: string[][]) => Promise<{ rows: T[] }>;

/** 머리말에 적힌 판. 저장된 머리말은 YAML 로 읽히지 않을 수 있어(따옴표 없는 설명) 다른 소비처처럼 줄로 읽는다 */
function writtenVersion(manifestYaml: string | null): string | undefined {
    return /^version:[ \t]*(['"]?)([^\s'"#]+)\1[ \t]*(?:#.*)?$/m.exec((manifestYaml ?? '').replaceAll('\r', ''))?.[2];
}

/**
 * 판은 주입이 쓰는 최신 manifest 행에서 읽는다. 업데이트는 그 행의 머리말만 새 판으로 바꾸고 `version` 칸은 처음 설치한 판으로 두므로 머리말이 먼저다.
 * 물은 스킬은 기록이 없어도 모두 답에 있다.
 */
export async function skillFileRecords(query: QueryFn, ids: readonly string[]): Promise<Map<string, SkillFileRecord>> {
    const records = await query<{ id: string; version: string | null; manifest_yaml: string | null; tool_bindings: SkillToolBinding[] }>(
        `SELECT ids.id, m.version, m.manifest_yaml,
                COALESCE((SELECT json_agg(json_build_object('toolName', b.tool_name, 'mode', b.binding_mode, 'argsSchema', b.args_schema_json) ORDER BY b.tool_name COLLATE "C")
                            FROM skill_tool_bindings b WHERE b.skill_id = ids.id), '[]'::json) AS tool_bindings
           FROM unnest($1::text[]) AS ids(id)
           LEFT JOIN LATERAL (
                SELECT version, manifest_yaml FROM skill_manifests WHERE skill_manifests.id = ids.id ORDER BY ${SKILL_VERSION_LATEST_ORDER_SQL} LIMIT 1
           ) m ON TRUE`,
        [[...ids]],
    );
    return new Map(records.rows.map((r) => [r.id, { version: writtenVersion(r.manifest_yaml) ?? r.version, tool_bindings: r.tool_bindings }]));
}
