/**
 * ============================================================
 * Auth Core - JWT 토큰 관리 핵심 함수
 * ============================================================
 *
 * JWT 액세스/리프레시 토큰의 생성, 검증, 블랙리스트 관리,
 * 역할 권한 체크 등 인증 핵심 로직을 담당합니다.
 *
 * auth/index.ts와 auth/middleware.ts 간 순환 참조를 방지하기 위해
 * 핵심 함수들을 별도 모듈로 분리합니다.
 *
 * @module auth/auth-core
 */

import * as jwt from 'jsonwebtoken';
import type { Algorithm } from 'jsonwebtoken';
import type { Response } from 'express';
import { JWTPayload } from './types';
import { PublicUser, UserRole, isAdminRole } from '../data/user-manager';
import * as crypto from 'crypto';
import { getTokenBlacklist, type BlacklistReason } from '../data/models/token-blacklist';
import { invalidateReusedTokenFamily } from '../data/user-manager-token-invalidation';
import { getConfig } from '../config/env';
import { AUTH_CONFIG } from '../config/constants';
import { AUTH_COOKIES } from '../config/security';
import { resolveCookieSecure } from './cookie-secure';
import { createLogger } from '../utils/logger';

// JWT 비밀키 (환경변수 필수)
// 보안: 런타임 시크릿 생성은 수평 확장 시 노드 간 불일치를 유발하므로 제거
const JWT_SECRET = getConfig().jwtSecret;
const logger = createLogger('Auth');

/**
 * 객체가 유효한 JWT 페이로드인지 타입 가드로 검사합니다.
 *
 * @param obj - 검사할 객체
 * @returns JWTPayload 타입 여부
 */
function isValidJWTPayload(obj: unknown): obj is JWTPayload {
    if (!obj || typeof obj !== 'object') return false;
    const record = obj as Record<string, unknown>;
    return typeof record.userId === 'string' || typeof record.userId === 'number';
}

// JWT_SECRET 미설정 시 프로덕션 환경에서는 즉시 종료
if (!JWT_SECRET) {
    if (getConfig().nodeEnv === 'test') {
        // 테스트 환경에서는 경고만 (테스트 프레임워크에서 자체 설정)
        logger.warn('⚠️ JWT_SECRET이 설정되지 않았습니다 (테스트 환경)');
    } else if (getConfig().nodeEnv === 'production') {
        logger.error('❌ JWT_SECRET 환경변수가 설정되지 않았습니다!');
        logger.error('프로덕션 환경에서는 JWT_SECRET이 필수입니다.');
        logger.error('생성 방법: openssl rand -hex 32');
        process.exit(1);
    } else {
        logger.error('❌ JWT_SECRET 환경변수가 설정되지 않았습니다!');
        logger.error('.env 파일에 JWT_SECRET을 반드시 설정하세요.');
        logger.error('생성 방법: openssl rand -hex 32');
        throw new Error('[Auth] JWT_SECRET 환경변수가 필수입니다. .env 파일에 설정하세요.');
    }
}


/**
 * JWT 액세스 토큰 생성
 * #8 연동: jti (JWT ID) 추가로 블랙리스트 지원
 * @param issuedAtSec iat — 계정을 읽기 전에 잡은 시각(auth/token-invalidation tokenIssueTime). 생략하면 지금
 * @param opts.oauthLogin - 방금 OAuth 로그인을 마친 세션이면 true. 재인증(auth/reauth)이 보는 시각을 싣는다
 */
export function generateToken(user: PublicUser, issuedAtSec?: number, opts?: { oauthLogin?: boolean }): string {
    const payload: JWTPayload = {
        ...(issuedAtSec === undefined ? {} : { iat: issuedAtSec }),
        userId: user.id,
        email: user.email,
        role: user.role,
        type: 'access' as const,
        ...(opts?.oauthLogin ? { oauth_at: Math.floor(Date.now() / 1000) } : {})
    };

    // jti(JWT ID)를 추가하여 토큰 단위 블랙리스트 지원
    const jti = crypto.randomBytes(16).toString('hex');

    const token = jwt.sign(payload, JWT_SECRET, {
        expiresIn: AUTH_CONFIG.TOKEN_EXPIRY,
        jwtid: jti
    });

    // Phase 7 lifecycle hook — per_session MCP 서버 자동 spawn.
    // fire-and-forget (await 안 함) — 토큰 발급 응답을 막지 않음.
    // supervisor 미초기화 시 silent skip (graceful).
    void import('../runtime-ports/tool-runtime').then(m => m.getToolRuntime().onUserLogin(user.id)).catch(() => { /* noop */ });

    return token;
}

