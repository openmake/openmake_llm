"use client";

/**
 * 답을 기다리는 RSI 결정 — 사유 창을 닫거나 화면을 떠나도 보낸 요청은 살아 있다. 끝날 때까지 기억해 같은 것을 다시 정하지 못하게 하고,
 * 서버가 먼저 끝냈을 수 있으므로 그동안 상태를 되풀이해 읽는다. 기억은 react-query 의 진행 중인 mutation 이다(화면이 아니라 client 에 남는다).
 */
import { useEffect, type ComponentProps } from "react";
import { useIsMutating, useMutation, useMutationState, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/primitives";
import { CLIENT_TIMING } from "@/lib/config";
import { DeadlineError } from "@/lib/deadline";
import { rsiKeys } from "@/lib/rsi-admin";

/** 무엇을 정하는가 — 같은 것에 걸린 결정만 서로 막는다 */
export type DecisionTarget = `candidate:${string}` | `rubric:${string}` | `suggestion:${string}` | "kill-switch";

const DECIDE = "rsi-decide";
const keyOf = (target?: DecisionTarget) => (target ? [DECIDE, target] : [DECIDE]);
export const reread = (client: QueryClient) => void client.invalidateQueries({ queryKey: rsiKeys.all });

/** 보낸 결정 — `giveUp` 은 답을 더 기다리지 않고 결과를 모르는 채로 끝낸다 */
interface Sent { reason: string; late: Promise<never>; giveUp: (e: DeadlineError) => void }

/**
 * 결정을 보낸다. 오프라인이라고 붙잡아 두었다가 나중에 보내지 않는다 — 그때는 다른 결정이 되어 있을 수 있다.
 * 기한이 지나면(`useDecisionDeadlines`) 결과를 모르는 채로 끝난다. 요청은 끊지 않는다: 뒤늦게라도 답이 오면 `send` 가 마저 알린다.
 * 후보와 제안은 서버가 지금 상태를 보고 한 번만 받고, 루브릭은 본 상태와 다르면 물린다. 전체 중단은 급할 때 언제나 받아야 해서, 뒤늦게 닿은 앞의 요청이
 * 나중 것을 덮을 수 있다.
 */
export function useDecide(target: DecisionTarget, send: (reason: string) => Promise<void>): (reason: string) => Promise<void> {
  // gcTime — 창이 닫힌 뒤의 기록을 지우려는 타이머는 답이 올 때까지 끝없이 다시 걸린다. 남는 것은 결정마다 몇 글자뿐이다
  const { mutateAsync } = useMutation({ mutationKey: keyOf(target), mutationFn: ({ reason, late }: Sent) => Promise.race([send(reason), late]), networkMode: "always", gcTime: Infinity });
  return (reason) => {
    let giveUp: Sent["giveUp"] = () => {};
    const late = new Promise<never>((_, reject) => { giveUp = reject; });
    return mutateAsync({ reason, late, giveUp });
  };
}

/**
 * RSI 화면에 하나 둔다 — 기한이 지나도록 답이 없는 결정을 끝낸다(알리고 잠금을 푼다). 창을 닫아도 이어서 잰다.
 * 화면을 떠나면 타이머를 치운다: 로그아웃한 뒤나 상태를 볼 수 없는 화면에서 알리지 않는다. 돌아오면 남은 만큼만 더 기다린다.
 */
export function useDecisionDeadlines(): void {
  const sent = useMutationState({
    filters: { mutationKey: keyOf(), status: "pending" },
    select: ({ state }) => ({ at: state.submittedAt, giveUp: (state.variables as Sent).giveUp }),
  });
  useEffect(() => {
    const ms = CLIENT_TIMING.RSI_DECISION_GIVE_UP_MS;
    const timers = sent.map(({ at, giveUp }) => setTimeout(() => giveUp(new DeadlineError(`no response in ${ms}ms`)), Math.max(0, at + ms - Date.now())));
    return () => timers.forEach((timer) => clearTimeout(timer));
  }, [sent]);
}

/** 열릴 때 — 앞서 보낸 결정이 아직 끝나지 않았으면 지금 상태를 다시 읽는다 */
export function useRereadOnOpen(): void {
  const client = useQueryClient();
  useEffect(() => {
    if (client.isMutating({ mutationKey: keyOf() })) reread(client);
  }, [client]);
}

/** 결정을 내리는 화면 — 창이 닫혀 있는데 답이 오지 않은 결정이 있으면 끝날 때까지 상태를 되풀이해 읽는다 */
export function useRereadWhileDeciding(asking: boolean): void {
  const client = useQueryClient();
  const follow = useIsMutating({ mutationKey: keyOf() }) > 0 && !asking;
  useRereadOnOpen();
  useEffect(() => {
    if (!follow) return;
    const timer = setInterval(() => reread(client), CLIENT_TIMING.RSI_RECHECK_MS);
    return () => clearInterval(timer);
  }, [client, follow]);
}

/** 결정을 묻는 단추 — 같은 것에 보낸 결정이 끝나지 않았으면 묻지 않는다. 닫은 창의 초점이 돌아올 자리라 `disabled` 로 끄지 않는다 */
export function DecideButton({ target, onClick, ...rest }: ComponentProps<typeof Button> & { target: DecisionTarget }) {
  const deciding = useIsMutating({ mutationKey: keyOf(target) }) > 0;
  return <Button {...rest} aria-disabled={deciding || undefined} onClick={deciding ? undefined : onClick} />;
}

/** 단추가 막힌 까닭 — 막힌 단추 곁에 둔다. 창이 열려 있는 동안은 창이 알린다 */
export function DecidingNote({ target, asking }: { target: DecisionTarget; asking: boolean }) {
  const t = useTranslations("adminRsi.dialog");
  const deciding = useIsMutating({ mutationKey: keyOf(target) }) > 0;
  return deciding && !asking ? <p role="status" className="mr-auto text-xs text-warn">{t("pending")}</p> : null;
}
