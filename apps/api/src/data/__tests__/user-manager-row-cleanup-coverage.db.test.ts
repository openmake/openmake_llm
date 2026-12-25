/**
 * 사용자 id 를 담는 열이 계정 삭제 정리에서 빠지지 않았는지 실제 스키마로 대조한다(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 *
 * users 로 가는 FK 가 있으면 CASCADE·SET NULL 이 처리한다. FK 없는 열은 정리 목록(data/user-manager-row-cleanup)에 있거나,
 * 여기 KEPT 에 남기는 이유가 있어야 한다. 새 표를 만들고 둘 다 하지 않으면 이 시험이 실패한다.
 */
import { Pool } from 'pg';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ADDON_OWNED_CORE_TABLES } from '../../config/addon-boundary';
import { USER_ROW_STATEMENTS } from '../user-manager-row-cleanup';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const DB_DIR = resolve(__dirname, '../../../../../db');

/** 남기는 열과 이유. 사용자 행이 사라지면 번호만 남아 누구인지 알 수 없다 */
const KEPT: Readonly<Record<string, string>> = {
    'agent_task_approvals.user_id': '작업(agent_tasks)이 지워질 때 함께 지워진다',
    'organization_group_members.user_id': '조직 멤버십이 지워질 때 함께 지워진다',
    'chat_rate_limits.user_key': '시간 창이 지나면 정리 작업이 지운다',
    'push_subscriptions_store.user_key': '같은 행을 user_id 로 지운다',
    'user_memories.scope': '사용자 id 가 아니라 메모리 범위의 종류다(126)',
    'agent_task_approval_events.actor_id': '남의 작업에 남은 승인 이력',
    'agent_task_approvals.decided_by': '남의 작업에 남은 승인 이력',
    'artifact_comments.resolved_by': '남의 아티팩트에 남은 해결 표시',
    'alert_history.acknowledged_by': '운영 알림을 확인한 관리자',
    'prompt_template_versions.changed_by': '프롬프트 변경 이력',
    'user_extensions.permissions_reviewed_by': '남의 확장에 남은 검토 표시',
    'rsi_promotions.approved_by': 'RSI 지침을 승인한 관리자 — 지침은 승인한 계정이 지워져도 유효해 승인 이력을 남긴다(249)',
    'rsi_suggestions.decided_by': '지침 정리 제안을 결정한 관리자 — 승인 이력과 같은 까닭으로 남긴다(255)',
    'rsi_preregistrations.registered_by': "사용자 id 가 아니라 등록한 역할이다('admin' | 'scheduler', 248)",
};

const USER_REFERENCE = /(^|_)(user|owner|actor|subject|caller|assignee)(_user)?_(id|key)$|_by$|_by_user_id$|^scope$/;

/** 코어 스키마(db/init·db/migrations)가 만든 표 — add-on 소유 표는 그 add-on 의 데이터 모듈이 맡는다 */
function coreTables(): Set<string> {
    const files = ['init', 'migrations'].flatMap((dir) => readdirSync(resolve(DB_DIR, dir)).filter((f) => f.endsWith('.sql')).map((f) => resolve(DB_DIR, dir, f)));
    const names = files.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(?:public\.)?(\w+)/gi)].map((m) => m[1]));
    const addonOwned = new Set(Object.values(ADDON_OWNED_CORE_TABLES).flat());
    return new Set(names.filter((n) => !addonOwned.has(n)));
}

/** 정리 문장이 조건으로 쓰는 열 — 'DELETE FROM t WHERE c = $1' · 'UPDATE t SET … WHERE … c = $1' */
function cleanedColumns(): Set<string> {
    return new Set(USER_ROW_STATEMENTS.map((sql) => {
        const table = /(?:DELETE FROM|UPDATE)\s+(\w+)/.exec(sql)?.[1];
        const column = /(\w+) = \$1\s*$/.exec(sql)?.[1];
        if (!table || !column) throw new Error(`정리 문장의 표·열을 읽지 못했다: ${sql}`);
        return `${table}.${column}`;
    }));
}

describeOrSkip('계정 삭제 정리 — 스키마 대조 (실제 Postgres)', () => {
    let pool: Pool;
    let withoutFk: string[];

    beforeAll(async () => {
        pool = new Pool({ connectionString: CONN, max: 1 });
        const tables = coreTables();
        const { rows } = await pool.query<{ table_name: string; column_name: string }>(
            `SELECT c.table_name, c.column_name FROM information_schema.columns c
               JOIN information_schema.tables t USING (table_schema, table_name)
              WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
                AND NOT EXISTS (
                    SELECT 1 FROM pg_constraint k JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY(k.conkey)
                     WHERE k.contype = 'f' AND k.confrelid = 'public.users'::regclass AND k.confdeltype IN ('c', 'n')
                       AND k.conrelid = format('public.%I', c.table_name)::regclass AND a.attname = c.column_name)`);
        withoutFk = rows.filter((r) => tables.has(r.table_name) && USER_REFERENCE.test(r.column_name)).map((r) => `${r.table_name}.${r.column_name}`);
    });
    afterAll(() => pool.end());

    it('FK 없는 사용자 열은 모두 정리되거나, 남기는 이유가 적혀 있다', () => {
        const cleaned = cleanedColumns();
        expect(withoutFk.length).toBeGreaterThan(Object.keys(KEPT).length);
        expect(withoutFk.filter((c) => !cleaned.has(c) && !(c in KEPT)).sort()).toEqual([]);
    });

    it('남기는 목록에 이미 없는 열이나 정리하는 열이 섞여 있지 않다', () => {
        const cleaned = cleanedColumns();
        expect(Object.keys(KEPT).filter((c) => !withoutFk.includes(c) || cleaned.has(c))).toEqual([]);
    });
});
