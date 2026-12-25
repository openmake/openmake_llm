/**
 * @module data/repositories/api-key-repository
 * @description `user_api_keys` / `api_usage` 테이블 데이터 접근 계층
 *
 * 외부 개발자용 API Key(UserApiKey) 엔티티와 사용량 통계의 CRUD를 담당합니다.
 * - API Key 생성/조회/삭제/로테이션
 * - 일별 사용량 기록 (UPSERT — 요청 수, 토큰, 에러, 평균 응답 시간)
 * - 키 해시 기반 인증 조회, 사용자별 키 목록
 */
import type { QueryResult } from 'pg';
import { BaseRepository, QueryParam } from './base-repository';
import type { UserApiKey } from '../models/unified-database.types';

/** 표의 행 — 암호문(encrypted_key)은 toApiKey 에서 떼어 낸다 */
type ApiKeyRow = UserApiKey & { encrypted_key?: string | null };

/**
 * 행 → 엔티티. 암호문은 "있는가"만 남긴다 — 인증 문맥(req.apiKeyRecord)·목록으로 흘러가지 않게 한다.
 * 스코프가 비었거나 배열이 아닌 행은 빈 목록(권한 없음)이다 — 없는 값을 전체 권한으로 채우지 않는다.
 */
function toApiKey({ encrypted_key, ...row }: ApiKeyRow): UserApiKey {
    return {
        ...row,
        scopes: Array.isArray(row.scopes) ? row.scopes : [],
        allowed_models: row.allowed_models || ['*'],
        is_active: !!row.is_active,
        has_encrypted_key: !!encrypted_key,
    };
}

export class ApiKeyRepository extends BaseRepository {
    async recordApiUsage(date: string, apiKeyId: string, requests: number, tokens: number, errors: number, avgResponseTime: number, models: Record<string, unknown>): Promise<QueryResult> {
        return this.query(
            `INSERT INTO api_usage (date, api_key_id, requests, tokens, errors, avg_response_time, models)
            VALUES ($1::date, $2, $3, $4, $5, $6, $7)
            ON CONFLICT(date, api_key_id) DO UPDATE SET
                requests = api_usage.requests + EXCLUDED.requests,
                tokens = api_usage.tokens + EXCLUDED.tokens,
                errors = api_usage.errors + EXCLUDED.errors,
                avg_response_time = (api_usage.avg_response_time + EXCLUDED.avg_response_time) / 2,
                models = EXCLUDED.models,
                updated_at = NOW()`,
            [date, apiKeyId, requests, tokens, errors, avgResponseTime, JSON.stringify(models)]
        );
    }

    async getDailyUsage(days: number = 7) {
        const result = await this.query(
            `SELECT date, SUM(requests) as requests, SUM(tokens) as tokens, SUM(errors) as errors, AVG(avg_response_time) as avg_response_time
            FROM api_usage
            WHERE date >= (CURRENT_DATE - $1::integer)
            GROUP BY date
            ORDER BY date DESC`,
            [days]
        );
        return result.rows;
    }

    async createApiKey(params: {
        id: string;
        userId: string;
        keyHash: string;
        encryptedKey: string | null;
        keyPrefix: string;
        last4: string;
        name: string;
        description?: string;
        scopes: string[];
        allowedModels?: string[];
        expiresAt?: string;
    }): Promise<UserApiKey> {
        const result = await this.query<ApiKeyRow>(
            `INSERT INTO user_api_keys
            (id, user_id, key_hash, key_prefix, last_4, name, description, scopes, allowed_models, expires_at, encrypted_key)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
            RETURNING *`,
            [
                params.id,
                params.userId,
                params.keyHash,
                params.keyPrefix,
                params.last4,
                params.name,
                params.description || null,
                JSON.stringify(params.scopes),
                JSON.stringify(params.allowedModels || ['*']),
                params.expiresAt || null,
                params.encryptedKey
            ]
        );
        const row = result.rows[0];
        return toApiKey(row);
    }