/**
 * 🔒 Phase 2 보안 패치: JWT 리프레시 토큰 생성
 *
 * 액세스 토큰(15분)이 만료된 후 새 액세스 토큰을 발급받기 위한 장기 토큰입니다.
 * - 만료: 7일
 * - jti 포함 (블랙리스트 지원)
 * - type: 'refresh' 필드로 액세스 토큰과 구분
 */
// 사용자별 활성 세션 추적 (인메모리, 서버 재시작 시 초기화)
const activeSessionMap = new Map<string, Array<{ jti: string; createdAt: number }>>();

export function generateRefreshToken(user: PublicUser, issuedAtSec?: number): string {
    const payload = {
        ...(issuedAtSec === undefined ? {} : { iat: issuedAtSec }),
        userId: user.id,
        email: user.email,
        role: user.role,
        type: 'refresh' as const
    };

    const jti = crypto.randomBytes(16).toString('hex');

    const token = jwt.sign(payload, JWT_SECRET, {
        expiresIn: AUTH_CONFIG.REFRESH_TOKEN_EXPIRY,
        jwtid: jti
    });

    // 동시 세션 제한 적용
    const userId = String(user.id);
    const sessions = activeSessionMap.get(userId) || [];
    sessions.push({ jti, createdAt: Date.now() });
    activeSessionMap.set(userId, sessions);

    if (sessions.length > AUTH_CONFIG.MAX_SESSIONS_PER_USER) {
        const toRemove = sessions.splice(0, sessions.length - AUTH_CONFIG.MAX_SESSIONS_PER_USER);
        const blacklist = getTokenBlacklist();
        const expiresAt = Date.now() + AUTH_CONFIG.REFRESH_TOKEN_MAX_AGE_MS;
        for (const old of toRemove) {
            blacklist.add(old.jti, expiresAt).catch(err =>
                logger.error('세션 제한 블랙리스트 추가 실패:', err)
            );
        }
        logger.info(`사용자 ${userId} 세션 제한 초과: ${toRemove.length}개 이전 세션 블랙리스트 처리`);
    }

    return token;
}

/** 로그아웃 시 세션 맵에서 제거 */
export function removeSessionFromMap(userId: string, jti: string): void {
    const sessions = activeSessionMap.get(userId);
    if (sessions) {
        const idx = sessions.findIndex(s => s.jti === jti);
        if (idx !== -1) sessions.splice(idx, 1);
        if (sessions.length === 0) activeSessionMap.delete(userId);
    }
}

/**
 * 사용자의 모든 리프레시 세션을 끊는다(보안 점검 A2 — 비밀번호 변경·관리자 재설정).
 * 세션 맵에서 지우고 남은 jti 는 실제 만료(발급 시각 + 리프레시 수명)까지 블랙리스트에 올린다.
 * 맵은 이 프로세스 메모리뿐이라 주 방어선은 users.tokens_valid_after(비밀번호 UPDATE 가 함께 씀)이고, 이건 보조다 —
 * 블랙리스트 저장 실패는 로그만 남긴다.
 */
export function clearSessionsForUser(userId: string): void {
    const sessions = activeSessionMap.get(userId);
    if (!sessions) return;
    activeSessionMap.delete(userId);
    const blacklist = getTokenBlacklist();
    for (const s of sessions) {
        blacklist.add(s.jti, s.createdAt + AUTH_CONFIG.REFRESH_TOKEN_MAX_AGE_MS).catch(err =>
            logger.error('세션 정리 블랙리스트 추가 실패:', err)
        );
    }
    logger.info(`사용자 ${userId} 세션 ${sessions.length}개 정리(블랙리스트)`);
}

/**
 * refresh 재사용 탐지(보안 점검 A7) — 회전으로 폐기된(reason 'rotated') refresh 가 다시 오면
 * 탈취 토큰의 재사용으로 보고 그 사용자의 토큰 전체(access·refresh)를 users.tokens_valid_after 로 끊는다. 이미 끊긴 토큰이 다시
 * 온 것이면 거부만 한다 — 옛 토큰을 쥔 사람이 새로 로그인한 주인을 계속 로그아웃시키지 못하게(보안 점검 H-1).
 * 로그아웃·세션 상한 정리·비밀번호 변경('revoked')은 대상이 아니다(밀려난 기기의 refresh 로 전 기기 로그아웃 방지).
 * 서명이 맞는 refresh 만 대상 — jwt.decode 값만 믿으면 위조 토큰(남의 userId + 아는 블랙리스트 jti)으로
 * 다른 사용자를 강제 로그아웃시킬 수 있다. 무효화 실패는 경고만 — 호출부의 거부는 그대로다.
 */
