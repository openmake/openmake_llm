/**
 * @module lib/agent-task-chat-reroute
 * @description 문구를 보고 자동 위임한 에이전트 작업을 "채팅으로 다시 보내기"(2026-12-06).
 *
 * 컴포저는 "조사해서 보고서로"(lib/report-task-intent)·첨부 + 파일 가공(lib/file-task-intent) 문장을
 * 토글 없이 에이전트 작업으로 보낸다. 채팅으로 보낸 문서 파일 제작 요청은 서버가 맡기기도 한다(autoDelegated: document).
 * 그 카드(AgentTaskState.autoDelegated)의 버튼을 누르면:
 *  1. 끝나지 않은 작업(대기·실행 중·승인 대기·주차)은 먼저 취소한다 — 취소하지 못하면 채팅으로 보내지 않는다(둘이 함께 돌지 않게).
 *     실패·취소로 끝난 작업은 취소 없이 보낸다. 완료된 작업엔 버튼을 그리지 않는다(결과가 있는 카드를 지우지 않게).
 *  2. 그 작업의 사용자 말풍선과 카드(서버가 맡겼으면 그 사이의 "맡겼다" 는 답변도 — 남기면 서버가 이미 맡긴 턴으로 읽는다)를 걷고
 *     같은 문장(첨부가 있었으면 같은 첨부)을 sendChat 으로 보낸다 — sendChat 이
 *     말풍선을 다시 붙이므로 하나만 남는다. 컴포저 submit() 의 자동 위임 판정을 거치지 않아 다시 위임되지 않는다.
 *  3. 보내지 못하면(소켓이 열려 있지 않음 등) 걷은 말풍선·카드를 되돌리고 카드가 까닭을 보인다(작업은 이미 취소됐으니 다시 누르면 바로 보낸다).
 * 소켓은 Composer 만 가지므로 처리는 Composer 가 부르고(store.chatReroute 요청), 카드(MessageList)는 요청·상태만 본다.
 */
import { ApiClient } from "./api-client";
import { useAppStore, type ChatRerouteState } from "./store";

type ChatHistory = ReturnType<typeof useAppStore.getState>["chatHistory"];
type ChatMessage = ChatHistory[number];
type RerouteAttachments = NonNullable<ChatMessage["rerouteAttachments"]>;

/** 다시 보내기 전에 취소할 상태 — 취소 API(agent-task-cancel.routes)가 받는 것과 같다. paused 는 승인 대기·주차를 포함한다. */
const CANCEL_BEFORE_REROUTE: ReadonlySet<string> = new Set(["pending", "queued", "running", "paused"]);
/** 버튼을 그리지 않는 상태 — 결과가 있는 카드를 채팅 답변으로 바꾸지 않는다. */
const NO_REROUTE: ReadonlySet<string> = new Set(["completed"]);

/** 이 상태의 자동 위임 카드에 "채팅으로 다시 보내기" 를 그리는가. */
export const canRerouteToChat = (status: string): boolean => !NO_REROUTE.has(status);
/** 다시 보내기 전에 작업을 취소해야 하는가. */
export const needsCancelBeforeReroute = (status: string): boolean => CANCEL_BEFORE_REROUTE.has(status);
/** 다른 카드의 다시 보내기가 진행 중인가 — 한 번에 하나만(진행 상태가 하나라 겹치면 서로의 결과를 덮는다). */
export const isRerouteBusy = (r: ChatRerouteState | null): boolean => r?.phase === "requested" || r?.phase === "working";

/* ── 작업 시작(execute) 추적 ──
 * 카드는 작업을 만든 직후(execute 요청 전) 붙는다. 그 사이에 취소하면 뒤늦게 도착한 execute 가 취소된 작업을
 * 처음부터 다시 돌린다(실패·취소 작업의 재실행을 지원) — 취소 전에 시작 요청이 끝나기를 기다린다. */
const starting = new Map<string, Promise<unknown>>();

/** startAgentTask 가 execute 요청을 걸 때 부른다. */
export function trackAgentTaskStart(taskId: string, started: Promise<unknown>): void {
  starting.set(taskId, started);
  const done = () => { if (starting.get(taskId) === started) starting.delete(taskId); };
  started.then(done, done);
}