    async getApiKeyByHash(keyHash: string): Promise<UserApiKey | undefined> {
        const result = await this.query<ApiKeyRow>(
            'SELECT * FROM user_api_keys WHERE key_hash = $1 AND is_active = TRUE',
            [keyHash]
        );
        const row = result.rows[0];
        if (!row) return undefined;

        return toApiKey(row);
    }

    /** 지금 쓸 수 있는 키의 해시 — 최근에 쓴 것부터 limit 개. 레이트 리미터가 처음 보는 키를 가리는 데만 쓴다(middlewares/known-api-key). */
    async listLiveApiKeyHashes(limit: number): Promise<string[]> {
        const result = await this.query<{ key_hash: string }>(
            `SELECT key_hash FROM user_api_keys
             WHERE is_active = TRUE AND (expires_at IS NULL OR expires_at > NOW())
             ORDER BY COALESCE(last_used_at, created_at) DESC NULLS LAST LIMIT $1`,
            [limit]
        );
        return result.rows.map((row) => row.key_hash);
    }

    async getApiKeyById(keyId: string): Promise<UserApiKey | undefined> {
        const result = await this.query<ApiKeyRow>('SELECT * FROM user_api_keys WHERE id = $1', [keyId]);
        const row = result.rows[0];
        if (!row) return undefined;

        return toApiKey(row);
    }

    async listUserApiKeys(userId: string, options?: {
        includeInactive?: boolean;
        limit?: number;
        offset?: number;
    }): Promise<UserApiKey[]> {
        let query = 'SELECT * FROM user_api_keys WHERE user_id = $1';
        const params: QueryParam[] = [userId];
        let paramIdx = 2;

        if (!options?.includeInactive) {
            query += ' AND is_active = TRUE';
        }

        query += ' ORDER BY created_at DESC';

        if (options?.limit) {
            query += ` LIMIT $${paramIdx++}`;
            params.push(options.limit);
        }
        if (options?.offset) {
            query += ` OFFSET $${paramIdx++}`;
            params.push(options.offset);
        }

        const result = await this.query<ApiKeyRow>(query, params);
        return result.rows.map(toApiKey);
    }

    async updateApiKey(keyId: string, updates: {
        name?: string;
        description?: string;
        scopes?: string[];
        allowedModels?: string[];
        isActive?: boolean;
        expiresAt?: string | null;
    }): Promise<UserApiKey | undefined> {
        const sets: string[] = ['updated_at = NOW()'];
        const params: QueryParam[] = [];
        let paramIdx = 1;

        if (updates.name !== undefined) {
            sets.push(`name = $${paramIdx++}`);
            params.push(updates.name);
        }
        if (updates.description !== undefined) {
            sets.push(`description = $${paramIdx++}`);
            params.push(updates.description);
        }
        if (updates.scopes !== undefined) {
            sets.push(`scopes = $${paramIdx++}`);
            params.push(JSON.stringify(updates.scopes));
        }
        if (updates.allowedModels !== undefined) {
            sets.push(`allowed_models = $${paramIdx++}`);
            params.push(JSON.stringify(updates.allowedModels));
        }
        if (updates.isActive !== undefined) {
            sets.push(`is_active = $${paramIdx++}`);
            params.push(updates.isActive);
            // 비활성화하면 원문도 지운다 — 다시 켜도 값은 돌아오지 않는다(재발급하면 채워진다).
            if (!updates.isActive) sets.push('encrypted_key = NULL');
        }
        if (updates.expiresAt !== undefined) {
            sets.push(`expires_at = $${paramIdx++}`);
            params.push(updates.expiresAt);
        }

        params.push(keyId);
        const result = await this.query<ApiKeyRow>(
            `UPDATE user_api_keys SET ${sets.join(', ')} WHERE id = $${paramIdx} RETURNING *`,
            params
        );

        const row = result.rows[0];
        if (!row) return undefined;

        return toApiKey(row);
    }

