/**
 * 거절 표지 → "거절됨 · 사유" 문구(chat.toolCards.*) — 채팅 도구 카드와 작업 화면(스텝 줄·채팅 안 작업 카드)이 함께 쓴다.
 *
 * 거절 표지는 서버가 거절한 자리에서 실어 보낸 구조다(결과 글로 되짚지 않는다). 채팅 도구 카드 요약(mcp_tool_result.summary)과
 * 작업 스텝(agent_task_steps.denial · agent_task_progress.step.denial)이 같은 이름을 쓴다 — 둘 중 하나만 실린다:
 * deniedReason(승인을 받지 못한 사유) · deniedPolicy(도구 실행 안에서 정책이나 서킷이 막은 종류).
 *
 * 머리말은 이 모듈이 고른다(deniedHeadKey) — 서킷 차단(deniedPolicy circuit: 같은 도구가 반복 실패해 서버가 잠시 막았다)은 정책 거절이
 * 아니라 잠시 뒤 풀리는 공급자 상태라 "거절됨"이 아니라 "일시 차단"이다. 색·data-step-status(denied)는 거절과 같다(warn).
 *
 * 서킷 차단에는 남은 시간이 붙는다 — "일시 차단 · 반복 실패로 잠시 막음 · 약 5분 뒤 다시". 서버가 보낸 값(deniedRetryAfterMs)은
 * "막힌 순간의" 남은 시간이라, 화면은 기준 시각(since)부터 흐른 만큼 빼서 지금 기준으로 다시 셈한다(retryRemainingMs):
 * - 기준 시각: 채팅 도구 카드는 결과를 받은 시각(이 브라우저 시계), 작업 스텝은 서버가 스텝을 기록한 시각(created_at),
 *   진행 알림(채팅 작업 카드 줄)은 서버가 알림을 낸 시각(ts — 없으면 받은 시각). 저장돼 나중에 다시 여는 스텝도 맞게 보인다.
 * - 막힌 순간의 값보다 길게 말하지 않는다(이 브라우저 시계가 서버보다 늦어 기준 시각이 미래로 보여도) — 시계 차이는 짧게 말하는 쪽으로만 샌다.
 * - 이미 지났으면 시간 부분을 빼고 종전 문구 그대로 둔다(반개방 재실패로 다시 막혔을 수 있어 "다시 쓸 수 있음"이라 단정하지 않는다).
 * - 1분 이내면 "1분 이내 다시", 그 밖은 분 단위 올림 "약 N분 뒤 다시". 값이나 기준 시각을 모르면(옛 서버·옛 스텝) 종전 문구 그대로.
 * "지금"은 렌더 중 Date.now() 를 부르지 않고 useRetryNow 가 쥔다 — 문구가 바뀌는 순간(분 경계·만료)에만 다시 읽는다(초를 세지 않는다).
 */
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import type { ApprovalRejectReason, ToolPolicyDenialKind } from "@openmake/shared-types";

/** 거절 표지 — 도구 카드 요약과 작업 스텝의 같은 이름 칸(어느 쪽도 없으면 거절이 아니다) */
export interface DenialMark {
  deniedReason?: ApprovalRejectReason;
  deniedPolicy?: ToolPolicyDenialKind;
  /** 서킷 차단에만 — 막힌 순간 기준 차단이 풀릴 때까지 남은 ms(서버가 실은 값). 없으면 남은 시간을 보이지 않는다 */
  deniedRetryAfterMs?: number;
}

/** 남은 시간을 셈하는 시계 — since: 기준 시각(epoch ms, 위 머리 주석의 규칙), now: 지금(useRetryNow) */
export interface RetryClock {
  since?: number;
  now: number;
}

/** 남은 시간 표시 단위(1분) */
const MINUTE_MS = 60_000;

/**
 * 거절 사유 → 문구 키(chat.toolCards.*). 무응답(timeout)과 미룸(parked)은 같은 문구 — 모델에게 가는 거절 글과 같은 묶음(prompts/chat-approval).
 * 중단(abort)은 서버가 거절로 보내지 않는다(사유 문구 없음).
 */
export const DENIED_REASON_KEYS: Record<ApprovalRejectReason, string | null> = {
  user: "deniedUser",
  timeout: "deniedTimeout",
  parked: "deniedTimeout",
  unattended: "deniedNoChannel",
  policy_floor: "deniedPolicy",
  abort: null,
};

/** 도구 실행 안 정책 거절·서킷 차단의 종류 → 문구 키(chat.toolCards.*) — 서버가 거절한 자리에서 실어 보낸 종류다. */
export const DENIED_POLICY_KEYS: Record<ToolPolicyDenialKind, string> = {
  role: "deniedRole",
  hook: "deniedHook",
  egress: "deniedEgress",
  args: "deniedArgs",
  ssrf: "deniedSsrf",
  circuit: "deniedCircuit",
};

/** PURE: 거절 표지 → 사유 문구 키 — 사유를 모르면(모르는 값·사유 없는 거절) null 이라 머리말만 보인다. */
export function deniedReasonKey(mark: DenialMark): string | null {
  if (mark.deniedReason) return DENIED_REASON_KEYS[mark.deniedReason] ?? null;
  if (mark.deniedPolicy) return DENIED_POLICY_KEYS[mark.deniedPolicy] ?? null;
  return null;
}