/** 그 작업의 시작 요청이 끝나면(성공·실패 모두) 풀린다. 진행 중인 요청이 없으면 바로. */
export function agentTaskStartSettled(taskId: string): Promise<void> {
  const p = starting.get(taskId);
  return p ? p.then(() => undefined, () => undefined) : Promise.resolve();
}

/** 채팅으로 보낸다 — Composer 의 sendChat(보냈으면 true). */
export type RerouteSend = (message: string, images: string[] | undefined, files: RerouteAttachments["files"]) => boolean;

export type RerouteOutcome = "sent" | "cancel_failed" | "send_failed" | "gone";

const isRerouteCard = (taskId: string) => (m: ChatMessage) => m.taskId === taskId && !!m.agentTask?.autoDelegated;

/** 카드가 요청한 다시 보내기를 처리한다(Composer 가 store.chatReroute 의 requested 를 보고 부른다). */
export async function rerouteTaskToChat(taskId: string, send: RerouteSend): Promise<RerouteOutcome> {
  const store = useAppStore.getState;
  const epoch = store().chatEpoch;
  const findCard = () => store().chatHistory.find(isRerouteCard(taskId));
  // 진행 상태는 이 작업의 것일 때만 바꾼다 — 대화를 지웠다면 clearChat 이 이미 비웠다
  const settle = (next: ChatRerouteState | null) => { if (store().chatReroute?.taskId === taskId) store().setChatReroute(next); };
  // 기다리는 사이 대화를 지웠거나 다른 대화를 열어 카드가 없어졌다
  const gone = () => store().chatEpoch !== epoch || !findCard();

  store().setChatReroute({ taskId, phase: "working" });
  if (!findCard()?.agentTask || !canRerouteToChat(findCard()!.agentTask!.status)) {
    settle(null);
    return "gone";
  }
  await agentTaskStartSettled(taskId);
  if (gone()) { settle(null); return "gone"; }

  if (needsCancelBeforeReroute(findCard()!.agentTask!.status)) {
    try {
      await ApiClient.post(`/api/agent-tasks/${taskId}/cancel`, {});
    } catch {
      if (gone()) { settle(null); return "gone"; }
      settle({ taskId, phase: "failed", failure: "cancel" });
      return "cancel_failed";
    }
    if (gone()) { settle(null); return "gone"; }
    // 카드를 바로 취소로 — 소켓이 끊겨 진행 이벤트가 오지 않아도, 전송에 실패해 다시 누르면 취소 없이 보낸다.
    store().setChatHistory((prev) => prev.map((m) => (isRerouteCard(taskId)(m) && needsCancelBeforeReroute(m.agentTask!.status)
      ? { ...m, approvals: undefined, agentTask: { ...m.agentTask!, status: "cancelled", lastStep: undefined } }
      : m)));
  }

  const before = store().chatHistory;
  const cardIndex = before.findIndex(isRerouteCard(taskId));
  const card = before[cardIndex];
  const goal = card.agentTask!.goal;
  // 그 작업의 사용자 말풍선 — 카드 앞의 가장 가까운 같은 문장(작업을 만드는 동안 다른 메시지가 끼어들 수 있다)
  let userIndex = -1;
  for (let i = cardIndex - 1; i >= 0; i--) {
    if (before[i].role === "user" && before[i].content === goal) { userIndex = i; break; }
  }
  // 서버가 맡긴 작업은 카드가 그 턴의 답변 바로 아래에 열린다 — 사용자 말풍선과 카드 사이가 모두 그 턴의 답변·안내다
  const answered = card.agentTask!.autoDelegated === "document" && userIndex >= 0;
  const without = before.filter((m, i) => i !== cardIndex && i !== userIndex && !(answered && i > userIndex && i < cardIndex && !m.taskId));
  store().setChatHistory(() => without);
  const attachments = card.rerouteAttachments;
  const sent = send(
    goal,
    attachments?.images?.length ? attachments.images : undefined,
    attachments?.files?.length ? attachments.files : undefined,
  );
  if (!sent) {
    // 걷은 말풍선·카드를 되돌린다 — 그 사이 붙은 안내(끊김 등)는 뒤에 남긴다
    store().setChatHistory((prev) => [...before, ...prev.slice(without.length)]);
    settle({ taskId, phase: "failed", failure: "send" });
    return "send_failed";
  }
  settle(null);
  return "sent";
}
