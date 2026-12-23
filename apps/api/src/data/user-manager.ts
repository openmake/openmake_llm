/**
 * ============================================================
 * User Manager - 사용자 관리 및 인증
 * ============================================================
 *
 * 사용자 계정의 전체 생명주기를 관리합니다.
 * bcrypt 비밀번호 해싱과 PostgreSQL 기반 영속성을 제공합니다.
 *
 * @module data/user-manager
 * @description
 * - 사용자 CRUD (생성, 조회, 수정, 삭제)
 * - bcrypt 기반 비밀번호 해싱 (12 라운드) 및 검증
 * - 관리자 계정 자동 생성/마이그레이션 (ADMIN_PASSWORD 환경변수)
 * - 역할 기반 접근 제어 (admin/user/guest)
 * - 사용자 삭제 시 의존 레코드 순서대로 정리 (FK cascade)
 * - 싱글톤 접근: getUserManager()
 */

import { getAddonDataModules } from '../addon-host/addon-data';
import * as bcrypt from 'bcryptjs';
import { getPool } from './models/unified-database';
import { getConfig } from '../config/env';
import { createLogger } from '../utils/logger';
import { getLocalBridgeRegistry } from '../services/local-bridge/registry';
import { getAgentLearningSystem } from '../agents/learning';
import { collectDeletedUserFiles, removeDeletedUserFiles } from './user-manager-file-cleanup';
import { isLockoutActive, recordFailedLogin, recordSuccessfulLogin, selectLoginRow } from './user-login-lockout';
import { updateUsersInvalidatingTokens } from './user-manager-token-invalidation';
import { emitRevokedIfUpdated, emitUserAuthRevoked, prepareUpdateUserRevocations } from './user-manager-auth-revocation';
import { withTransaction } from './retry-wrapper';
import { assertNotLastActiveAdmin } from './last-admin-guard';
import { AppError } from '../utils/error-handler';
import { buildUpdateUserStatement } from './user-manager-update';
import { createUserInsertFailure } from './user-manager-username-conflict';
import { removeUserMessageImages } from './message-images';
import { markEmailVerified, resetUnverifiedAccount } from './user-email-verification';

const logger = createLogger('UserManager');

// 비밀번호 해싱 라운드 (높을수록 안전하지만 느림)
const BCRYPT_ROUNDS = 12;

// 존재하지 않는 계정에도 compare 1회를 수행해 타이밍을 맞추는 더미 해시(비밀값 아님).
// 버린 임의 비밀번호를 BCRYPT_ROUNDS(12) 로 해시한 값 — rounds 가 실제 해시와 같아야 소요 시간이 같다.
const DUMMY_HASH = '$2b$12$NqjBuTc.NHR3sYpYBVIYpe2daJMNE6azO/i6ccpy2HJLD/.JfhD7G';

export type UserRole = 'admin' | 'user' | 'guest';

/** UserRole 값 상수 — 인라인 문자열 사용 방지 (CLAUDE.md No-Hardcoding) */
export const USER_ROLES = {
    ADMIN: 'admin',
    USER: 'user',
    GUEST: 'guest',
} as const satisfies Record<string, UserRole>;

/** UserRole 값 목록 — validation/iteration SoT (인라인 문자열 배열 금지, CLAUDE.md No-Hardcoding) */
const USER_ROLE_VALUES = Object.values(USER_ROLES) as readonly UserRole[];

/** 문자열이 유효한 UserRole 인지 검사하는 타입 가드 */
export function isUserRole(value: string | null | undefined): value is UserRole {
    return value != null && (USER_ROLE_VALUES as readonly string[]).includes(value);
}

/** admin 역할 판정 SoT — 인라인 `role === 'admin'` 비교 금지 (CLAUDE.md No-Hardcoding) */
export function isAdminRole(role: string | null | undefined): role is typeof USER_ROLES.ADMIN {
    return role === USER_ROLES.ADMIN;
}

/**
 * 외부 노출용 사용자 정보 (password_hash 제외)
 * @interface PublicUser
 */
