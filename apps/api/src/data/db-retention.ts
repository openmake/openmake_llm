/**
 * ============================================================
 * DB Retention - 데이터 보존 정리 스케줄러
 * ============================================================
 *
 * 만료된 DB 레코드를 주기적으로 정리합니다.
 * 대상 테이블:
 * - token_blacklist                 : expires_at(ms epoch) 기준 만료 토큰 삭제
 * - oauth_states                    : 10분 이상 경과한 OAuth state 삭제
 * - external_provider_usage         : EXTERNAL_USAGE_RETENTION_DAYS(기본 90일) 보존
 * - external_provider_models_cache  : 7일 이상 stale 항목 정리 (TTL 만료 후 누적 방지)
 * - consent_logs                    : CONSENT_PII_RETENTION_DAYS(기본 90일) 초과 ip/ua NULL (GDPR Article 5(1)(c))
 * - audit_logs                      : AUDIT_PII_RETENTION_DAYS(기본 90일) 초과 ip/ua NULL + details.actor 제거
 * - audit_logs (login.succeeded)    : AUDIT_LOGIN_SUCCESS_RETENTION_DAYS(기본 90일) 초과 행 삭제 — 이 action 만(미확인 계정의 OAuth 로그인은 남긴다), 다른 감사 기록은 삭제하지 않음
 * - audit_logs (security.authz_denied): AUDIT_AUTHZ_DENIED_RETENTION_DAYS(기본 30일) 초과 행 삭제 — 403 인가 실패 기록(S10)만
 * - alert_history                   : ALERT_PII_RETENTION_DAYS(기본 90일) 초과 data.actor/ipAddress/userAgent 제거
 * - add-on 소유 테이블              : 각 add-on 데이터 모듈의 retention 작업 (예: MCP 인스턴스 이력 — MCP_INSTANCE_RETENTION_DAYS)
 * - orchestration_dispatch_decisions: ORCH_PREVIEW_RETENTION_DAYS(기본 30일) 초과 query_preview NULL (집계 지표는 METRICS_RETENTION_DAYS 까지 보존)
 * - orchestrator_runs               : ORCHESTRATOR_RUNS_RETENTION_DAYS(기본 90일) 초과 행 삭제 (멀티모달 오케스트레이터 셰도우)
 * - system_settings_history / organization_policy_history : POLICY_HISTORY_RETENTION_DAYS(기본 365일) 초과 행 삭제 (130)
 *
 * @module data/db-retention
 */

import type { Pool } from 'pg';
import { getUnifiedDatabase } from './models/unified-database';
import { OAUTH_LOGIN_SUCCEEDED_SQL } from './user-delegated-access';
import { getAddonDataModules } from '../addon-host/addon-data';
import { INSTALL_PLAN } from '../config/install';
import { createLogger } from '../utils/logger';

const logger = createLogger('DbRetention');

/** 정리 주기: 1시간 (밀리초) */
const RETENTION_INTERVAL_MS = 60 * 60 * 1000;

/**
 * 보존 기간이 지난 성공 로그인 기록을 지운다. 이메일 소유가 아직 확인되지 않은 계정의 OAuth 로그인 기록은 남긴다 — 다음 OAuth 로그인 때
 * 주인이 쓰던 계정인지 가리는 근거다(hasPriorOAuthLogin). 지우면 오래 로그인하지 않은 주인의 예약·트리거가 꺼진다.
 * 그 로그인으로 계정이 확인되면 다음 정리 때 지워진다. IP·기기 정보는 남긴 행에서도 PII 익명화가 지운다.
 * @returns 지운 행 수
 */
export async function purgeLoginAudit(pool: Pick<Pool, 'query'>, days: number): Promise<number> {
    const result = await pool.query(
        `DELETE FROM audit_logs
         WHERE action = 'login.succeeded'
           AND timestamp < NOW() - ($1 || ' days')::interval
           AND NOT (COALESCE(${OAUTH_LOGIN_SUCCEEDED_SQL}, FALSE)
                AND EXISTS (SELECT 1 FROM users u WHERE u.id = audit_logs.user_id AND u.email_verified_at IS NULL))`,
        [days.toString()],
    );
    return result.rowCount ?? 0;
}