    async deleteApiKey(keyId: string): Promise<boolean> {
        const result = await this.query('DELETE FROM user_api_keys WHERE id = $1', [keyId]);
        return (result.rowCount || 0) > 0;
    }

    async rotateApiKey(keyId: string, newKeyHash: string, newLast4: string, encryptedKey: string | null): Promise<UserApiKey | undefined> {
        const result = await this.query<ApiKeyRow>(
            `UPDATE user_api_keys 
            SET key_hash = $1, last_4 = $2, encrypted_key = $3, updated_at = NOW()
            WHERE id = $4 AND is_active = TRUE
            RETURNING *`,
            [newKeyHash, newLast4, encryptedKey, keyId]
        );

        const row = result.rows[0];
        if (!row) return undefined;

        return toApiKey(row);
    }

    /** 확인 API 전용 — 소유·활성·만료·원문 있음을 한 문장에서 다시 확인하고 암호문을 읽는다. */
    async getRevealableApiKeySecret(keyId: string, userId: string): Promise<{ encrypted_key: string; key_hash: string } | undefined> {
        const result = await this.query<{ encrypted_key: string; key_hash: string }>(
            `SELECT encrypted_key, key_hash FROM user_api_keys
              WHERE id = $1 AND user_id = $2 AND is_active = TRUE AND encrypted_key IS NOT NULL
                AND (expires_at IS NULL OR expires_at > NOW())`,
            [keyId, userId],
        );
        return result.rows[0];
    }

    async recordApiKeyUsage(keyId: string, tokens: number): Promise<void> {
        await this.query(
            `WITH recorded AS (
                 UPDATE user_api_keys
                    SET total_requests = COALESCE(total_requests, 0) + 1,
                        total_tokens = COALESCE(total_tokens, 0) + $2, last_used_at = NOW()
                  WHERE id = $1 RETURNING id, last_used_at
             )
             INSERT INTO api_usage (date, api_key_id, requests, tokens)
             SELECT (last_used_at AT TIME ZONE 'UTC')::date, id, 1, $2 FROM recorded
             ON CONFLICT (date, api_key_id) DO UPDATE SET
                 requests = COALESCE(api_usage.requests, 0) + EXCLUDED.requests,
                 tokens = COALESCE(api_usage.tokens, 0) + EXCLUDED.tokens,
                 updated_at = NOW()`,
            [keyId, tokens],
        );
    }

    async getApiKeyDailyUsage(keyId: string, days: number): Promise<Array<{ date: string; requests: number; tokens: number }>> {
        const result = await this.query<{ date: string; requests: number; tokens: number }>(
            `SELECT to_char(date, 'YYYY-MM-DD') AS date, COALESCE(requests, 0) AS requests, COALESCE(tokens, 0) AS tokens
               FROM api_usage
              WHERE api_key_id = $1
                AND date > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - $2::integer
                AND date <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date
              ORDER BY date`,
            [keyId, days],
        );
        return result.rows;
    }

    async getApiKeyUsageStats(keyId: string): Promise<{
        totalRequests: number;
        totalTokens: number;
        lastUsedAt: string | null;
    } | undefined> {
        const result = await this.query(
            'SELECT total_requests, total_tokens, last_used_at FROM user_api_keys WHERE id = $1',
            [keyId]
        );
        const row = result.rows[0] as { total_requests: number; total_tokens: number; last_used_at: string | null } | undefined;
        if (!row) return undefined;

        return {
            totalRequests: row.total_requests,
            totalTokens: row.total_tokens,
            lastUsedAt: row.last_used_at
        };
    }

    async countUserApiKeys(userId: string): Promise<number> {
        const result = await this.query('SELECT COUNT(*) as count FROM user_api_keys WHERE user_id = $1 AND is_active = TRUE', [userId]);
        const row = result.rows[0] as { count: string };
        return parseInt(row.count, 10);
    }
}