export interface PublicUser {
    /** 사용자 고유 식별자 */
    id: string;
    /** 사용자명 (표시명) */
    username?: string;
    /** 이메일 주소 (로그인 ID) */
    email: string;
    /** 사용자 역할 */
    role: UserRole;
    /** 계정 생성 일시 */
    created_at: string;
    /** 마지막 로그인 일시 */
    last_login?: string;
    /** 계정 활성화 상태 */
    is_active: boolean;
    /** 이 시각(ISO) 이전에 발급된 토큰 거부 — NULL 이면 검사 안 함(마이그레이션 194, 보안 점검 A2) */
    tokens_valid_after?: string | null;
}

/**
 * 사용자 생성 요청 인터페이스
 * @interface CreateUserInput
 */
interface CreateUserInput {
    /** 사용자명 (표시명, 없으면 email 사용) */
    username?: string;
    /** 이메일 주소 (username과 동일하게 저장) */
    email: string;
    /** 평문 비밀번호 (bcrypt로 해싱 후 저장) */
    password: string;
    /** 사용자 역할 (기본값: 'user') */
    role?: UserRole;
    /** 이메일 소유를 믿을 수 있는 생성 경로(OAuth·첫 실행 셋업·관리자)만 true — 셀프 가입은 비운다(보안 점검 A1-1) */
    emailVerified?: boolean;
}

interface UserRow {
    id: string;
    username: string;
    password_hash: string;
    email: string | null;
    role: string;
    is_active: boolean;
    created_at: string;
    updated_at: string;
    last_login: string | null;
    /** W3 S7 — 잠금이 켜졌을 때만 SELECT 가 싣는 DB 판정(locked_until > NOW()). 그 밖에는 undefined. */
    locked_now?: boolean;
    /** 마이그레이션 194 — pg 는 TIMESTAMPTZ 를 Date 로 준다. 194 미적용이면 undefined. */
    tokens_valid_after?: Date | string | null;
    /** 마이그레이션 237 — 이메일 소유 확인 시각. NULL·열 없음은 미확인. */
    email_verified_at?: Date | string | null;
}

/**
 * PostgreSQL 기반 사용자 관리 구현체
 *
 * @class UserManagerImpl
 * @description
 * - 초기화 시 관리자 계정 보장
 * - bcrypt 12라운드 해싱으로 비밀번호 보호
 * - pg_advisory_xact_lock을 사용한 동시 사용자 생성 race condition 방지
 * - 사용자 삭제 시 FK 순서에 따른 의존 레코드 정리
 */
class UserManagerImpl {
    /**
     * UserManagerImpl 인스턴스를 생성합니다.
     * 비동기로 스키마 확인 및 관리자 계정 보장을 수행합니다.
     */
    constructor() {
        // 실패는 삼키지 않는다 — ensureReady() 가 그대로 reject 한다(부팅 Fail-Fast).
        // 아래 catch 는 로그 + await 전 unhandledRejection 방지용.
        this.initReady = this.init();
        this.initReady.catch(err => { logger.error('[UserManager] Init failed:', err); });
    }

    /** 스키마 초기화 완료 Promise (race condition 방지) */
    private initReady: Promise<void>;

    /** 초기화 완료 대기 */
    async ensureReady(): Promise<void> {
        await this.initReady;
    }

    private async init(): Promise<void> {
        await this.ensureAdminUser();
        await this.ensureSystemUser();
    }

