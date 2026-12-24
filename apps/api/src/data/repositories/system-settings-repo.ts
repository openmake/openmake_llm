/**
 * @module data/repositories/system-settings-repo
 * @description 운영 설정(system_settings) 저장소 — admin UI 관리, env 폴백.
 *
 * 민감 키(is_secret)의 value 는 utils/token-crypto SSoT (AES-256-GCM,
 * TOKEN_ENCRYPTION_KEY) 로 암호화 저장한다 — server-external-keys-repo 와 동일 패턴.
 *
 * @see db/migrations/092_system_settings.sql
 * @see config/system-settings-registry.ts (허용 키 화이트리스트)
 */
import { BaseRepository } from './base-repository';
import { encryptToken, tryDecryptToken } from '../../utils/token-crypto';
import { createLogger } from '../../utils/logger';

const logger = createLogger('SystemSettingsRepo');

export interface SystemSettingRow {
    key: string;
    /** 평문 값 — 복호화 실패 시 null (호출자가 미설정 취급) */
    value: string | null;
    isSecret: boolean;
    updatedAt: Date;
}

interface DbRow {
    key: string;
    value: string;
    is_secret: boolean;
    updated_at: Date;
    [key: string]: unknown;
}

function toRow(row: DbRow): SystemSettingRow {
    let value: string | null = row.value;
    if (row.is_secret) {
        const plain = tryDecryptToken(row.value);
        // 복호화 실패는 tryDecryptToken 이 null 로 내린다(비-dev 도 throw 하지 않음).
        // 실패한 키는 null(미설정 취급) 로 돌려 env 폴백이 살아나게 한다.
        if (plain === null) {
            logger.error(`설정 복호화 실패 (${row.key}) — TOKEN_ENCRYPTION_KEY 확인 필요, env 폴백으로 동작`);
            value = null;
        } else {
            value = plain;
        }
    }
    return { key: row.key, value, isSecret: row.is_secret, updatedAt: row.updated_at };
}

export class SystemSettingsRepository extends BaseRepository {
    /** 전체 설정 조회 (시크릿은 복호화, 실패 시 value=null) */
    async findAll(): Promise<SystemSettingRow[]> {
        const result = await this.query<DbRow>(`SELECT * FROM system_settings ORDER BY key`);
        return result.rows.map(toRow);
    }

    /** 저장된 설정의 판 — 어느 프로세스가 고치거나 지워도 달라진다. 값을 읽거나 복호화하지 않는다 */
    async version(): Promise<string> {
        const result = await this.query<{ version: string }>(`SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at)::text, '') AS version FROM system_settings`);
        return result.rows[0].version;
    }

    /** 키 하나 조회 — overlay 를 거치지 않고 지금 저장된 값을 봐야 하는 소비자용 */
    async findByKey(key: string): Promise<SystemSettingRow | null> {
        const result = await this.query<DbRow>(`SELECT * FROM system_settings WHERE key = $1`, [key]);
        return result.rows[0] ? toRow(result.rows[0]) : null;
    }

    /** 등록/갱신 — 시크릿은 즉시 암호화 저장. 같은 값을 다시 저장하면 바꾼 때와 사람을 그대로 둔다: 언제부터 이 값인지 읽는 곳이 있다(rsi/collecting-since) */
    async upsert(key: string, value: string, isSecret: boolean, updatedBy: string | null): Promise<void> {
        const stored = isSecret ? encryptToken(value) : value;
        await this.query(
            `INSERT INTO system_settings (key, value, is_secret, updated_by)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (key) DO UPDATE SET
                value = EXCLUDED.value,
                is_secret = EXCLUDED.is_secret,
                updated_by = CASE WHEN system_settings.value IS DISTINCT FROM EXCLUDED.value THEN EXCLUDED.updated_by ELSE system_settings.updated_by END,
                updated_at = CASE WHEN system_settings.value IS DISTINCT FROM EXCLUDED.value THEN now() ELSE system_settings.updated_at END`,
            [key, stored, isSecret, updatedBy],
        );
    }

    /** 삭제 — env/기본값 폴백으로 복귀 */
    async deleteKey(key: string): Promise<boolean> {
        const result = await this.query(`DELETE FROM system_settings WHERE key = $1`, [key]);
        return (result.rowCount ?? 0) > 0;
    }
}
