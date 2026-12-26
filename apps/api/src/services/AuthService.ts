/**
 * ============================================================
 * Auth Service
 * ============================================================
 * 인증 관련 비즈니스 로직
 */

import crypto from 'node:crypto';
import { getUserManager, PublicUser, USER_ROLES } from '../data/user-manager';
import { findOAuthIdentityUserId, linkOAuthIdentity, type OAuthProvider } from '../data/oauth-identities';
import { generateToken, clearSessionsForUser } from '../auth';
import { reauthRequired, requireReauth, type ReauthMethod } from '../auth/reauth';
import { createLogger } from '../utils/logger';
import { getConfig } from '../config/env';
import type { ApiErrorReasonDetails, PasswordRule } from '@openmake/shared-types';
import { PASSWORD_POLICY } from '../config/runtime-limits';
import { because } from '../utils/api-response';
import { getPool } from '../data/models/unified-database';
import { withTransaction, type TransactionClient } from '../data/retry-wrapper';
import { CURRENT_POLICY_VERSION } from '../config/policy';
import { isSameInvalidation, tokenIssueTime, waitForInvalidation } from '../auth/token-invalidation';
import { getToolRuntime } from '../runtime-ports/tool-runtime';
import { getAgeThreshold, calculateAge } from '../config/age-thresholds';

const log = createLogger('AuthService');

/**
 * GDPR Phase A Fix 4 helper — 회원가입 시 privacy_policy + terms_of_service
 * 동의 이력 2 row INSERT (consent_logs).
 */
async function recordConsents(
    userId: string,
    locale: string,
    ip?: string,
    userAgent?: string,
    db: { query(text: string, values?: unknown[]): Promise<unknown> } = getPool(),
): Promise<void> {
    await db.query(
        `INSERT INTO consent_logs (user_id, consent_type, consent_version, consent_locale, granted, ip_address, user_agent)
         VALUES ($1, 'privacy_policy', $2, $3, TRUE, $4, $5),
                ($1, 'terms_of_service', $2, $3, TRUE, $4, $5)`,
        [userId, CURRENT_POLICY_VERSION, locale, ip || null, userAgent || null],
    );
}

interface RegisterRequest {
    username?: string;
    email: string;
    password: string;
    role?: 'admin' | 'user' | 'guest';
    // GDPR Phase A Fix 4 — controller 가 zod schema 검증 후 전달
    agreedToTerms?: boolean;
    agreedToPrivacy?: boolean;
    consentLocale?: string;
    // controller 가 req.ip / req.headers['user-agent'] 캡처 후 전달 (consent_logs 저장)
    consentIp?: string;
    consentUserAgent?: string;
    // GDPR Phase D — 14세 미만 셀프 동의
    birthDate?: string;       // ISO YYYY-MM-DD
    guardianEmail?: string;   // 미달 연령 시 필수
}

/** 소셜 첫 가입 때 확인 화면에서 받은 것 — 약관과 처리방침에 동의하지 않으면 화면이 보내지 못한다(oauthSignupSchema) */
export interface OAuthSignup {
    birthDate: string;       // ISO YYYY-MM-DD
    consentLocale: string;
    consentIp?: string;
    consentUserAgent?: string;
}

interface LoginRequest {
    email: string;
    password: string;
}

interface ChangePasswordRequest {
    userId: string;
    currentEmail: string;
    /** 없으면 방금 끝난 OAuth 로그인으로 본인을 확인한다 — 쓸 수 있는 비밀번호가 확인되지 않는 계정만 */
    currentPassword?: string;
    newPassword: string;
    /** 이 요청을 인증한 access 토큰 */
    token?: string;
}

interface AuthResult {
    success: boolean;
    error?: string;
    /** 실패한 까닭의 코드와 값 — 컨트롤러가 오류 응답의 details 로 싣는다 */
    errorDetails?: ApiErrorReasonDetails;
    user?: PublicUser;
    token?: string;
    // GDPR Phase D — 14세 미만 가입 시 활성화 대기 표시
    pendingGuardianConsent?: boolean;
    /** 처음 온 소셜 신원이다 — 나이와 약관 동의를 받아야 계정을 만든다 */
    needsSignup?: boolean;
    // W3 S7 — 잠긴 계정의 로그인 실패(응답 문구는 일반 실패와 같다, 감사 구분용)
    locked?: boolean;
    /** 비밀번호 로그인 — access 토큰의 iat. 컨트롤러가 refresh 토큰에도 같은 값을 쓴다(응답에는 싣지 않는다) */
    issuedAtSec?: number;
    /** 비밀번호 변경 — 본인을 확인한 수단(감사 기록용, 응답에는 싣지 않는다) */
    reauthMethod?: ReauthMethod;
}

