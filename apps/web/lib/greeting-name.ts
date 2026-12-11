/**
 * 인사말("늦은 밤이에요, 민지님")에 부를 이름 — 순수 규칙.
 *
 * 서버의 `/api/auth/me` 는 사람이 읽는 표시 이름 대신 `username` 만 주고(store `currentUser.name` 이 그 값),
 * Google·GitHub·카카오로 처음 로그인해 만들어진 계정은 `username` 이 이메일 주소 그대로다
 * (apps/api `UserManager.createUser` — `username || email`). 그래서 이름 자리에 이메일 전체가 나왔다.
 *
 * 규칙: 이메일 꼴이 아닌 이름이 있으면 그것 → 이름이 없거나 이메일 꼴이면 `@` 앞부분만 → 그것도 없으면 null(이름 없이 인사만).
 * 사이드바 계정 표시처럼 이메일을 보여 주는 게 맞는 자리는 이 함수를 쓰지 않는다.
 */

/** 공백 없는 `앞@뒤` — 앞부분(로컬 파트)을 잡는다. 이름에 `@` 가 들어간 계정을 이메일로 보고 도메인을 드러내지 않는다. */
const EMAIL_LIKE = /^([^\s@]*)@[^\s@]*$/;

export interface GreetingNameSource {
  name?: string | null;
  email?: string | null;
}

/** 이메일 꼴이면 `@` 앞부분(비었으면 null), 아니면 undefined — 호출부가 "이메일 꼴 아님"과 "앞부분이 빈 이메일"을 가른다. */
function emailLocalPart(value: string): string | null | undefined {
  const match = EMAIL_LIKE.exec(value);
  if (!match) return undefined;
  return match[1] || null;
}

export function greetingNameOf(user: GreetingNameSource | null | undefined): string | null {
  if (!user) return null;
  const name = user.name?.trim() ?? "";
  if (name) {
    const local = emailLocalPart(name);
    if (local === undefined) return name;
    if (local) return local;
  }
  const email = user.email?.trim() ?? "";
  if (!email) return null;
  return emailLocalPart(email) ?? null;
}
