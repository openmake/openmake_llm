/**
 * OAuth 로그인이 어느 주소의 계정으로 들어갈지 고른다.
 *
 * 계정은 이메일로 찾으므로, 같은 사람에게 제공자가 다른 주소를 주면 쓰던 계정이 아니라 빈 새 계정이 열린다. 그래서 그 사람의 것으로
 * 확인된 주소가 둘이면 이미 계정이 있는 쪽을 쓴다. 후보는 제공자가 확인한 주소와 제공자의 회원번호로 만든 주소뿐이다 — 확인되지 않은
 * 주소는 계정이 있어도 쓰지 않는다(남의 주소를 걸어 그 계정에 들어가는 길).
 *
 * @module controllers/auth-oauth-identity
 */
import type { GitHubEmail, GitHubUser, KakaoUserInfo } from '../auth/types';
import { APP_USER_AGENT } from '../config/constants';
import { GITHUB_API } from '../config/external-services';
import { getUserManager } from '../data/user-manager';

const hasAccount = async (email: string): Promise<boolean> => !!(await getUserManager().getUserByEmail(email));

/**
 * 확인된 기본 이메일을 쓴다. 다만 공개 프로필 이메일도 확인된 주소이고 그 주소의 계정이 이미 있으면 그쪽이다 — 2026-12-24 전에는 공개
 * 이메일을 먼저 써서, 그때 만든 계정이 거기에 있다. 공개 이메일(GET /user)은 확인 여부를 알려 주지 않아 목록과 견준다(보안 점검 G-5).
 * @returns 쓸 이메일 — 확인된 기본 이메일도, 쓰던 계정의 확인된 공개 이메일도 없으면 undefined
 */
export async function githubLoginEmail(accessToken: string): Promise<string | undefined> {
    const get = async (url: string): Promise<unknown> =>
        (await fetch(url, { headers: { Authorization: `Bearer ${accessToken}`, 'User-Agent': APP_USER_AGENT } })).json();

    const emails = await get(GITHUB_API.USER_EMAILS) as GitHubEmail[] | { message?: string };
    const verified = Array.isArray(emails) ? emails.filter((e) => e.verified) : [];
    const others = verified.filter((e) => !e.primary);
    if (others.length > 0) {
        const profile = await get(GITHUB_API.USER_INFO) as GitHubUser;
        // 조회가 거절되면 새 계정을 만들지 않고 로그인을 실패시킨다 — 다시 시도하면 쓰던 계정으로 들어간다
        if (!profile.id) throw new Error('GitHub 사용자 정보를 가져올 수 없습니다');
        const published = others.find((e) => e.email.toLowerCase() === profile.email?.toLowerCase());
        if (published && await hasAccount(published.email)) return published.email;
    }
    return verified.find((e) => e.primary)?.email;
}

/**
 * 카카오가 유효(is_email_valid)하고 인증(is_email_verified)했다고 한 이메일만 다른 제공자의 계정과 합치는 데 쓴다. 아니면 회원번호로 만든
 * 주소의 계정으로 격리한다 — 남의 이메일을 미인증 상태로 걸어 그 계정에 들어가는 것을 막는다. 회원번호는 '사용자 아이디 고정'(기본 ON)이라 안정적이다.
 * 격리된 계정을 쓰던 사람이 나중에 이메일을 인증해도, 그 이메일의 계정이 없으면 쓰던 계정을 그대로 쓴다.
 */
export async function kakaoLoginEmail(user: KakaoUserInfo): Promise<string> {
    if (!user.id) throw new Error('카카오 사용자 정보를 가져올 수 없습니다');
    const isolated = `kakao_${user.id}@kakao.local`;
    const account = user.kakao_account;
    if (!account?.email || account.is_email_valid !== true || account.is_email_verified !== true) return isolated;
    if (!(await hasAccount(account.email)) && await hasAccount(isolated)) return isolated;
    return account.email;
}
