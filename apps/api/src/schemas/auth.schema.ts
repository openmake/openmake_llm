/**
 * ============================================================
 * Auth Schema - 인증 요청 Zod 검증 스키마
 * ============================================================
 *
 * 로그인, 회원가입, 비밀번호 변경 요청의 유효성을 검증하는
 * Zod 스키마와 추론된 TypeScript 타입을 정의합니다.
 *
 * @module schemas/auth.schema
 */
import { z } from 'zod';
import { secureTextSchema } from './security.schema';
import { SCHEMA_LIMITS } from '../config/http-data-limits';

const { auth: AU } = SCHEMA_LIMITS;

/**
 * 로그인 요청 스키마
 * @property {string} email - 이메일 주소 (유효한 이메일 형식, 필수)
 * @property {string} password - 비밀번호 (1자 이상, 필수)
 */
export const loginSchema = z.object({
    email: z.string().trim().email('유효한 이메일 주소를 입력하세요'),
    password: z.string().min(1, '비밀번호를 입력하세요'),
    // 모바일(iOS) 신호: true 면 refresh token 을 쿠키 대신 응답 body 로 반환 (축 2 — 앱은 Keychain 저장)
    returnRefreshToken: z.boolean().optional()
});

/**
 * 회원가입 요청 스키마
 * @property {string} username - 사용자명 (3~50자, 필수)
 * @property {string} email - 이메일 주소 (유효한 이메일 형식, 필수)
 * @property {string} password - 비밀번호 (8자 이상, 필수)
 * (role 은 클라이언트가 지정 불가 — 서버가 ADMIN_EMAILS allowlist 로만 결정)
 */
export const registerSchema = z.object({
    username: secureTextSchema({ minLength: 3, maxLength: 50, fieldName: '사용자명', allowNewLines: false }),
    email: z.string().trim().email('유효한 이메일 주소를 입력하세요'),
    password: z.string().min(AU.PASSWORD_MIN, '새 비밀번호는 8자 이상이어야 합니다'),
    // 보안: role 은 클라이언트가 지정할 수 없다 (권한 상승 방지). 서버가 ADMIN_EMAILS allowlist 로만 결정.
    // GDPR Phase A Fix 4 — Article 7 affirmative consent. literal(true) 강제 — false/누락 시 validation fail.
    agreedToTerms: z.literal(true, { message: '이용약관에 동의해야 합니다' }),
    agreedToPrivacy: z.literal(true, { message: '개인정보 처리방침에 동의해야 합니다' }),
    // 동의 시점의 사용자 locale (consent_logs 저장용). 미지정 시 'ko' 폴백.
    consentLocale: z.string().min(AU.CONSENT_LOCALE_MIN).max(AU.CONSENT_LOCALE_MAX).optional().default('ko'),
    // GDPR Phase D — 14세 미만 셀프 동의 흐름. 필수.
    // 달력에 없는 날짜(2020-99-99)는 나이를 셀 수 없어 연령 확인을 지나쳐 버린다 — 여기서 거절한다.
    birthDate: z.iso.date('생년월일은 실제 날짜를 YYYY-MM-DD 형식으로 입력해야 합니다')
        .refine((date) => date >= '1900-01-01', '생년월일을 다시 확인해 주세요'),
    // 14세 미만 시 server-side enforce — locale 별 임계값 미달 시 필수.
    guardianEmail: z.string().email().optional(),
});

/** 소셜 첫 가입 확인 — 이메일은 받지 않는다(제공자가 확인해 서버가 맡아 둔 값을 쓴다) */
export const oauthSignupSchema = registerSchema.pick({ agreedToTerms: true, agreedToPrivacy: true, consentLocale: true, birthDate: true }).extend({
    /** 화면이 읽은 가입(GET 의 `id`) — 다른 창에서 새로 시작한 가입을 이 화면의 동의로 마치지 않게 */
    id: z.string().min(1).max(64),
});
export type OAuthSignupInput = z.infer<typeof oauthSignupSchema>;

/**
 * 모바일 exchange code 교환 요청 스키마 (iOS 축 2)
 * @property {string} code - OAuth 콜백이 발급한 일회성 hex 코드 (32B → 64자)
 */
export const mobileExchangeSchema = z.object({
    code: z.string().regex(/^[0-9a-f]{64}$/, '유효하지 않은 코드 형식입니다')
});

/**
 * 비밀번호 변경 요청 스키마
 * @property {string} [currentPassword] - 현재 비밀번호 (1자 이상). 없으면 방금 끝난 소셜 로그인으로 본인을 확인한다(auth/reauth)
 * @property {string} newPassword - 새 비밀번호 (8자 이상, 필수)
 */
export const changePasswordSchema = z.object({
    currentPassword: z.string().min(1, '현재 비밀번호를 입력하세요').optional(),
    newPassword: z.string().min(AU.PASSWORD_MIN, '새 비밀번호는 8자 이상이어야 합니다')
});