/**
 * Validate password complexity requirements
 * - Minimum 8 characters
 * - At least one uppercase letter
 * - At least one lowercase letter  
 * - At least one number
 * - At least one special character
 */
export function validatePasswordComplexity(password: string): { valid: boolean; errors: string[]; details: ApiErrorReasonDetails } {
    const errors: string[] = [];
    const rules: PasswordRule[] = [];

    if (password.length < PASSWORD_POLICY.MIN_LENGTH) {
        errors.push(`비밀번호는 ${PASSWORD_POLICY.MIN_LENGTH}자 이상이어야 합니다`);
        rules.push('length');
    }
    if (!PASSWORD_POLICY.UPPERCASE.test(password)) {
        errors.push('대문자를 1개 이상 포함해야 합니다');
        rules.push('uppercase');
    }
    if (!PASSWORD_POLICY.LOWERCASE.test(password)) {
        errors.push('소문자를 1개 이상 포함해야 합니다');
        rules.push('lowercase');
    }
    if (!PASSWORD_POLICY.DIGIT.test(password)) {
        errors.push('숫자를 1개 이상 포함해야 합니다');
        rules.push('digit');
    }
    if (!PASSWORD_POLICY.SPECIAL.test(password)) {
        errors.push('특수문자를 1개 이상 포함해야 합니다');
        rules.push('special');
    }

    return { valid: errors.length === 0, errors, details: because('PASSWORD_POLICY', { rules, minLength: PASSWORD_POLICY.MIN_LENGTH }) };
}

const refuse = (error: string, errorDetails: ApiErrorReasonDetails): AuthResult => ({ success: false, error, errorDetails });

export class AuthService {
    private userManager = getUserManager();

    /**
     * 회원가입
     */
    async register(data: RegisterRequest): Promise<AuthResult> {
        const { username, email, password } = data;

        // 유효성 검사
        if (!email || !password) {
            return refuse('이메일과 비밀번호를 입력하세요', because('EMAIL_PASSWORD_REQUIRED'));
        }

        const passwordValidation = validatePasswordComplexity(password);
        if (!passwordValidation.valid) {
            return refuse(passwordValidation.errors.join(', '), passwordValidation.details);
        }

        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(email)) {
            return refuse('유효한 이메일 주소를 입력하세요', because('EMAIL_INVALID'));
        }

        // 보안(A1): 셀프 가입은 항상 일반 사용자다. 클라이언트 입력(data.role)도, ADMIN_EMAILS 일치도 믿지 않는다 —
        // 셀프 가입은 이메일 소유를 확인하지 않으므로 ADMIN_EMAILS 주소를 먼저 가입하면 관리자를 가로챌 수 있었다.
        // 관리자 승격은 OAuth 검증 이메일(findOrCreateOAuthUser)·관리자 화면에서만 한다.
        const adminEmails = getConfig().adminEmails
            .split(',')
            .map(e => e.toLowerCase().trim())
            .filter(e => e);
        if (adminEmails.includes(email.toLowerCase().trim())) {
            log.info('관리자 승격은 OAuth 검증 이메일 또는 관리자 화면에서만');
        }
        const role = USER_ROLES.USER;

        const user = await this.userManager.createUser({ username, email, password, role });

        if (!user) {
            return refuse('이미 등록된 이메일입니다', because('EMAIL_ALREADY_REGISTERED'));
        }