async function revokeFamilyOnReuse(token: string): Promise<void> {
    const signed = verifySignatureIgnoringExpiry(token);
    if (signed?.type !== 'refresh' || signed.userId === undefined || signed.userId === null) return;
    const userId = String(signed.userId);
    try {
        const cut = await invalidateReusedTokenFamily(userId, signed.iat);
        logger.warn(cut ? 'refresh 재사용 탐지 — 사용자 토큰 전체 무효화' : 'refresh 재사용 탐지 — 이미 끊긴 토큰이라 거부만 한다', { userId });
    } catch (err) {
        logger.warn('refresh 재사용 탐지 — 토큰 무효화 실패(거부는 유지)',
            { userId, error: err instanceof Error ? err.message : String(err) });
    }
}

/**
 * 🔒 Phase 2: 리프레시 토큰 검증
 * 액세스 토큰 갱신용 리프레시 토큰을 검증합니다.
 *
 * @returns 검증된 페이로드 또는 null
 */
export async function verifyRefreshToken(token: string): Promise<JWTPayload | null> {
    try {
        // 블랙리스트 확인
         const preCheck = jwt.decode(token) as Record<string, unknown> | null;
         if (preCheck?.jti && typeof preCheck.jti === 'string') {
             // 조회만 try 안에서 — catch 는 블랙리스트 DB 장애(BLACKLIST_FAIL_MODE)만 다룬다
             let reason: BlacklistReason | null = null;
             try {
                 reason = await getTokenBlacklist().getReason(preCheck.jti);
             } catch (blacklistError) {
                 // BLACKLIST_FAIL_MODE로 DB 장애 시 정책 선택 (미설정이면 production 'safe', 그 밖 'open' — config/env.schema resolveBlacklistFailMode)
                 const failMode = getConfig().blacklistFailMode;
                 logger.warn('블랙리스트 DB 접근 실패 (refresh)',
                     { jti: preCheck.jti, failMode, error: blacklistError instanceof Error ? blacklistError.message : String(blacklistError) });
                 if (failMode === 'safe') {
                     return null;
                 }
                 // open: 기존 동작 유지 — 토큰 통과
             }
             if (reason !== null) {
                 logger.warn('블랙리스트된 리프레시 토큰 사용 시도', { reason });
                 if (reason === 'rotated') await revokeFamilyOnReuse(token);
                 return null;
             }
         }

         // type이 'refresh'인지 확인
         if (preCheck?.type !== 'refresh') {
             logger.warn('리프레시 토큰이 아닌 토큰으로 갱신 시도');
             return null;
         }

         // algorithms 화이트리스트 고정(HS256) — alg 혼동 공격 방어(sign 은 대칭 HS256).
         const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] as Algorithm[] });
         if (!isValidJWTPayload(decoded)) {
             logger.warn('JWT 페이로드 형식 불일치');
             return null;
         }
         return decoded;
     } catch (error) {
         logger.error('리프레시 토큰 검증 실패:', error);
         return null;
     }
}

/**
 * JWT 토큰 형식 사전 검증 (header.payload.signature 3-part dot 구조)
 * jwt.verify() 호출 전에 빠르게 걸러내어 불필요한 에러 로그 방지
 */
export function looksLikeJWT(token: string): boolean {
    const parts = token.split('.');
    return parts.length === 3 && parts.every(p => p.length > 0);
}

/**
 * access 토큰 타입 확인 + HS256 서명·만료 검증 + 페이로드 형식 검사 — verifyToken·verifyTokenSignature 공용.
 * 거절 사유는 onReject 로 알린다(없으면 조용히 null). jwt.verify 의 서명·만료 오류는 호출 측이 잡도록 던진다.
 */
function verifyAccessSignature(
    token: string,
    preCheck: Record<string, unknown> | null,
    onReject?: (message: string) => void,
): JWTPayload | null {
    // refresh token으로 access 인증 시도 차단
    // access token만 허용: type 필드가 없거나(레거시) 'access'인 경우만 통과
    if (preCheck?.type && preCheck.type !== 'access') {
        onReject?.(`access 이외 토큰 타입 차단: ${preCheck.type}`);
        return null;
    }
    // algorithms 화이트리스트 고정(HS256) — alg 혼동 공격 방어(sign 은 대칭 HS256).
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] as Algorithm[] });
    if (!isValidJWTPayload(decoded)) {
        onReject?.('JWT 페이로드 형식 불일치');
        return null;
    }
    return decoded;
}

