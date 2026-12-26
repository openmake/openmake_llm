/**
 * 제공자의 응답에서 로그인한 사람을 읽는다 — 제공자의 사용자 번호(subject)와, 그 번호로 로그인한 적이 없을 때 계정을 찾을 이메일.
 *
 * 처음 온 신원은 이메일로 계정을 찾으므로(AuthService.findOrCreateOAuthUser), 같은 사람에게 제공자가 다른 주소를 주면 쓰던 계정이 아니라
 * 빈 새 계정이 열린다. 그래서 그 사람의 것으로 확인된 주소가 둘이면 이미 계정이 있는 쪽을 쓴다. 후보는 제공자가 확인한 주소와 제공자의
 * 회원번호로 만든 주소뿐이다 — 확인되지 않은 주소는 계정이 있어도 쓰지 않는다(남의 주소를 걸어 그 계정에 들어가는 길).
 *
 * @module controllers/auth-oauth-identity
 */
import type { GitHubEmail, GitHubUser, GoogleUserInfo, KakaoUserInfo } from '../auth/types';
import { APP_USER_AGENT } from '../config/constants';
import { GITHUB_API } from '../config/external-services';
import { OAuthIdentityConflictError } from '../data/oauth-identities';
import { getUserManager } from '../data/user-manager';

export interface OAuthIdentity {
    /** 제공자의 사용자 번호 — 이메일과 달리 바뀌지 않는다 */
    subject: string;
    /** 제공자가 확인한 이메일(카카오는 회원번호로 만든 주소일 수 있다) */
    email: string;
}

const KAKAO_ISOLATED_DOMAIN = '@kakao.local';

/** 카카오 회원번호로 만든 주소인가 — 사용자가 모르는 값이다 */
export const isKakaoIsolatedEmail = (email: string): boolean => email.endsWith(KAKAO_ISOLATED_DOMAIN);

const hasAccount = async (email: string): Promise<boolean> => !!(await getUserManager().getUserByEmail(email));

/** 번호가 없으면 이메일만으로 계정을 고르지 않고 로그인을 실패시킨다 */
function subjectOf(id: string | number | undefined, provider: string): string {
    if (!id) throw new Error(`${provider} 사용자 정보를 가져올 수 없습니다`);
    return String(id);
}

/**
 * 계정 병합은 이메일 소유권을 신뢰하는 행위 — Google 이 검증됐다고 명시한(true) 이메일만 받는다(카카오와 같은 기준).
 * v2 userinfo 의 필드는 id·verified_email 이고 OIDC 는 sub·email_verified 다 — email_verified 만 보면 미검증 표시를 놓친다(보안 점검 A1-1).
 */
export function googleIdentity(user: GoogleUserInfo): OAuthIdentity {
    if (!user.email) throw new Error('이메일 정보를 가져올 수 없습니다');
    if ((user.verified_email ?? user.email_verified) !== true) throw new Error('이메일이 인증되지 않았습니다');
    return { subject: subjectOf(user.id ?? user.sub, 'Google'), email: user.email };
}

/**
 * 확인된 기본 이메일을 쓴다. 다만 공개 프로필 이메일도 확인된 주소이고 그 주소의 계정이 이미 있으면 그쪽이다 — 2026-12-24 전에는 공개
 * 이메일을 먼저 써서, 그때 만든 계정이 거기에 있다. 공개 이메일(GET /user)은 확인 여부를 알려 주지 않아 목록과 견준다(보안 점검 G-5).
 * @returns 확인된 기본 이메일도, 쓰던 계정의 확인된 공개 이메일도 없으면 undefined
 */
export async function githubIdentity(accessToken: string): Promise<OAuthIdentity | undefined> {
    const get = async (url: string): Promise<unknown> =>
        (await fetch(url, { headers: { Authorization: `Bearer ${accessToken}`, 'User-Agent': APP_USER_AGENT } })).json();

    const emails = await get(GITHUB_API.USER_EMAILS) as GitHubEmail[] | { message?: string };
    const verified = Array.isArray(emails) ? emails.filter((e) => e.verified) : [];
    if (verified.length === 0) return undefined;

    // 조회가 거절되면 새 계정을 만들지 않고 로그인을 실패시킨다 — 다시 시도하면 쓰던 계정으로 들어간다
    const profile = await get(GITHUB_API.USER_INFO) as GitHubUser;
    const subject = subjectOf(profile.id, 'GitHub');
    const published = verified.find((e) => !e.primary && e.email.toLowerCase() === profile.email?.toLowerCase());
    const email = published && await hasAccount(published.email) ? published.email : verified.find((e) => e.primary)?.email;
    return email ? { subject, email } : undefined;
}

/**
 * 카카오가 유효(is_email_valid)하고 인증(is_email_verified)했다고 한 이메일만 다른 제공자의 계정과 합치는 데 쓴다. 아니면 회원번호로 만든
 * 주소의 계정으로 격리한다 — 남의 이메일을 미인증 상태로 걸어 그 계정에 들어가는 것을 막는다. 회원번호는 '사용자 아이디 고정'(기본 ON)이라 안정적이다.
 * 격리된 계정을 쓰던 사람이 나중에 이메일을 인증해도, 그 이메일의 계정이 없으면 쓰던 계정을 그대로 쓴다.
 */
export async function kakaoIdentity(user: KakaoUserInfo): Promise<OAuthIdentity> {
    const subject = subjectOf(user.id, '카카오');
    const isolated = { subject, email: `kakao_${subject}${KAKAO_ISOLATED_DOMAIN}` };
    const account = user.kakao_account;
    if (!account?.email || account.is_email_valid !== true || account.is_email_verified !== true) return isolated;
    if (!(await hasAccount(account.email)) && await hasAccount(isolated.email)) return isolated;
    return { subject, email: account.email };
}

/** 로그인 화면으로 돌아갈 때의 이유(?error=) — 다시 시도해도 풀리지 않는 거절은 따로 알린다 */
export function loginErrorCode(error: unknown): 'account_conflict' | 'oauth_failed' {
    return error instanceof OAuthIdentityConflictError ? 'account_conflict' : 'oauth_failed';
}
