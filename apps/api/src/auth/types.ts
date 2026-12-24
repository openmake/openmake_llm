/**
 * ============================================================
 * Auth Types - 인증 관련 타입 정의
 * ============================================================
 *
 * JWT 페이로드, OAuth 응답, 소셜 로그인 사용자 정보 등
 * 인증 시스템 전반에서 사용되는 타입을 정의합니다.
 *
 * @module auth/types
 * @description
 * - JWTPayload: 액세스/리프레시 토큰 페이로드
 * - OAuthTokenResponse: OAuth 토큰 교환 응답
 * - GoogleUserInfo / GitHubUser / GitHubEmail: 소셜 로그인 사용자 정보
 */

import { UserRole } from '../data/user-manager';

/**
 * JWT 토큰 페이로드 인터페이스
 * jwt.sign()으로 서명되어 토큰에 포함되는 데이터
 * @interface JWTPayload
 */
export interface JWTPayload {
    /** 사용자 고유 식별자 */
    userId: string;
    /** 사용자 이메일 */
    email: string;
    /** 사용자 역할 (admin/user/guest) */
    role: UserRole;
    /** 토큰 타입 ('access' | 'refresh', 레거시 토큰은 미설정) */
    type?: 'access' | 'refresh';
    /** 토큰 발급 시각 (jwt 자동 생성, epoch seconds) */
    iat?: number;
    /** 토큰 만료 시각 (epoch seconds) */
    exp?: number;
    /** JWT ID - 블랙리스트 지원용 고유 식별자 */
    jti?: string;
    /** OAuth 로그인을 마친 시각(epoch seconds) — 콜백이 직접 발급한 access 토큰에만 있다. refresh 로 갱신하면 사라진다(auth/reauth) */
    oauth_at?: number;
}

// Auth request/response types -> services/AuthService.ts (RegisterRequest, LoginRequest, AuthResult)

/**
 * OAuth 토큰 교환 응답 인터페이스
 * Google/GitHub OAuth 프로바이더로부터 받는 토큰 정보
 * @interface OAuthTokenResponse
 */
export interface OAuthTokenResponse {
    /** OAuth 액세스 토큰 */
    access_token: string;
    /** 토큰 타입 (보통 'Bearer') */
    token_type?: string;
    /** 허용된 스코프 */
    scope?: string;
    /** 리프레시 토큰 (Google만 제공) */
    refresh_token?: string;
    /** 토큰 만료 시간 (초) */
    expires_in?: number;
}

/**
 * Google OAuth 사용자 정보
 * Google userinfo API 응답
 * @interface GoogleUserInfo
 */
export interface GoogleUserInfo {
    /** Google 사용자 고유 ID — v2 userinfo(GOOGLE_OAUTH.USERINFO_URL)가 주는 이름 */
    id?: string;
    /** Google 사용자 고유 ID — OIDC(v3 userinfo·id_token)의 이름, 값은 같다 */
    sub?: string;
    /** 이메일 주소 */
    email: string;
    /** 표시 이름 */
    name?: string;
    /** 프로필 사진 URL */
    picture?: string;
    /** 이메일 인증 여부 — v2 userinfo(GOOGLE_OAUTH.USERINFO_URL)가 주는 이름 */
    verified_email?: boolean;
    /** 이메일 인증 여부 — OIDC(v3 userinfo·id_token)의 이름 */
    email_verified?: boolean;
}

/**
 * Kakao OAuth 사용자 정보
 * Kakao /v2/user/me API 응답 (필요한 필드만)
 * @interface KakaoUserInfo
 * @see https://developers.kakao.com/docs/ko/kakaologin/rest-api#req-user-info
 */
export interface KakaoUserInfo {
    /** 카카오 회원번호 */
    id: number;
    /** 카카오계정 정보 (이메일은 선택 동의라 없을 수 있음) */
    kakao_account?: {
        /** 카카오계정 이메일 (동의 시에만 제공) */
        email?: string;
        /** 이메일 유효 여부 */
        is_email_valid?: boolean;
        /** 이메일 인증 여부 */
        is_email_verified?: boolean;
        /** 프로필 정보 */
        profile?: {
            /** 닉네임 */
            nickname?: string;
            /** 프로필 사진 URL */
            profile_image_url?: string;
        };
    };
}

/**
 * GitHub 사용자 정보
 * GitHub user API 응답 — 계정을 고르는 데 쓰는 값만
 * @interface GitHubUser
 */
export interface GitHubUser {
    /** GitHub 사용자 숫자 ID — 조회가 거절되면 없다 */
    id?: number;
    /** 공개 프로필 이메일(비공개면 null) — 확인 여부는 알려 주지 않는다 */
    email?: string | null;
}

/**
 * GitHub 이메일 정보
 * GitHub user/emails API 응답 항목
 * @interface GitHubEmail
 */
export interface GitHubEmail {
    /** 이메일 주소 */
    email: string;
    /** 기본 이메일 여부 */
    primary: boolean;
    /** 이메일 인증 여부 */
    verified: boolean;
    /** 이메일 공개 설정 */
    visibility?: string | null;
}