/**
 * JWT 토큰 검증
 * #8 연동: 블랙리스트 확인 추가
 */
export async function verifyToken(token: string): Promise<JWTPayload | null> {
    try {
        // 블랙리스트 확인 (jti 기반)
         const preCheck = jwt.decode(token) as Record<string, unknown> | null;
         if (preCheck?.jti && typeof preCheck.jti === 'string') {
             try {
                 const blacklist = getTokenBlacklist();
                 if (await blacklist.has(preCheck.jti)) {
                     logger.warn('블랙리스트된 토큰 사용 시도');
                     return null;
                 }
             } catch (blacklistError) {
                 // access 토큰은 폐기 즉시성 우선 — 블랙리스트 DB 장애 시 항상 fail-safe(거부).
                 // access 는 단명(15분)이고 refresh 로 재발급해 복구 가능하므로 가용성 영향이
                 // 제한적이다. (BLACKLIST_FAIL_MODE 는 refresh 경로에만 적용 — 로그인 가용성 보존)
                 logger.warn('블랙리스트 DB 접근 실패 (access) — fail-safe 거부',
                     { jti: preCheck.jti, error: blacklistError instanceof Error ? blacklistError.message : String(blacklistError) });
                 return null;
             }
         }

         return verifyAccessSignature(token, preCheck, (message) => logger.warn(message));
     } catch (error) {
         // jwt malformed / expired 등은 정상적 상황 (만료 쿠키) — 스택트레이스 없이 간단 로그
         const errName = error instanceof Error ? error.name : '';
         if (errName === 'JsonWebTokenError' || errName === 'TokenExpiredError') {
             logger.warn(`토큰 검증 실패: ${errName} — ${(error as Error).message}`);
         } else {
             logger.error('토큰 검증 실패:', error);
         }
         return null;
     }
}

/**
 * 서명·만료·토큰 타입만 검증한다 — 블랙리스트(DB) 조회 없음.
 * DB 장애 중에도 응답해야 하는 경로(/api/health) 전용이다. 폐기(로그아웃)됐지만 만료 전인 토큰도
 * 통과하므로, 민감도가 낮은 정보를 가르는 데만 쓴다. 인증·권한 부여에는 verifyToken 을 쓴다.
 */
export function verifyTokenSignature(token: string): JWTPayload | null {
    try {
        // verifyToken 과 같은 규칙(access 만·HS256·페이로드 형식) — 거절 로그는 남기지 않는다
        return verifyAccessSignature(token, jwt.decode(token) as Record<string, unknown> | null);
    } catch {
        // 서명 불일치·만료·형식 오류는 게스트로 본다
        return null;
    }
}

/** verifySignatureIgnoringExpiry 결과 — 서명이 확인된 클레임 */
export type SignedTokenClaims = Record<string, unknown> & { jti?: string; userId?: string | number; type?: string; exp?: number; iat?: number };

/**
 * 서버 secret(HS256) 서명만 검증하고 만료는 무시한다 — 로그아웃·블랙리스트 전용.
 * 만료된 토큰도 폐기 대상이지만, 서명이 다른(위조) 토큰은 null. 인증·권한 부여에는 쓰지 않는다.
 */
export function verifySignatureIgnoringExpiry(token: string): SignedTokenClaims | null {
    try {
        const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] as Algorithm[], ignoreExpiration: true });
        return typeof decoded === 'object' && decoded !== null ? decoded as SignedTokenClaims : null;
    } catch {
        return null;
    }
}

/**
 * 토큰을 블랙리스트에 추가 (로그아웃 시 호출)
 * #8 연동: PostgreSQL 기반 영속 블랙리스트
 * 보안 점검 A6 보강: 서명이 맞는 토큰만 기록하고(익명 /logout 으로 임의 jti 기록 방지),
 * expiresAt 은 리프레시 수명 상한으로 자른다(위조·과대 exp 로 행이 오래 남지 않게).
 * reason: 로그아웃 등은 'revoked'(기본), refresh 회전의 옛 토큰만 'rotated'(재사용 탐지 대상 — 보안 점검 A7).
 */