/**
 * PURE: 거절 표지 → 머리말 문구 키 — 서킷 차단이면 "일시 차단"(tempBlocked), 그 밖(승인 거절·정책 거절·모르는 값)은 "거절됨"(denied).
 * 승인 거절 사유가 함께 오면(서버는 싣지 않는다) 승인 거절이 앞선다 — 사유 키(deniedReasonKey)와 같은 순서.
 */
export function deniedHeadKey(mark: DenialMark): "denied" | "tempBlocked" {
  return !mark.deniedReason && mark.deniedPolicy === "circuit" ? "tempBlocked" : "denied";
}

/**
 * PURE: 서킷 차단이 풀리는 시각(epoch ms) = 기준 시각 + 막힌 순간의 남은 ms. 서킷 차단("일시 차단" 머리말)이 아니거나
 * 값·기준 시각을 모르면(옛 서버·옛 스텝, 숫자가 아님·음수) null.
 */
export function retryAtOf(mark: DenialMark, since: number | undefined): number | null {
  const ms = mark.deniedRetryAfterMs;
  if (deniedHeadKey(mark) !== "tempBlocked") return null;
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
  if (typeof since !== "number" || !Number.isFinite(since)) return null;
  return since + ms;
}

/**
 * PURE: 지금 기준 남은 ms — 없거나 이미 지났으면 null. 막힌 순간의 값보다 길게 말하지 않는다
 * (기준 시각이 지금보다 뒤로 보여도 — 이 브라우저 시계가 서버보다 늦을 때).
 */
export function retryRemainingMs(mark: DenialMark, since: number | undefined, now: number): number | null {
  const at = retryAtOf(mark, since);
  if (at === null) return null;
  const left = Math.min(mark.deniedRetryAfterMs as number, at - now);
  return left > 0 ? left : null;
}

/** PURE: 남은 ms → 문구 키 — 1분 이내면 "1분 이내 다시"(retryWithinMinute), 그 밖은 분 단위 올림 "약 N분 뒤 다시"(retryInMinutes). */
export function retryPhrase(leftMs: number): { key: "retryWithinMinute" } | { key: "retryInMinutes"; minutes: number } {
  return leftMs <= MINUTE_MS ? { key: "retryWithinMinute" } : { key: "retryInMinutes", minutes: Math.ceil(leftMs / MINUTE_MS) };
}

/**
 * PURE: 남은 시간 문구가 다음에 바뀌기까지의 ms — 풀리는 시각들 가운데 가장 가까운 분 경계(N분 → N-1분, 2분 → 1분 이내) 또는 만료(시간 부분이 빠짐).
 * 지나지 않은 시각이 없으면 null(다시 읽을 까닭이 없다).
 */
export function nextRetryTickMs(retryAts: readonly number[], now: number): number | null {
  let next: number | null = null;
  for (const at of retryAts) {
    const left = at - now;
    if (!(left > 0)) continue;
    const delay = ((left - 1) % MINUTE_MS) + 1;
    if (next === null || delay < next) next = delay;
  }
  return next;
}

/**
 * 남은 시간 문구의 "지금"(epoch ms) — 렌더 중 Date.now() 를 부르지 않는다(react purity). 풀리는 시각(retryAtOf)이 바뀌면 지금을 다시 읽고,
 * 그 뒤로는 문구가 바뀌는 순간(nextRetryTickMs — 분 경계·만료)에만 다시 읽는다. 보일 남은 시간이 없으면 타이머도 없다.
 */
export function useRetryNow(retryAts: readonly (number | null)[]): number {
  const [now, setNow] = useState(() => Date.now());
  const key = retryAts.filter((at): at is number => at !== null).join(",");
  useEffect(() => {
    if (!key) return;
    const ats = key.split(",").map(Number);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = (): void => {
      const t = Date.now();
      setNow(t);
      const delay = nextRetryTickMs(ats, t);
      if (delay !== null) timer = setTimeout(tick, delay);
    };
    tick();
    return () => clearTimeout(timer);
  }, [key]);
  return now;
}

/**
 * "거절됨 · 사유"(서킷 차단은 "일시 차단 · 사유", 사유를 모르면 머리말만) 문구를 만드는 함수 — chat.toolCards 묶음을 읽는다.
 * 시계(clock)를 주면 서킷 차단에 지금 기준 남은 시간("· 약 N분 뒤 다시" / "· 1분 이내 다시")을 붙인다 — 값이 없거나 지났으면 붙이지 않는다.
 */
export function useDeniedLabel(): (mark: DenialMark, clock?: RetryClock) => string {
  const t = useTranslations("chat.toolCards");
  return (mark, clock) => {
    const parts = [t(deniedHeadKey(mark))];
    const key = deniedReasonKey(mark);
    if (key) parts.push(t(key));
    const left = clock ? retryRemainingMs(mark, clock.since, clock.now) : null;
    if (left !== null) {
      const phrase = retryPhrase(left);
      parts.push(phrase.key === "retryInMinutes" ? t(phrase.key, { minutes: phrase.minutes }) : t(phrase.key));
    }
    return parts.join(" · ");
  };
}