    private async ensureAdminUser(): Promise<void> {
        const pool = getPool();
        const adminEmail = getConfig().defaultAdminEmail || 'admin';

        // 기존 'admin' 계정이 있고 DEFAULT_ADMIN_EMAIL이 다르면 마이그레이션
        if (adminEmail !== 'admin') {
            const legacyAdmin = await pool.query(
                'SELECT id FROM users WHERE username = $1 AND role = $2',
                ['admin', 'admin']
            );
            const existingEmail = await pool.query(
                'SELECT id, role FROM users WHERE username = $1',
                [adminEmail]
            );

            if (legacyAdmin.rows.length > 0 && existingEmail.rows.length > 0) {
                // 이메일 사용자가 이미 존재하면: admin 권한 부여 + 비밀번호 갱신, 레거시 admin 삭제
                const cfgAdminPassword = getConfig().adminPassword;
                if (cfgAdminPassword) {
                    const passwordHash = await bcrypt.hash(cfgAdminPassword, BCRYPT_ROUNDS);
                    await updateUsersInvalidatingTokens(
                        'role = $1, password_hash = $2, updated_at = $3', 'username = $4',
                        ['admin', passwordHash, new Date().toISOString(), adminEmail]
                    );
                    await pool.query('DELETE FROM users WHERE username = $1 AND role = $2', ['admin', 'admin']);
                    logger.info(`[UserManager] ✅ 관리자 권한 이전 완료: admin 삭제, ${adminEmail} → admin 역할`);
                }
                return;
            } else if (legacyAdmin.rows.length > 0) {
                // 이메일 사용자가 없으면: 레거시 admin의 username을 이메일로 변경
                const cfgAdminPassword = getConfig().adminPassword;
                if (cfgAdminPassword) {
                    const passwordHash = await bcrypt.hash(cfgAdminPassword, BCRYPT_ROUNDS);
                    await updateUsersInvalidatingTokens(
                        'username = $1, email = $2, password_hash = $3, updated_at = $4', 'username = $5 AND role = $6',
                        [adminEmail, adminEmail, passwordHash, new Date().toISOString(), 'admin', 'admin']
                    );
                    logger.info(`[UserManager] ✅ 관리자 계정 마이그레이션 완료: admin → ${adminEmail}`);
                }
                return;
            } else if (existingEmail.rows.length > 0) {
                // 이메일 사용자만 있으면: admin 역할 부여
                if (!isAdminRole(existingEmail.rows[0].role)) {
                    const cfgAdminPassword = getConfig().adminPassword;
                    if (cfgAdminPassword) {
                        const passwordHash = await bcrypt.hash(cfgAdminPassword, BCRYPT_ROUNDS);
                        await updateUsersInvalidatingTokens(
                            'role = $1, password_hash = $2, updated_at = $3', 'username = $4',
                            ['admin', passwordHash, new Date().toISOString(), adminEmail]
                        );
                        logger.info(`[UserManager] ✅ ${adminEmail} 관리자 역할 부여 완료`);
                    }
                }
                return;
            }
        }

        // DEFAULT_ADMIN_EMAIL 계정이 이미 있으면 스킵
        const result = await pool.query(
            'SELECT id FROM users WHERE username = $1',
            [adminEmail]
        );
        if (result.rows.length > 0) return;

        // ADMIN_PASSWORD 미설정이면 자동 생성하지 않는다 — 관리자 계정은 첫 실행
        // 셋업 마법사(/setup, admin 0명일 때만 활성)가 담당한다. 구 동작이던
        // production throw(부팅 중단)와 dev 랜덤 비밀번호 admin(비밀번호를 알 수 없어
        // 사용 불가 + 존재만으로 마법사를 막음)은 마법사 도입으로 제거 (2026-08-12).
        const cfgAdminPassword = getConfig().adminPassword;
        if (!cfgAdminPassword) {
            logger.info('[UserManager] ADMIN_PASSWORD 미설정 — 관리자 계정은 첫 실행 셋업 마법사(/setup)에서 생성됩니다.');
            return;
        }
        await this.createUser({
            email: adminEmail,
            password: cfgAdminPassword,
            role: 'admin',
            emailVerified: true
        });
    }

    /**
     * 시스템 내부 작업용 사용자 보장 (에이전트 학습, 자기개선 메모리 등)
     */
    private async ensureSystemUser(): Promise<void> {
        const pool = getPool();
        try {
            const result = await pool.query('SELECT id FROM users WHERE id = $1', ['system']);
            if (result.rows.length > 0) return;
            await pool.query(
                `INSERT INTO users (id, username, email, password_hash, role, is_active)
                 VALUES ($1, $2, $3, $4, $5, $6)
                 ON CONFLICT (id) DO NOTHING`,
                ['system', 'system', 'system@internal', '', 'user', true]
            );
            logger.info('[UserManager] 시스템 내부 사용자 생성 완료');
        } catch (e) {
            logger.warn('[UserManager] 시스템 사용자 생성 실패 (무시):', e);
        }
    }

    private rowToPublicUser(row: UserRow): PublicUser {
        return {
            id: row.id,
            username: row.username,
            email: row.email || row.username,
            role: row.role as UserRole,
            is_active: !!row.is_active,
            created_at: row.created_at,
            last_login: row.last_login || undefined,
            tokens_valid_after: row.tokens_valid_after ? new Date(row.tokens_valid_after).toISOString() : null
        };
    }