        // GDPR Phase D — 14세 미만 셀프 동의 흐름.
        // birthDate 가 있으면 연령 계산 → locale 별 임계값 미달 시 guardianEmail 필수 +
        // is_active=false + minor_status='minor_pending' + guardian_consent_pending INSERT.
        let pendingGuardianConsent = false;
        if (data.birthDate) {
            try {
                const age = calculateAge(data.birthDate);
                const locale = data.consentLocale || 'ko';
                const threshold = getAgeThreshold(locale);

                if (age < threshold) {
                    if (!data.guardianEmail) {
                        // user 는 이미 생성 — 정리 후 fail
                        await this.userManager.deleteUser(user.id);
                        return refuse(`${threshold}세 미만 가입 시 법정대리인 이메일이 필요합니다`, because('GUARDIAN_EMAIL_REQUIRED', { minAge: threshold }));
                    }
                    // UPDATE(is_active=FALSE) + INSERT(동의 대기) 를 한 트랜잭션으로 묶어 원자성 보장.
                    // 부분 실패 시 '로그인 불가 + 활성화 경로 없는' 고아 계정이 생기므로, 실패하면 user 를 롤백.
                    try {
                        await withTransaction(getPool(), async (client) => {
                            await client.query(
                                `UPDATE users SET birth_date = $2, minor_status = 'minor_pending', is_active = FALSE WHERE id = $1`,
                                [user.id, data.birthDate],
                            );
                            await client.query(
                                `INSERT INTO guardian_consent_pending (user_id, guardian_email, status)
                                 VALUES ($1, $2, 'pending')`,
                                [user.id, data.guardianEmail],
                            );
                        });
                    } catch (txErr) {
                        log.error(`[GDPR-D] 미성년 등록 트랜잭션 실패, user 롤백 (user=${user.id}):`, txErr);
                        await this.userManager.deleteUser(user.id);
                        return refuse('가입 처리 중 오류가 발생했습니다. 다시 시도해주세요.', because('REGISTRATION_FAILED'));
                    }
                    log.info(`[GDPR-D] 14세 미만 가입 대기 user=${user.id} locale=${locale} age=${age} threshold=${threshold}`);
                    pendingGuardianConsent = true;
                    // 운영자 알림 — AuditService.logAudit 가 SoT. CRITICAL_ACTIONS whitelist
                    // ('minor_pending_registered'=warning) 매칭 시 자동 sendAlert (webhook/email/console).
                    // fire-and-forget: 사용자 응답 지연 방지.
                    void (async () => {
                        try {
                            const { getAuditService } = await import('./AuditService');
                            await getAuditService().logAudit({
                                action: 'minor_pending_registered',
                                userId: user.id,
                                resourceType: 'user',
                                resourceId: user.id,
                                actor: { email: user.email, username: user.username },
                                details: {
                                    locale,
                                    age,
                                    threshold,
                                    guardian_email: data.guardianEmail,
                                },
                            });
                        } catch (alertErr) {
                            log.error(`[GDPR-D] Audit 로그 기록 실패 (user=${user.id}):`, alertErr);
                        }
                    })();
                    // consent_logs 는 아래에서 동일 처리 — 동의 기록은 보존 (verify 후에도 reuse)
                } else {
                    // 성인 — birth_date 만 저장 (minor_status='adult' 는 default)
                    const pool = getPool();
                    await pool.query(
                        `UPDATE users SET birth_date = $2 WHERE id = $1`,
                        [user.id, data.birthDate],
                    );
                }
            } catch (ageErr) {
                log.error(`[GDPR-D] 연령 처리 실패 (user_id=${user.id}):`, ageErr);
                // 연령 처리 실패해도 가입 자체는 진행 (사용자 영향 최소화). 단 운영자가 audit 필요.
            }
        }

        // GDPR Phase A Fix 4 — consent_logs INSERT.
        // controller 가 zod schema (agreedToTerms/agreedToPrivacy literal(true)) 검증 후 호출하므로
        // 본 service 진입 시점에 두 값은 true 보장. defensive 로 확인 후 INSERT.
        if (data.agreedToTerms && data.agreedToPrivacy) {
            try {
                await recordConsents(
                    user.id,
                    data.consentLocale || 'ko',
                    data.consentIp,
                    data.consentUserAgent,
                );
            } catch (consentErr) {
                // consent 기록 실패는 회원가입 자체를 막지 않음 (사용자 영향 최소화).
                // 단 audit/모니터링 위해 error 로깅 — 운영자가 인지하면 후속 보정 가능.
                log.error(`[GDPR] consent_logs INSERT 실패 (user_id=${user.id}):`, consentErr);
            }
        }