/**
 * 만료된 레코드를 정리합니다.
 * 각 테이블별 삭제 쿼리를 실행하고 삭제된 행 수를 로그에 기록합니다.
 */
async function runRetention(): Promise<void> {
    try {
        const db = getUnifiedDatabase();
        const pool = db.getPool();

        // 만료된 토큰 블랙리스트 항목 삭제 (expires_at은 ms epoch)
        const now = Date.now();
        const tokenResult = await pool.query(
            `DELETE FROM token_blacklist WHERE expires_at < $1`,
            [now]
        );
        if ((tokenResult.rowCount ?? 0) > 0) {
            logger.info(`[DbRetention] 만료 블랙리스트 토큰 ${tokenResult.rowCount}건 삭제 완료`);
        }

        // 3. 10분 이상 경과한 OAuth state 삭제
        const oauthResult = await pool.query(
            `DELETE FROM oauth_states WHERE created_at < NOW() - INTERVAL '10 minutes'`
        );
        if ((oauthResult.rowCount ?? 0) > 0) {
            logger.info(`[DbRetention] 만료 OAuth state ${oauthResult.rowCount}건 삭제 완료`);
        }

        // 4. external_provider_usage 90일 보존 (env: EXTERNAL_USAGE_RETENTION_DAYS)
        const retentionDays = parseInt(
            process.env.EXTERNAL_USAGE_RETENTION_DAYS ?? '90',
            10,
        );
        if (Number.isFinite(retentionDays) && retentionDays > 0) {
            const usageResult = await pool.query(
                `DELETE FROM external_provider_usage
                 WHERE occurred_at < NOW() - ($1 || ' days')::interval`,
                [retentionDays.toString()]
            );
            if ((usageResult.rowCount ?? 0) > 0) {
                logger.info(`[DbRetention] 외부 사용량 ${usageResult.rowCount}건 정리 완료 (${retentionDays}일 초과)`);
            }
        }

        // 4-a0. 비용 원장(134) 보존 (env: COST_LEDGER_RETENTION_DAYS, 기본 400일 — 명세서가 압축본)
        const ledgerDays = parseInt(process.env.COST_LEDGER_RETENTION_DAYS ?? '400', 10);
        if (Number.isFinite(ledgerDays) && ledgerDays > 0) {
            const r = await pool.query(`DELETE FROM cost_ledger WHERE occurred_at < NOW() - ($1 || ' days')::interval`, [ledgerDays.toString()]);
            if ((r.rowCount ?? 0) > 0) logger.info(`[DbRetention] cost_ledger ${r.rowCount}건 정리 완료 (${ledgerDays}일 초과)`);
        }

        // 4-a. 설정·조직 정책 변경 이력(130) 보존 (env: POLICY_HISTORY_RETENTION_DAYS, 기본 365일)
        const policyHistoryDays = parseInt(process.env.POLICY_HISTORY_RETENTION_DAYS ?? '365', 10);
        if (Number.isFinite(policyHistoryDays) && policyHistoryDays > 0) {
            for (const table of ['system_settings_history', 'organization_policy_history']) {
                const r = await pool.query(
                    `DELETE FROM ${table} WHERE changed_at < NOW() - ($1 || ' days')::interval`,
                    [policyHistoryDays.toString()]
                );
                if ((r.rowCount ?? 0) > 0) logger.info(`[DbRetention] ${table} ${r.rowCount}건 정리 완료 (${policyHistoryDays}일 초과)`);
            }
        }

        // 4-b. orchestrator_runs(멀티모달 오케스트레이터 셰도우 — 계획 원문·user_id) 보존 (env: ORCHESTRATOR_RUNS_RETENTION_DAYS)
        const orchRetentionDays = parseInt(process.env.ORCHESTRATOR_RUNS_RETENTION_DAYS ?? '90', 10);
        if (Number.isFinite(orchRetentionDays) && orchRetentionDays > 0) {
            const orchResult = await pool.query(
                `DELETE FROM orchestrator_runs
                 WHERE created_at < NOW() - ($1 || ' days')::interval`,
                [orchRetentionDays.toString()]
            );
            if ((orchResult.rowCount ?? 0) > 0) {
                logger.info(`[DbRetention] 오케스트레이터 셰도우 ${orchResult.rowCount}건 정리 완료 (${orchRetentionDays}일 초과)`);
            }
        }

        // 5. external_provider_models_cache stale 정리 — TTL 만료 후 7일 이상 방치 항목 삭제
        // (read 시점 TTL 체크는 따로 수행 — 여기는 row 누적 방지용 GC)
        const cacheResult = await pool.query(
            `DELETE FROM external_provider_models_cache
             WHERE cached_at < NOW() - INTERVAL '7 days'`
        );
        if ((cacheResult.rowCount ?? 0) > 0) {
            logger.info(`[DbRetention] 외부 모델 캐시 stale ${cacheResult.rowCount}건 정리 완료`);
        }

        // 5-b. 만료된 대화 공유 미리보기(198) — 게시는 만료 draft 를 이미 거절한다. 여기서는 행 누적만 막는다.
        try {
            const previewResult = await pool.query(`DELETE FROM conversation_share_previews WHERE expires_at <= NOW()`);
            if ((previewResult.rowCount ?? 0) > 0) {
                logger.info(`[DbRetention] 만료 대화 공유 미리보기 ${previewResult.rowCount}건 정리 완료`);
            }
        } catch (e) {
            logger.warn(`[DbRetention] 대화 공유 미리보기 정리 건너뜀: ${e instanceof Error ? e.message : e}`);
        }

        // 6. GDPR Phase C Fix 9 — consent_logs PII 익명화 (Article 5(1)(c) data minimization)
        // granted/version/granted_at 은 보존 (Article 7(1) consent demonstrability 유지),
        // ip_address/user_agent 만 NULL 처리. row 삭제 안 함 — 동의 이력 사실 자체는 영구 보존,
        // CASCADE 는 사용자 탈퇴 시에만 적용.
        const consentRetentionDays = parseInt(
            process.env.CONSENT_PII_RETENTION_DAYS ?? '90',
            10,
        );
        if (Number.isFinite(consentRetentionDays) && consentRetentionDays > 0) {
            const consentResult = await pool.query(
                `UPDATE consent_logs
                 SET ip_address = NULL, user_agent = NULL
                 WHERE granted_at < NOW() - ($1 || ' days')::interval
                   AND (ip_address IS NOT NULL OR user_agent IS NOT NULL)`,
                [consentRetentionDays.toString()]
            );
            if ((consentResult.rowCount ?? 0) > 0) {
                logger.info(`[DbRetention] consent_logs PII 익명화 ${consentResult.rowCount}건 완료 (${consentRetentionDays}일 초과)`);
            }
        }

        // 6-b. 확인하지 않았거나 보관 기간이 지난 설치 계획(217) — 만료 시각은 만들 때·적용할 때 정해진다
        const planResult = await pool.query('DELETE FROM extension_install_plans WHERE expires_at < NOW()');
        if ((planResult.rowCount ?? 0) > 0) {
            logger.info(`[DbRetention] 설치 계획 ${planResult.rowCount}건 정리 완료`);
        }
        // 6-c. 계획이 받은 동봉 파일(230) — 계획을 만들 때 쓴 시각을 갱신하므로, 계획 수명보다 오래 쓰지 않은 것은 열린 계획이 없다
        const blobResult = await pool.query(
            `DELETE FROM extension_install_blobs WHERE last_used_at < NOW() - make_interval(hours => $1::int)`, [INSTALL_PLAN.TTL_HOURS + 1],
        );
        if ((blobResult.rowCount ?? 0) > 0) {
            logger.info(`[DbRetention] 설치 계획 동봉 파일 ${blobResult.rowCount}건 정리 완료`);
        }

        // 7. audit_logs PII 익명화 (Article 5(1)(c) data minimization)
        // 보존: action / user_id / resource_* / timestamp (Article 30 record of processing)
        // 제거: ip_address / user_agent column + details.actor (PR #87 의 email/role)
        // 행 삭제 안 함 — audit 사실 자체는 영구 보존, PII 만 제거.
        const auditRetentionDays = parseInt(
            process.env.AUDIT_PII_RETENTION_DAYS ?? '90',
            10,
        );
        if (Number.isFinite(auditRetentionDays) && auditRetentionDays > 0) {
            const auditResult = await pool.query(
                `UPDATE audit_logs
                 SET ip_address = NULL,
                     user_agent = NULL,
                     details = COALESCE(details, '{}'::jsonb) - 'actor'
                 WHERE timestamp < NOW() - ($1 || ' days')::interval
                   AND (ip_address IS NOT NULL OR user_agent IS NOT NULL OR (details ? 'actor'))`,
                [auditRetentionDays.toString()]
            );
            if ((auditResult.rowCount ?? 0) > 0) {
                logger.info(`[DbRetention] audit_logs PII 익명화 ${auditResult.rowCount}건 완료 (${auditRetentionDays}일 초과)`);
            }
        }

        // 7-a. 성공 로그인 기록(login.succeeded) 보존 (env: AUDIT_LOGIN_SUCCESS_RETENTION_DAYS, 기본 90일)
        // 로그인마다 한 행이 쌓여 무한 증가하므로 이 action 행만 지운다 — 다른 action 의 감사 기록은
        // 위 정책 그대로(행 보존, PII 만 제거). 기본값은 PII 익명화 기간과 같다: 그 뒤로는 IP 가 지워져
        // "어느 IP 로 들어왔는지"를 더 볼 수 없다.
        const loginAuditRetentionDays = parseInt(
            process.env.AUDIT_LOGIN_SUCCESS_RETENTION_DAYS ?? '90',
            10,
        );
        if (Number.isFinite(loginAuditRetentionDays) && loginAuditRetentionDays > 0) {
            const purged = await purgeLoginAudit(pool, loginAuditRetentionDays);
            if (purged > 0) {
                logger.info(`[DbRetention] 성공 로그인 감사 기록 ${purged}건 정리 완료 (${loginAuditRetentionDays}일 초과)`);
            }
        }

        // 7-b. 인가 실패 기록(security.authz_denied, S10) 보존 (env: AUDIT_AUTHZ_DENIED_RETENTION_DAYS, 기본 30일)
        // 403 마다 한 행이 쌓여 빈도가 높을 수 있다 — 7-a 와 같이 이 action 행만 지운다.
        const authzDeniedRetentionDays = parseInt(
            process.env.AUDIT_AUTHZ_DENIED_RETENTION_DAYS ?? '30',
            10,
        );
        if (Number.isFinite(authzDeniedRetentionDays) && authzDeniedRetentionDays > 0) {
            const authzDeniedResult = await pool.query(
                `DELETE FROM audit_logs
                 WHERE action = 'security.authz_denied'
                   AND timestamp < NOW() - ($1 || ' days')::interval`,
                [authzDeniedRetentionDays.toString()]
            );
            if ((authzDeniedResult.rowCount ?? 0) > 0) {
                logger.info(`[DbRetention] 인가 실패 감사 기록 ${authzDeniedResult.rowCount}건 정리 완료 (${authzDeniedRetentionDays}일 초과)`);
            }
        }

        // 8. alert_history PII 익명화 (Article 5(1)(c) data minimization)
        // 보존: type / severity / title / message / created_at / acknowledged_*
        // 제거: data.actor (email/role) + data.ipAddress + data.userAgent
        // data.userId 는 audit 식별성에 필수라 보존.
        const alertRetentionDays = parseInt(
            process.env.ALERT_PII_RETENTION_DAYS ?? '90',
            10,
        );
        if (Number.isFinite(alertRetentionDays) && alertRetentionDays > 0) {
            const alertResult = await pool.query(
                `UPDATE alert_history
                 SET data = COALESCE(data, '{}'::jsonb) - 'actor' - 'ipAddress' - 'userAgent'
                 WHERE created_at < NOW() - ($1 || ' days')::interval
                   AND (data ? 'actor' OR data ? 'ipAddress' OR data ? 'userAgent')`,
                [alertRetentionDays.toString()]
            );
            if ((alertResult.rowCount ?? 0) > 0) {
                logger.info(`[DbRetention] alert_history PII 익명화 ${alertResult.rowCount}건 완료 (${alertRetentionDays}일 초과)`);
            }
        }

        // 9. add-on 소유 테이블의 보존 정리 — 각 add-on 의 데이터 모듈이 선언한 작업(예: MCP 인스턴스 이력).
        // 꺼진 add-on 도 호스트가 불러온다. 작업 하나의 실패는 그 작업만 건너뛴다.
        for (const { addonId, data } of getAddonDataModules()) {
            for (const task of data?.retention ?? []) {
                try {
                    const n = await task.run();
                    if (n > 0) logger.info(`[DbRetention] add-on '${addonId}' ${task.name} ${n}건 정리`);
                } catch (err) {
                    logger.warn(`[DbRetention] add-on '${addonId}' ${task.name} 정리 실패 — 건너뜀: ${err instanceof Error ? err.message : String(err)}`);
                }
            }
        }

        // 9. 관측 메트릭·셰도우 테이블 보존 (기본 90일)
        // model_pool_metrics(context-fit 안전망 관측)·routing_shadow_decisions(tail 게이트
        // 셰도우)·orchestration_dispatch_decisions(배정 셰도우)는 append-only 로 무한 증가한다.
        // 분석은 최근 구간만 쓰므로 오래된 행은 삭제한다 (테이블별 env 없이 공통 상수 —
        // 세분화가 필요해지면 그때 분리).
        const metricsRetentionDays = parseInt(
            process.env.METRICS_RETENTION_DAYS ?? '90',
            10,
        );
        if (Number.isFinite(metricsRetentionDays) && metricsRetentionDays > 0) {
            for (const table of ['model_pool_metrics', 'routing_shadow_decisions', 'orchestration_dispatch_decisions', 'tool_result_truncations']) {
                try {
                    const r = await pool.query(
                        `DELETE FROM ${table} WHERE created_at < NOW() - ($1 || ' days')::interval`,
                        [metricsRetentionDays.toString()],
                    );
                    if ((r.rowCount ?? 0) > 0) {
                        logger.info(`[DbRetention] ${table} ${r.rowCount}건 정리 완료 (${metricsRetentionDays}일 초과)`);
                    }
                } catch (e) {
                    // 테이블 미생성(마이그레이션 이전 인스턴스) 등은 무시 — 다른 정리를 막지 않는다.
                    logger.warn(`[DbRetention] ${table} 정리 건너뜀: ${e instanceof Error ? e.message : e}`);
                }
            }
        }

        // 10. 오케스트레이션 셰도우 질의 프리뷰 익명화 (087, 기본 30일)
        // query_preview 는 description 문구 튜닝의 반례 진단용 텍스트라 집계 지표보다
        // 짧게 보존한다 — 행 자체(호출률·재현율)는 위 METRICS_RETENTION_DAYS 까지 유지.
        const orchPreviewRetentionDays = parseInt(
            process.env.ORCH_PREVIEW_RETENTION_DAYS ?? '30',
            10,
        );
        if (Number.isFinite(orchPreviewRetentionDays) && orchPreviewRetentionDays > 0) {
            try {
                const previewResult = await pool.query(
                    `UPDATE orchestration_dispatch_decisions
                     SET query_preview = NULL
                     WHERE created_at < NOW() - ($1 || ' days')::interval
                       AND query_preview IS NOT NULL`,
                    [orchPreviewRetentionDays.toString()],
                );
                if ((previewResult.rowCount ?? 0) > 0) {
                    logger.info(`[DbRetention] 오케스트레이션 질의 프리뷰 ${previewResult.rowCount}건 익명화 완료 (${orchPreviewRetentionDays}일 초과)`);
                }
            } catch (e) {
                logger.warn(`[DbRetention] query_preview 익명화 건너뜀: ${e instanceof Error ? e.message : e}`);
            }
        }

    } catch (err) {
        logger.error('[DbRetention] 정리 작업 중 오류 발생:', err);
    }
}

/**
 * DB 데이터 보존 정리 스케줄러를 시작합니다.
 * 서버 시작 시 한 번만 호출되어야 합니다.
 * 즉시 1회 실행 후 RETENTION_INTERVAL_MS 마다 반복 실행됩니다.
 */
export function startDbRetention(): NodeJS.Timeout {
    // 서버 시작 직후 1회 즉시 실행
    void runRetention();

    // 이후 주기적 실행
    const timer = setInterval(() => {
        void runRetention();
    }, RETENTION_INTERVAL_MS);

    // Node.js 프로세스 종료를 막지 않도록 unref 설정
    if (timer.unref) {
        timer.unref();
    }

    logger.info(`[DbRetention] 스케줄러 시작 (주기: ${RETENTION_INTERVAL_MS / 1000 / 60}분)`);
    return timer;
}