    /** admin 역할 사용자 존재 여부 — 첫 실행 셋업 마법사(/setup) 발동 판정용 */
    async hasAdminUser(): Promise<boolean> {
        const result = await getPool().query(`SELECT 1 FROM users WHERE role = 'admin' LIMIT 1`);
        return result.rows.length > 0;
    }

    /** admin 역할 사용자 id 목록 — 운영 알림(주간 게이트 리포트 push 등) 수신자 조회용 */
    async getAdminUserIds(): Promise<string[]> {
        const result = await getPool().query<{ id: string }>(
            `SELECT id FROM users WHERE role = $1 AND is_active = TRUE`,
            [USER_ROLES.ADMIN]
        );
        return result.rows.map((r) => r.id);
    }

    async createUser(input: CreateUserInput): Promise<PublicUser | null> {
        const pool = getPool();
        // 중복 체크 (email 기반, fast path)
        const existing = await pool.query('SELECT id FROM users WHERE email = $1 OR username = $1', [input.email]);
        if (existing.rows.length > 0) return null;
        const role = input.role || 'user';
        // bcrypt 해시는 lock 바깥에서 수행 (시간소요 작업)
        const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);
        const now = new Date().toISOString();
        // 중복 확인
        const dupCheck = await pool.query('SELECT id FROM users WHERE email = $1 OR username = $1', [input.email]);
        if (dupCheck.rows.length > 0) {
            return null;
        }

        // PostgreSQL 시퀀스로 원자적 ID 생성 (advisory lock 불필요)
        const idResult = await pool.query("SELECT nextval('users_id_seq')::text AS id");
        const id = (idResult.rows[0] as { id: string }).id;