export async function blacklistToken(token: string, reason: BlacklistReason = 'revoked'): Promise<boolean> {
    try {
        const decoded = verifySignatureIgnoringExpiry(token);
        if (!decoded) {
            // 익명 /logout 의 만료·위조 쿠키는 정상 경로라 debug — warn 은 로그 노이즈·경보 오탐을 만든다
            logger.debug('블랙리스트 요청 무시: 서명 불일치');
            return false;
        }
        if (!decoded.jti || typeof decoded.jti !== 'string') {
            // jti 없는 레거시 토큰 — 블랙리스트 불가
            return false;
        }
        const now = Date.now();
        const expiresAt = typeof decoded.exp === 'number'
            ? Math.min(decoded.exp * 1000, now + AUTH_CONFIG.REFRESH_TOKEN_MAX_AGE_MS)
            : now + AUTH_CONFIG.ACCESS_TOKEN_MAX_AGE_MS; // 기본 15분

        const blacklist = getTokenBlacklist();
         await blacklist.add(decoded.jti, expiresAt, reason);
         logger.info(`🚫 토큰 블랙리스트 추가: ${decoded.jti.substring(0, 8)}...`);
         return true;
     } catch (error) {
         logger.error('토큰 블랙리스트 추가 실패:', error);
         return false;
     }
}

/**
 * Authorization 헤더에서 토큰 추출
 */
export function extractToken(authHeader?: string): string | null {
    if (!authHeader) return null;

    // "Bearer <token>" 형식
    if (authHeader.startsWith('Bearer ')) {
        return authHeader.slice(7);
    }

    return authHeader;
}

// (hasPermission 역할 계층 체크는 유일 소비자 requireRole 제거와 함께 삭제 — 2026-08-22)

/**
 * 관리자 여부 확인
 */
export function isAdmin(role: UserRole): boolean {
    return isAdminRole(role);
}

/**
 * 토큰을 httpOnly 쿠키에 설정
 * 🔒 Phase 2: 액세스 토큰 쿠키 (15분 만료)
 */
export function setTokenCookie(res: Response, token: string): void {
    res.cookie(AUTH_COOKIES.ACCESS, token, {
        httpOnly: true,
        secure: resolveCookieSecure(res),
        sameSite: 'lax',
        maxAge: AUTH_CONFIG.ACCESS_TOKEN_MAX_AGE_MS, // 15분 (액세스 토큰 수명과 일치)
        path: '/'
    });
}

/** 리프레시 쿠키 경로 — /api/auth 아래(refresh·logout 등 인증 라우트)에서만 전송 */
const REFRESH_COOKIE_PATH = '/api/auth';
/**
 * 구 path 호환, 다음 메이저에서 제거. 예전 경로로 발급된 쿠키가 남아 있으면 /api/auth/refresh 요청에서
 * 긴 path 가 먼저 실려(같은 이름은 첫 값이 읽힌다) 회전된 새 쿠키를 가리므로, 설정·삭제 때 함께 지운다.
 */
const LEGACY_REFRESH_COOKIE_PATH = '/api/auth/refresh';

/**
 * 🔒 Phase 2: 리프레시 토큰을 httpOnly 쿠키에 설정 (7일 만료)
 */
export function setRefreshTokenCookie(res: Response, refreshToken: string): void {
    res.clearCookie(AUTH_COOKIES.REFRESH, { path: LEGACY_REFRESH_COOKIE_PATH }); // 구 path 호환, 다음 메이저에서 제거
    res.cookie(AUTH_COOKIES.REFRESH, refreshToken, {
        httpOnly: true,
        secure: resolveCookieSecure(res),
        sameSite: 'lax',
        maxAge: AUTH_CONFIG.REFRESH_TOKEN_MAX_AGE_MS, // 7일
        path: REFRESH_COOKIE_PATH // refresh·logout 엔드포인트에서만 전송
    });
}

/**
 * 토큰 쿠키 삭제
 * 🔒 Phase 2: 액세스 + 리프레시 쿠키 모두 삭제
 */
export function clearTokenCookie(res: Response): void {
    res.clearCookie(AUTH_COOKIES.ACCESS, { path: '/' });
    res.clearCookie(AUTH_COOKIES.REFRESH, { path: REFRESH_COOKIE_PATH });
    res.clearCookie(AUTH_COOKIES.REFRESH, { path: LEGACY_REFRESH_COOKIE_PATH }); // 구 path 호환, 다음 메이저에서 제거
}
