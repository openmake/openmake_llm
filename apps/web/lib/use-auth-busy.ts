import { useAppStore } from "./store";

/**
 * 요청이 많아(429) 서버가 누구인지 답하지 않았다 — 손님인지 로그인한 사람인지 아직 모른다. 서버가 알려 준 시간 뒤에 다시 묻는다(lib/auth-sync).
 * 손님이라고 말하거나 권한이 없다고 말하는 자리가 본다. 이미 누구인지 아는 화면에서는 참이 되지 않는다.
 */
export function useAuthBusy(): boolean {
  return useAppStore((s) => s.authBusy && !s.auth.currentUser);
}