        const displayName = input.username || input.email;
        try {
            await pool.query(
                `INSERT INTO users (id, username, password_hash, email, role, is_active, created_at, updated_at)
                 VALUES ($1, $2, $3, $4, $5, TRUE, $6, $7)`,
                [id, displayName, passwordHash, input.email, role, now, now]
            );
            if (input.emailVerified) await markEmailVerified(id);

            const result = await pool.query('SELECT * FROM users WHERE id = $1', [id]);
            const row = result.rows[0] as UserRow | undefined;
            return row ? this.rowToPublicUser(row) : null;
        } catch (err) {
            // 이미 있는 이름은 409, 이름 자리에 이메일이 들어간 위반은 이메일 중복(null)
            return createUserInsertFailure(err, displayName === input.email);
        }
    }

    async authenticate(email: string, password: string): Promise<PublicUser | null> {
        return (await this.authenticateDetailed(email, password)).user;
    }

    /**
     * 로그인 검증 + 계정 잠금(W3 S7). 카운터는 계정 단위 — 연속 AUTH_LOCKOUT.THRESHOLD 회 틀리면
     * AUTH_LOCKOUT.LOCK_MS 동안 비밀번호를 비교하지 않고 `locked: true`. 성공하면 카운터·잠금을 초기화한다.
     */
    async authenticateDetailed(email: string, password: string): Promise<{ user: PublicUser | null; locked: boolean }> {
        const row = await selectLoginRow<UserRow>(email);
        if (!row) {
            // 보안(A9): 미존재 계정도 bcrypt 비교 1회 — 응답 시간으로 계정 존재 여부를 알 수 없게 한다.
            await bcrypt.compare(password, DUMMY_HASH);
            return { user: null, locked: false };
        }

        // selectLoginRow 가 42703 을 보면 잠금이 꺼지므로 조회 뒤에 읽는다.
        const lockoutActive = isLockoutActive();
        if (lockoutActive && row.locked_now === true) {
            return { user: null, locked: true };
        }

        // 🔒 bcrypt로 비밀번호 비교 (해시 비교)
        if (!(await bcrypt.compare(password, row.password_hash))) {
            if (lockoutActive) await recordFailedLogin(row.id);
            return { user: null, locked: false };
        }

        // last_login 업데이트 (+ 잠금 카운터 초기화)
        const now = new Date().toISOString();
        await recordSuccessfulLogin(row.id, now, lockoutActive);

        row.last_login = now;
        return { user: this.rowToPublicUser(row), locked: false };
    }

    /** OAuth 등 authenticate 를 거치지 않는 로그인 경로에서 last_login 갱신용. */
    async updateLastLogin(userId: string): Promise<void> {
        const pool = getPool();
        await pool.query('UPDATE users SET last_login = $1 WHERE id = $2', [new Date().toISOString(), userId]);
    }

    async getUserById(id: string): Promise<PublicUser | null> {
        const pool = getPool();
        const result = await pool.query('SELECT * FROM users WHERE id = $1', [id]);
        const row = result.rows[0] as UserRow | undefined;
        return row ? this.rowToPublicUser(row) : null;
    }

    async getUserByEmail(email: string): Promise<{ id: string; email: string; password: string; role: UserRole; emailVerified: boolean } | null> {
        const pool = getPool();
        // username 이 email 로 남아있는 legacy 계정(email 컬럼 미기입)도 찾아야 하므로 username 폴백 조회
        // (createUser 의 중복 체크와 기준이 달라 OAuth 로그인이 막히던 결함, 2026-08-13).
        // ⚠️ email 은 UNIQUE 가 아니므로: ① email 정확 일치 우선 ② username 일치는 email 이 빈 행만
        // 인정 — 다른 이메일이 등록된 계정(username 만 이 email 인 타인 계정)에 OAuth 로그인이
        // 비밀번호 검증 없이 바인딩되는 계정 탈취를 차단한다. ③ ORDER BY + LIMIT 1 로 결정적 선택.
        const result = await pool.query(
            `SELECT * FROM users
             WHERE email = $1 OR (username = $1 AND (email IS NULL OR email = ''))
             ORDER BY (email = $1) DESC NULLS LAST, created_at ASC
             LIMIT 1`,
            [email]
        );
        const row = result.rows[0] as UserRow | undefined;
        if (!row) return null;
        return {
            id: row.id,
            email: row.email ?? row.username,
            password: row.password_hash,
            role: row.role as UserRole,
            emailVerified: row.email_verified_at != null
        };
    }

    async getAllUsers(options?: { page?: number; limit?: number; role?: UserRole; search?: string }): Promise<{ users: PublicUser[]; total: number; page: number; limit: number }> {
        const pool = getPool();
        const conditions: string[] = [];
        const params: (string | number)[] = [];
        let paramIdx = 1;

        if (options?.role) {
            conditions.push(`role = $${paramIdx++}`);
            params.push(options.role);
        }
        if (options?.search) {
            conditions.push(`(LOWER(username) LIKE $${paramIdx} OR LOWER(COALESCE(email, '')) LIKE $${paramIdx})`);
            paramIdx++;
            params.push(`%${options.search.toLowerCase()}%`);
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

        // 총 개수
        const countResult = await pool.query(`SELECT COUNT(*) as total FROM users ${whereClause}`, params);
        const total = parseInt(countResult.rows[0].total, 10);

        const page = options?.page || 1;
        const limit = options?.limit || 20;
        const offset = (page - 1) * limit;

        const queryParams = [...params, limit, offset];
        // 최근 가입순 — 같은 시각은 id 로 고정해 페이지 사이 순서가 흔들리지 않게 한다.
        const rows = await pool.query(
            `SELECT * FROM users ${whereClause} ORDER BY created_at DESC NULLS LAST, id DESC LIMIT $${paramIdx++} OFFSET $${paramIdx++}`,
            queryParams
        );

        return {
            users: (rows.rows as UserRow[]).map(r => this.rowToPublicUser(r)),
            total,
            page,
            limit
        };
    }

    async changePassword(userId: string, newPassword: string): Promise<boolean> {
        const pool = getPool();
        // 🔒 새 비밀번호도 해싱하여 저장
        const passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
        // 보안 점검 A2 — 이전에 발급된 토큰 무효화(tokens_valid_after)를 같은 UPDATE 로 — 비밀번호만 바뀌는 상태가 없다.
        const result = await pool.query(
            'UPDATE users SET password_hash = $1, updated_at = $2, tokens_valid_after = $3 WHERE id = $4',
            [passwordHash, new Date().toISOString(), new Date(), userId]
        );
        // 열린 채팅 소켓도 닫는다(ws-user-eviction) — 남은 토큰은 위 tokens_valid_after 가 끊는다.
        return emitRevokedIfUpdated(result.rowCount, userId, 'password_changed');
    }

    /** 미확인 계정에 OAuth 로그인이 붙을 때 기존 비밀번호·토큰·API 키를 폐기한다(보안 점검 A1-1). 이미 확인됐으면 null. */
    async resetUnverifiedAccount(userId: string): Promise<{ revokedApiKeys: number } | null> {
        return resetUnverifiedAccount(userId, BCRYPT_ROUNDS);
    }

    async changeRole(userId: string, newRole: UserRole): Promise<PublicUser | null> {
        const pool = getPool();
        // 마지막 활성 관리자 보호(2026-11-07 점검) — 가드와 UPDATE 를 한 트랜잭션으로, 발행은 COMMIT 뒤.
        // 같은 역할 재저장은 행을 바꾸지 않는다 — role_changed 는 실제 변경 때만(열린 채팅 소켓을 괜히 닫지 않게).
        // 반환은 그대로: 사용자가 있으면 그 사용자(같은 값 저장도 성공), 없으면 null.
        const rowCount = await withTransaction(pool, async (client) => {
            await assertNotLastActiveAdmin(client, userId, { role: newRole });
            const result = await client.query(
                'UPDATE users SET role = $1, updated_at = $2 WHERE id = $3 AND role IS DISTINCT FROM $1',
                [newRole, new Date().toISOString(), userId]
            );
            return result.rowCount;
        });
        emitRevokedIfUpdated(rowCount, userId, 'role_changed');

        const userResult = await pool.query('SELECT * FROM users WHERE id = $1', [userId]);
        const row = userResult.rows[0] as UserRow | undefined;
        return row ? this.rowToPublicUser(row) : null;
    }

    async updateUser(userId: string, updates: { email?: string; role?: UserRole; is_active?: boolean; password?: string }): Promise<PublicUser | null> {
        const pool = getPool();
        const passwordHash = updates.password !== undefined ? await bcrypt.hash(updates.password, BCRYPT_ROUNDS) : undefined;
        const { sql, params } = buildUpdateUserStatement(userId, updates, passwordHash);

        const emitRevocations = await prepareUpdateUserRevocations(userId, updates);
        // 마지막 활성 관리자 보호(2026-11-07 점검) — 가드와 UPDATE 를 한 트랜잭션으로, 부수효과는 COMMIT 뒤.
        const rowCount = await withTransaction(pool, async (client) => {
            await assertNotLastActiveAdmin(client, userId, { role: updates.role, is_active: updates.is_active });
            return (await client.query(sql, params)).rowCount;
        });
        if ((rowCount || 0) === 0) return null;
        // 브리지 연결은 연결할 때만 계정을 검증한다 — 비활성화하면 이미 붙어 있는 연결을 여기서 닫는다.
        if (updates.is_active === false) getLocalBridgeRegistry().disconnectByUser(userId, 'account_disabled');
        emitRevocations();

        const userResult = await pool.query('SELECT * FROM users WHERE id = $1', [userId]);
        const row = userResult.rows[0] as UserRow | undefined;
        return row ? this.rowToPublicUser(row) : null;
    }

    async deleteUser(userId: string): Promise<boolean> {
        const pool = getPool();
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await assertNotLastActiveAdmin(client, userId, { is_active: false });

            // ── 1. add-on 데이터 의무 — add-on 이 소유한 테이블의 정리(예: 스킬의 GDPR 비공개 전환)는 그 add-on 이 하고,
            // 꺼진 add-on 도 호스트가 불러온다. 모듈을 불러오지 못했거나 정리가 실패하면 삭제 전체를 되돌린다(fail-closed —
            // 정리 없이 사용자 행만 지우면 FK SET NULL 로 남의 데이터가 system 소유로 바뀔 수 있다).
            for (const { addonId, data, error } of getAddonDataModules()) {
                if (error) throw new Error(`add-on '${addonId}' 데이터 모듈을 불러오지 못해 사용자 삭제를 중단합니다: ${error}`);
                await data?.onUserDelete?.(client, userId);
            }

            // ── 2. 사용자 데이터 정리 ──
            await client.query('DELETE FROM user_memories WHERE user_id = $1', [userId]);
            // 모델 배정(역할·기능 통합) — scope 가 '__global__' 도 담아 FK 를 못 걸므로 여기서 정리
            // (2026-09-24 170 이 user_model_roles·capability_models 를 model_assignments 로 합쳤다 — 사용자 배정은 scope=userId)
            await client.query('DELETE FROM model_assignments WHERE scope = $1', [userId]);
            // 오케스트레이터 셰도우(계획 원문·user_id) — 계정 삭제 시 함께 제거
            await client.query('DELETE FROM orchestrator_runs WHERE user_id = $1', [userId]);
            await client.query('DELETE FROM orchestrator_jobs WHERE user_id = $1', [userId]);
            // 생성 산출물(삭제 표시 → 링크 404)·예약 리포트 게시 slug — 사용자 행·스케줄 행(CASCADE)이 지워지기 전에 모으고,
            // 디스크 파일은 COMMIT 뒤에 지운다(data/user-manager-file-cleanup)
            const userFiles = await collectDeletedUserFiles(client, userId);

            await client.query('DELETE FROM external_connections WHERE user_id = $1', [userId]);
            await client.query('DELETE FROM user_api_keys WHERE user_id = $1', [userId]);
            await client.query('DELETE FROM message_feedback WHERE user_id = $1', [userId]);
            // 사용자가 쓴 글(피드백 코멘트·질문·답변, 사용 로그의 질문·응답 미리보기) — FK 가 ON DELETE SET NULL 이라
            // 지우지 않으면 user_id 만 NULL 이 된 채 글이 남는다. 자가개선 집계는 이 행만큼 줄어든다(agents/learning).
            await client.query('DELETE FROM agent_feedback WHERE user_id = $1', [userId]);
            await client.query('DELETE FROM agent_usage_logs WHERE user_id = $1', [userId]);
            await client.query('DELETE FROM research_sessions WHERE user_id = $1', [userId]);
            await client.query('DELETE FROM conversation_sessions WHERE user_id = $1', [userId]);

            // ── 3. 사용자 삭제 ──
            const result = await client.query('DELETE FROM users WHERE id = $1', [userId]);
            const deleted = (result.rowCount || 0) > 0;

            await client.query('COMMIT');
            // 메시지 첨부 이미지 파일(225) — 소유자 디렉토리째. 파일은 되돌릴 수 없어 커밋 뒤에 지우고, 던지지 않는다(실패는 로그·고아 스윕)
            if (deleted) await removeUserMessageImages(userId);
            if (deleted) getLocalBridgeRegistry().disconnectByUser(userId, 'account_deleted');
            if (deleted) emitUserAuthRevoked({ userId, reason: 'account_deleted' });
            // 자가개선 메모리 사본(부팅 때만 DB 에서 다시 채운다) — 이 프로세스 것만 비운다(agents/learning forgetUser 주석)
            if (deleted) getAgentLearningSystem().forgetUser(userId);
            // 디스크 파일(생성 산출물·예약 리포트 게시본) — 던지지 않는다. 실패는 로그, 산출물은 보존 스윕이 뒤처리
            if (deleted) await removeDeletedUserFiles(userId, userFiles);
            return deleted;
        } catch (err) {
            await client.query('ROLLBACK');
            if (err instanceof AppError && err.isOperational) logger.warn(`[UserManager] 사용자 삭제 거부 (userId=${userId}): ${err.message}`);
            else logger.error(`[UserManager] 사용자 삭제 실패 (userId=${userId}):`, err);
            throw err;
        } finally {
            client.release();
        }
    }

    async getStats() {
        const pool = getPool();
        const result = await pool.query<{
            total: string;
            active: string;
            admin: string;
            user_role: string;
            guest: string;
        }>(`SELECT
            COUNT(*)                                    AS total,
            COUNT(*) FILTER (WHERE is_active = TRUE)    AS active,
            COUNT(*) FILTER (WHERE role = 'admin')      AS admin,
            COUNT(*) FILTER (WHERE role = 'user')       AS user_role,
            COUNT(*) FILTER (WHERE role = 'guest')      AS guest
           FROM users`);
        const row = result.rows[0];
        return {
            totalUsers:  parseInt(row.total,     10),
            activeUsers: parseInt(row.active,    10),
            adminCount:  parseInt(row.admin,     10),
            userCount:   parseInt(row.user_role, 10),
            guestCount:  parseInt(row.guest,     10)
        };
    }

}

/** 싱글톤 인스턴스 */
let userManagerInstance: UserManagerImpl | null = null;

/**
 * UserManager 싱글톤 인스턴스를 반환합니다.
 *
 * @returns UserManagerImpl 인스턴스
 */
export function getUserManager(): UserManagerImpl {
    if (!userManagerInstance) userManagerInstance = new UserManagerImpl();
    return userManagerInstance;
}
