import type { ApiSuccess } from "@openmake/shared-types";
import { ApiClient } from "./api-client";

const PATH = "/api/users/me/preferences";

export interface MyPreferences {
  preferences: Record<string, unknown>;
  roleModelFallback?: { default: string; orgMin: string | null };
}

let inFlight: { userId: string; answer: Promise<MyPreferences | null> } | null = null;

/**
 * 내 앱 설정을 읽는다 — 화면을 열면 로그인 확인(lib/auth-sync)과 설정 화면의 여러 칸이 한꺼번에 묻는다.
 * 같은 사람의 요청이 가는 중이면 그 답을 함께 쓴다. 답이 온 뒤에는 담아 두지 않는다(다음에 열면 새로 읽는다).
 */
export function readMyPreferences(userId: string): Promise<MyPreferences | null> {
  if (inFlight?.userId === userId) return inFlight.answer;
  const answer = ApiClient.get<ApiSuccess<MyPreferences>>(PATH).then((res) => res?.data ?? null);
  const current = { userId, answer };
  inFlight = current;
  const done = () => { if (inFlight === current) inFlight = null; };
  answer.then(done, done);
  return answer;
}

/** 내 앱 설정의 일부를 저장한다 — 저장하기 전이나 저장하는 동안 떠난 읽기는 옛 값을 가져올 수 있어 더 나눠 쓰지 않는다 */
export async function saveMyPreferences(patch: Record<string, unknown>): Promise<void> {
  inFlight = null;
  try {
    await ApiClient.put(PATH, patch);
  } finally {
    inFlight = null;
  }
}