        log.info(`회원가입 완료: ${email}${pendingGuardianConsent ? ' (guardian consent pending)' : ''}`);
        return { success: true, user, ...(pendingGuardianConsent ? { pendingGuardianConsent: true } : {}) };
    }

    /**
     * 로그인
     */
    async login(data: LoginRequest): Promise<AuthResult> {
        const { email, password } = data;

        if (!email || !password) {
            return refuse('이메일과 비밀번호를 입력하세요', because('EMAIL_PASSWORD_REQUIRED'));
        }

        const { user, locked } = await this.userManager.authenticateDetailed(email, password);

        if (!user) {
            // 잠긴 계정도 같은 문구와 코드 — 계정 존재·잠금 여부를 응답으로 드러내지 않는다.
            return { ...refuse('이메일 또는 비밀번호가 올바르지 않습니다', because('INVALID_CREDENTIALS')), locked };
        }

        // 보안 점검 G-3 — 비밀번호를 비교하는 사이 이메일 주인의 로그인이 그 비밀번호를 폐기했을 수 있다. 발급 직전에 다시 읽고,
        // 읽은 뒤에 폐기돼도 새 토큰이 거부되도록 읽기 전 시각을 iat 로 쓴다. refresh 재사용이 방금 드러난 계정은 무효화 시각이
        // 다음 초라 그때까지 기다린다(보안 점검 H-1).
        await waitForInvalidation(user.tokens_valid_after);
        const issuedAtSec = tokenIssueTime();
        const current = await this.userManager.getUserById(user.id);
        if (!current?.is_active || !isSameInvalidation(current.tokens_valid_after, user.tokens_valid_after)) {
            return refuse('이메일 또는 비밀번호가 올바르지 않습니다', because('INVALID_CREDENTIALS'));
        }

        const token = generateToken(user, issuedAtSec);
        log.info(`로그인 성공: ${email}`);

        return { success: true, token, user, issuedAtSec };
    }

    /**
     * 비밀번호 변경. 현재 비밀번호가 없는 요청은 requireReauth 로 판정한다 — 비밀번호가 폐기됐거나 소셜 로그인으로 가입한
     * 계정이 새 비밀번호를 정하는 길이다. 통과하지 못하면 AppError(403)를 던진다.
     */
    async changePassword(data: ChangePasswordRequest): Promise<AuthResult> {
        const { userId, currentEmail, currentPassword, newPassword, token } = data;

        if (currentPassword === '' || !newPassword) {
            return refuse('현재 비밀번호와 새 비밀번호를 입력하세요', because('PASSWORDS_REQUIRED'));
        }

        const passwordValidation = validatePasswordComplexity(newPassword);
        if (!passwordValidation.valid) {
            return refuse(passwordValidation.errors.join(', '), passwordValidation.details);
        }

        // 본인 확인 — 현재 비밀번호, 없으면 방금 끝난 OAuth 로그인
        let verifiedAt = new Date();
        let reauthMethod: ReauthMethod = 'password';
        if (currentPassword !== undefined) {
            const user = await this.userManager.authenticate(currentEmail, currentPassword);
            if (!user) {
                return refuse('현재 비밀번호가 올바르지 않습니다', because('CURRENT_PASSWORD_INCORRECT'));
            }
        } else {
            ({ method: reauthMethod, verifiedAt } = await requireReauth({ userId, token }));
        }

        // 확인한 뒤 그 비밀번호가 폐기됐으면 바꾸지 않는다 — 먼저 가입한 사람이 새 비밀번호를 심지 못하게(보안 점검 G-3)
        const cutAt = await this.userManager.changePassword(userId, newPassword, verifiedAt);
        if (cutAt === null) {
            if (currentPassword === undefined) throw reauthRequired();
            return refuse('현재 비밀번호가 올바르지 않습니다', because('CURRENT_PASSWORD_INCORRECT'));
        }
        // 보안 점검 A2 — 이전에 발급된 토큰(이 요청의 토큰 포함)은 위 UPDATE 가 tokens_valid_after 로 함께 끊었다.
        // 남은 리프레시 세션도 정리한다. 비밀번호를 바꾼 기기의 새 토큰은 컨트롤러(PUT /api/auth/password)가 발급한다.
        clearSessionsForUser(userId);
        // 무효화 시각이 다음 초라 그때까지 기다린다. 그 사이 다시 끊겼으면(이메일 주인의 폐기 등) 이 요청에는 새 토큰을 주지
        // 않는다 — 읽기 전 시각을 iat 로 쓰는 것은 로그인과 같다(보안 점검 G-3·H-10).
        await waitForInvalidation(new Date(cutAt));
        const issuedAtSec = tokenIssueTime();
        const fresh = await this.userManager.getUserById(userId);
        if (!fresh || !isSameInvalidation(fresh.tokens_valid_after, new Date(cutAt))) return { success: true, reauthMethod };
        return { success: true, user: fresh, issuedAtSec, reauthMethod };
    }

    /**
     * OAuth 사용자 생성 또는 반환. 이 신원(제공자의 사용자 번호)으로 로그인한 적이 있으면 그 계정이다 — 제공자 쪽 이메일이 바뀌었거나
     * 그 이메일의 다른 계정이 있어도 옮겨 가거나 합치지 않는다. 처음 온 신원만 이메일로 계정을 찾고, 찾은 계정에 적어 둔다.
     * @param email 제공자가 확인한 이메일(카카오는 회원번호로 만든 주소일 수 있다)
     * @param subject 제공자의 사용자 번호
     * @param signup 가입 확인 화면에서 받은 나이와 동의. 새 계정이거나 이메일 주인이 확인되지 않은 계정인데 이 값이 없으면 아무것도 바꾸지 않고 needsSignup 을 돌려준다
     * @throws OAuthIdentityConflictError 이메일로 찾은 계정에 같은 제공자의 다른 신원이 있을 때
     */
    async findOrCreateOAuthUser(email: string, provider: OAuthProvider, subject: string, signup?: OAuthSignup): Promise<AuthResult> {
        const isAdminEmail = getConfig().adminEmails
            .split(',')
            .map(e => e.toLowerCase().trim())
            .filter(e => e)
            .includes(email.toLowerCase());
        const linkedUserId = await findOAuthIdentityUserId(provider, subject);
        let publicUser = linkedUserId ? await this.userManager.getUserById(linkedUserId) : null;

        if (!publicUser) {
            const existing = await this.userManager.getUserByEmail(email);
            publicUser = existing ? await this.userManager.getUserById(existing.id) : null;

            let recordSignup: ((db: TransactionClient, userId: string) => Promise<void>) | null = null;
            // 이메일 주인이 확인되지 않은 계정은 남이 먼저 만들어 두었을 수 있다. 거기 적힌 생년월일과 동의를 이 사람의 것으로 보지 않고 새로 받는다
            if (!publicUser || !existing?.emailVerified) {
                if (!signup) return { success: false, needsSignup: true };
                // 이메일 가입 화면과 같은 기준이다 — 그 화면은 언어를 보내지 않아 기본(ko)으로 센다. 보호자 확인 절차는 이 화면에 없다
                const minAge = getAgeThreshold('ko');
                if (calculateAge(signup.birthDate) < minAge) {
                    return refuse(`${minAge}세 미만 가입 시 법정대리인 이메일이 필요합니다`, because('GUARDIAN_EMAIL_REQUIRED', { minAge }));
                }
                recordSignup = async (db, userId) => {
                    await db.query('UPDATE users SET birth_date = $2 WHERE id = $1', [userId, signup.birthDate]);
                    await recordConsents(userId, signup.consentLocale, signup.consentIp, signup.consentUserAgent, db);
                };
            }

            if (!publicUser) {
                // OAuth 사용자는 암호학적으로 안전한 랜덤 비밀번호로 생성
                publicUser = await this.userManager.createUser({
                    email,
                    password: crypto.randomBytes(32).toString('base64url'),
                    role: isAdminEmail ? USER_ROLES.ADMIN : USER_ROLES.USER,
                    emailVerified: true,
                    alongside: recordSignup ?? undefined,
                });

                if (!publicUser) {
                    return refuse('사용자 생성 실패', because('REGISTRATION_FAILED'));
                }

                if (isAdminEmail) await this.auditAllowlistPromotion(publicUser, provider);
                log.info(`[OAuth] ${provider} 신규 사용자 생성: ${email}`);
            } else if (recordSignup) {
                const { id } = publicUser;
                const record = recordSignup;
                // 폐기하면 확인된 계정이 되어 다음부터 묻지 않으므로, 먼저 남긴다
                await withTransaction(getPool(), (db) => record(db, id));
                // 보안 점검 A1-1·G-1 — 셀프 가입은 이메일 소유를 확인하지 않는다. 미확인 계정이면 먼저 심어 둔 자격증명과 실행 통로를
                // 폐기한 뒤에만 신원 연결·승격·토큰 발급으로 넘어간다(폐기가 실패하면 던져서 로그인 자체를 거절한다).
                await this.revokeUnverifiedCredentials(publicUser, provider);
            }

            // 폐기 뒤에 적는다 — 폐기는 그 계정에 적혀 있던 신원도 지운다
            await linkOAuthIdentity(provider, subject, { userId: publicUser.id, email });
        }

        // 관리자 승격 체크 — 제공자가 확인한 이메일로 판정한다
        if (isAdminEmail && publicUser.role !== USER_ROLES.ADMIN) {
            await this.userManager.changeRole(publicUser.id, USER_ROLES.ADMIN);
            publicUser.role = USER_ROLES.ADMIN;
            await this.auditAllowlistPromotion(publicUser, provider);
        }

        await this.userManager.updateLastLogin(publicUser.id);
        await waitForInvalidation(publicUser.tokens_valid_after);
        const token = generateToken(publicUser, undefined, { oauthLogin: true });
        log.info(`[OAuth] ${provider} 로그인 성공: ${email}`);

        return { success: true, token, user: publicUser };
    }

    /** ADMIN_EMAILS 에 있어 로그인하면서 관리자가 된 것(새로 만든 계정도) — 화면에서 바꾼 것과 같은 동작으로 남긴다. 기록이 실패해도 로그인은 막지 않는다 */
    private async auditAllowlistPromotion(user: PublicUser, provider: string): Promise<void> {
        try {
            const { getAuditService } = await import('./AuditService');
            await getAuditService().logAudit({
                action: 'user.role_changed', userId: user.id, resourceType: 'user', resourceId: user.id,
                details: { newRole: USER_ROLES.ADMIN, targetEmail: user.email, via: 'admin_emails', provider },
            });
        } catch (e) { log.warn('[audit] user.role_changed 기록 실패:', e); }
    }

    /**
     * 미확인 계정의 기존 자격증명을 폐기하고 감사 기록(+운영 알림)을 남긴다. 다른 요청이 먼저 폐기했으면 아무것도 하지 않는다.
     */
    private async revokeUnverifiedCredentials(user: PublicUser, provider: string): Promise<void> {
        const reset = await this.userManager.resetUnverifiedAccount(user.id, (userId, access) => this.stopRunningAccess(userId, access));
        if (!reset) return;
        clearSessionsForUser(user.id);
        const { access } = reset;
        log.warn(`[OAuth] 미확인 계정의 기존 자격증명 폐기: user=${user.id} provider=${provider} apiKeys=${reset.revokedApiKeys} closed=${JSON.stringify(access?.closed ?? null)}`);
        try {
            const { getAuditService } = await import('./AuditService');
            await getAuditService().logAudit({
                action: 'user.unverified_credentials_revoked',
                userId: user.id,
                resourceType: 'user',
                resourceId: user.id,
                actor: { email: user.email, username: user.username, role: user.role },
                details: {
                    provider, revokedApiKeys: reset.revokedApiKeys,
                    // 이전 OAuth 로그인 기록이 있으면 통로를 닫지 않았다 — closed 가 없는 기록이 그 경우다
                    ...(access ? { closed: access.closed, review: access.review } : {}),
                },
            });
        } catch (err) {
            // 폐기는 이미 끝났다 — 기록 실패로 주인의 로그인을 막지 않는다.
            log.error(`[OAuth] 자격증명 폐기 감사 기록 실패 (user=${user.id}):`, err);
        }
    }

    /** DB 에서 끈 통로의 실행 중인 몫을 멈춘다 — 행은 이미 꺼져 있어 실패해도 다시 살아나지 않으므로 로그만 남긴다 */
    private async stopRunningAccess(userId: string, access: { cancelledTaskIds: string[]; toolServerIds: string[] }): Promise<void> {
        try {
            if (access.cancelledTaskIds.length > 0) {
                const { stopCancelledTasks } = await import('./agent-task/stop-cancelled-tasks');
                await stopCancelledTasks(access.cancelledTaskIds);
            }
            if (access.toolServerIds.length > 0) await getToolRuntime().releaseServers(userId, access.toolServerIds);
        } catch (err) {
            log.error(`[OAuth] 닫은 통로의 실행 정리 실패 (user=${userId}):`, err);
        }
    }

    /**
     * 사용 가능한 OAuth 프로바이더 목록
     */
    getAvailableProviders(): string[] {
        const providers: string[] = [];

        const config = getConfig();
        if (config.googleClientId && config.googleClientSecret) {
            providers.push('google');
        }
        if (config.githubClientId && config.githubClientSecret) {
            providers.push('github');
        }
        if (config.kakaoClientId && config.kakaoClientSecret) {
            providers.push('kakao');
        }

        return providers;
    }
}

// 싱글톤 인스턴스
let authService: AuthService | null = null;

export function getAuthService(): AuthService {
    if (!authService) {
        authService = new AuthService();
    }
    return authService;
}
