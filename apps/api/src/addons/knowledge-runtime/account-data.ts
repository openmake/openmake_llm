/**
 * 계정 삭제·내보내기의 Knowledge 몫. 삭제는 개인 Space 만 다룬다 — 조직 Space 와 그 안의 문서는 조직의 자료라 올린 사람이 떠나도 남긴다.
 * 내보내기에는 지금 속한 조직의 Space 에 본인이 올린 문서의 목록도 싣는다(무엇을 남기고 떠나는지 알 수 있게).
 *
 * 삭제는 앱의 Space 삭제(spaces/service `deleteSpace`)와 같은 절차다: tombstone + deleted_at 으로 커밋 즉시 목록·검색에서 빠지고,
 * 문서·청크·원본 파일은 유예 뒤 정리 작업(jobs/cleanup)이 지운다. 정리 작업은 Space 행을 `purged` 로 남기므로, 행에 남는 글
 * (이름·설명·지침)과 Space 메모리는 여기서 바로 지운다 — 앱에서 이미 지운 Space 의 것도 함께.
 *
 * 꺼진 add-on 의 데이터 모듈도 불린다. 마이그레이션은 켜진 동안에만 적용되므로 표가 아예 없거나 옛 모양일 수 있다 —
 * 그래서 있는 표만 다루고, 정리 작업은 001 의 컬럼만으로 넣는다(그러지 않으면 add-on 을 끈 설치에서 계정 삭제가 막힌다).
 *
 * @module addons/knowledge-runtime/account-data
 */
import type { PoolClient } from 'pg';
import type { KnowledgeScopeType } from '@openmake/shared-types';
import { baseDataPort } from '../../runtime-ports/base-data-port';
import { getDefaultLimits } from './config/profiles';
import { kdb } from './db';
import { enqueueSpaceCleanups } from './jobs/queue';

type Tx = Pick<PoolClient, 'query'>;

const PERSONAL_SCOPE: KnowledgeScopeType = 'user';
const ORGANIZATION_SCOPE: KnowledgeScopeType = 'organization';
const DAY_MS = 24 * 60 * 60 * 1000;

interface SchemaState {
    /** 001 — Space·문서·작업 표 */
    spaces: boolean;
    /** 002(지침 컬럼)·003(Space 메모리) — 번호 순으로 적용되므로 003 의 표가 있으면 002 도 있다 */
    spaceContent: boolean;
}

async function readSchemaState(tx: Tx): Promise<SchemaState> {
    const r = await tx.query<SchemaState>(
        `SELECT to_regclass('knowledge_spaces') IS NOT NULL AS spaces,
                to_regclass('knowledge_space_memories') IS NOT NULL AS "spaceContent"`,
    );
    return r.rows[0] ?? { spaces: false, spaceContent: false };
}

/** 사용자 삭제 트랜잭션 안에서 — 던지면 사용자 삭제 전체가 되돌려진다 */
export async function erasePersonalSpaces(tx: Tx, userId: string): Promise<void> {
    const schema = await readSchemaState(tx);
    if (!schema.spaces) return;
    const scope = [PERSONAL_SCOPE, userId];

    const live = await tx.query<{ id: string }>(
        `UPDATE knowledge_spaces SET status = 'tombstoned', deleted_at = NOW(), updated_at = NOW()
         WHERE scope_type = $1 AND scope_id = $2 AND deleted_at IS NULL RETURNING id`,
        scope,
    );
    await tx.query(
        `UPDATE knowledge_spaces SET name = '', description = NULL${schema.spaceContent ? ', instructions = NULL' : ''}
         WHERE scope_type = $1 AND scope_id = $2`,
        scope,
    );
    if (schema.spaceContent) {
        await tx.query(
            `DELETE FROM knowledge_space_memories m USING knowledge_spaces s
             WHERE s.id = m.space_id AND s.scope_type = $1 AND s.scope_id = $2`,
            scope,
        );
    }
    if (live.rows.length === 0) return;
    const { purgeAfterDays } = await getDefaultLimits();
    await enqueueSpaceCleanups(tx, live.rows.map((r) => r.id), new Date(Date.now() + purgeAfterDays * DAY_MS));
}

/**
 * 내보내기 — 개인 Space 와 그 메모리, 문서의 목록(메타데이터), 속한 조직의 Space 에 본인이 올린 문서의 목록. 문서 원본·추출 텍스트는 싣지 않는다(앱에서 문서별로 받는다).
 * 지운 뒤 정리를 기다리는 행도 아직 보관 중인 본인 데이터라 deleted_at 으로 구분해 싣는다.
 */
export async function exportSpaces(userId: string): Promise<Record<string, unknown[]>> {
    const schema = await readSchemaState(kdb());
    if (!schema.spaces) return { knowledgeSpaces: [], knowledgeSpaceMemories: [], knowledgeDocuments: [], knowledgeOrganizationDocuments: [] };
    const scope = [PERSONAL_SCOPE, userId];
    const orgIds = await baseDataPort.organizations.idsOfMember(userId);
    const [spaces, memories, documents, organizationDocuments] = await Promise.all([
        kdb().query(
            `SELECT s.id, s.name, s.description, to_jsonb(s)->>'instructions' AS instructions, s.status,
                    s.created_at, s.updated_at, s.last_used_at, s.deleted_at
             FROM knowledge_spaces s WHERE s.scope_type = $1 AND s.scope_id = $2 ORDER BY s.created_at DESC`,
            scope,
        ),
        schema.spaceContent
            ? kdb().query(
                `SELECT m.id, m.space_id, m.content, m.created_at, m.updated_at
                 FROM knowledge_space_memories m JOIN knowledge_spaces s ON s.id = m.space_id
                 WHERE s.scope_type = $1 AND s.scope_id = $2 ORDER BY m.created_at DESC`,
                scope,
            )
            : { rows: [] },
        kdb().query(
            `SELECT d.id, d.space_id, d.logical_name AS name, v.mime_type, v.source_size, v.page_count, d.status,
                    d.created_at, d.updated_at, d.deleted_at
             FROM knowledge_documents d
             JOIN knowledge_spaces s ON s.id = d.space_id
             LEFT JOIN knowledge_document_versions v ON v.id = d.current_version_id
             WHERE s.scope_type = $1 AND s.scope_id = $2 ORDER BY d.created_at DESC`,
            scope,
        ),
        // 떠난 조직의 것은 싣지 않는다 — 앱에서도 볼 수 없다. Space 이름은 조직의 자료라 id 만 싣는다
        kdb().query(
            `SELECT d.id, d.space_id, s.scope_id AS organization_id, d.logical_name AS name, v.mime_type, v.source_size, v.page_count,
                    d.status, d.created_at, d.updated_at
             FROM knowledge_documents d
             JOIN knowledge_spaces s ON s.id = d.space_id
             LEFT JOIN knowledge_document_versions v ON v.id = d.current_version_id
             WHERE s.scope_type = $1 AND s.scope_id = ANY($3::text[]) AND d.created_by = $2 AND s.deleted_at IS NULL AND d.deleted_at IS NULL
             ORDER BY d.created_at DESC`,
            [ORGANIZATION_SCOPE, userId, orgIds],
        ),
    ]);
    return {
        knowledgeSpaces: spaces.rows, knowledgeSpaceMemories: memories.rows,
        knowledgeDocuments: documents.rows, knowledgeOrganizationDocuments: organizationDocuments.rows,
    };
}
