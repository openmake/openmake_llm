/**
 * 채팅의 에이전트 작업 카드 상태 — 진행 이벤트(ws agent_task_progress)를 카드에 반영하고, 채팅에서 맡긴 작업의 카드를 연다.
 *
 * 카드가 생기는 길은 둘이다: 웹이 직접 시작한 작업(use-chat-socket startAgentTask)과 서버가 채팅에서 맡긴 작업(system_event
 * agent_task_started). 진행 이벤트는 있는 카드만 고치므로, 서버가 맡긴 작업은 여기서 카드를 먼저 열고 그 사이 놓친 상태를 한 번 읽는다.
 *
 * @module lib/agent-task-progress
 */
import type { AgentTaskIsolation, WsServerEvent } from "@openmake/shared-types";
import { announceAgentTaskChange } from "./agent-task-change";
import { isolationFromEvent, isolationFromTask, isIsolationOnlyUpdate, startTerminalFetch, isLatestTerminalFetch } from "./agent-task-isolation";
import { verificationFromTask, type AgentTaskVerificationExtra } from "./agent-task-verification";
import { ApiClient } from "./api-client";
import { useAppStore, type AgentTaskState, type PendingApproval } from "./store";

type AgentTaskProgressEvent = Extract<WsServerEvent, { type: "agent_task_progress" }>;

/** 서버가 채팅에서 에이전트 작업을 맡겼다는 system_event — apps/api services/chat-service/delegated-turn 과 같은 값 */
export const AGENT_TASK_STARTED_EVENT = "agent_task_started";

/** 이 탭이 방금 채팅으로 보낸 글과 첨부 — 첨부 원본은 웹에만 있어, 다시 보내려면 들고 있어야 한다 */
export interface SentTurn {
  content: string;
  attachments: RerouteAttachments;
}
type RerouteAttachments = NonNullable<ReturnType<typeof useAppStore.getState>["chatHistory"][number]["rerouteAttachments"]>;

export interface StartedAgentTask {
  taskId: string;
  goal: string;
  /** 있으면 서버가 사용자의 글을 그대로 맡긴 작업이다 — 카드에 까닭과 "채팅으로 다시 보내기" 를 그리고, 그때 이 첨부를 다시 보낸다 */
  reroute?: RerouteAttachments;
}

/**
 * 시작 알림의 metadata → 카드에 쓸 값. 작업 id 가 없으면 null.
 * 서버는 모델을 거치지 않고 사용자의 글을 그대로 맡겼을 때만 autoDelegated: "file" 을 싣는다. 이 탭이 보낸 글(sent)과 목표가 같을 때만
 * 다시 보낼 수 있다 — 답변 도중에 새로 고친 탭은 첨부를 모르므로, 버튼을 그리면 첨부가 빠진 채 나간다.
 */
export function startedTaskOf(metadata: Record<string, unknown> | undefined, sent: SentTurn | null): StartedAgentTask | null {
  const taskId = typeof metadata?.taskId === "string" ? metadata.taskId : "";
  if (!taskId) return null;
  const goal = typeof metadata?.goal === "string" ? metadata.goal : "";
  const canReroute = metadata?.autoDelegated === "file" && sent?.content === goal;
  return { taskId, goal, ...(canReroute ? { reroute: sent.attachments } : {}) };
}

/** 맡긴 작업의 카드를 연다(이미 있으면 그대로). 카드를 열기 전에 지나간 진행은 작업을 한 번 읽어 맞춘다. */
export function openAgentTaskCard(started: StartedAgentTask, gens: Map<string, number>): void {
  const { taskId, goal, reroute } = started;
  useAppStore.getState().setChatHistory((prev) =>
    prev.some((m) => m.taskId === taskId)
      ? prev
      : [...prev, {
          role: "assistant", taskId, content: "",
          agentTask: { goal, status: "pending", currentTurn: 0, progress: 0, ...(reroute ? { autoDelegated: "document" } : {}) },
          ...(reroute ? { rerouteAttachments: reroute } : {}),
        }],
  );
  void syncAgentTaskCard(taskId, gens);
}

/** 작업의 지금 상태를 읽어 카드에 반영한다 — 놓친 진행(재연결·카드가 늦게 열림)의 승인 대기·결과 파일도 이벤트를 받은 것과 같게 채운다. */
export async function syncAgentTaskCard(taskId: string, gens: Map<string, number>): Promise<void> {
  const cardState = () => useAppStore.getState().chatHistory.find((m) => m.taskId === taskId)?.agentTask;
  const before = cardState();
  try {
    const r = await ApiClient.get<{
      data: { task: { status: string; progress: number; current_turn: number; waitReason?: string; isolation?: AgentTaskIsolation | null; verification_status?: string | null } };
    }>(`/api/agent-tasks/${taskId}`);
    const task = r?.data?.task;
    // 읽는 사이 온 이벤트가 카드를 이미 고쳤다 — 그쪽이 더 새 상태다(승인 대기를 "실행 중" 으로 되돌리지 않게)
    if (!task || cardState() !== before) return;
    const extra = { ...isolationFromTask(task), ...verificationFromTask(task) };
    useAppStore.getState().setChatHistory((prev) => prev.map((m) => (m.taskId === taskId && m.agentTask ? { ...m, agentTask: { ...m.agentTask, ...extra } } : m)));
    applyAgentTaskProgress(
      { type: "agent_task_progress", taskId, status: task.status === "queued" ? "pending" : task.status, progress: task.progress, currentTurn: task.current_turn, ...(task.waitReason ? { waitReason: task.waitReason } : {}) },
      gens,
    );
  } catch {
    /* 조회 실패 — 다음 이벤트가 맞춘다 */
  }
}

/** 진행 이벤트 하나를 카드에 반영한다. gens — 작업별 종료 조회 순번(늦게 온 앞 조회가 뒤 결과를 덮지 않게) */
export function applyAgentTaskProgress(data: AgentTaskProgressEvent, gens: Map<string, number>): void {
  const { setChatHistory, registerArtifacts } = useAppStore.getState();
  // 에이전트 작업 진행을 구조화 상태(agentTask)로 갱신 → AgentTaskCard 가 벡터 아이콘으로 렌더.
  const { taskId, status, progress, currentTurn, step } = data;
  // 승인 이관·에스컬레이션·철회·계획 편집 알림 — 승인함·배지·작업 상세가 다시 읽는다.
  if (data.reason) announceAgentTaskChange({ taskId, approvalId: data.approvalId, reason: data.reason });
  const terminal =
    status === "completed" || status === "failed" || status === "cancelled";
  // 격리 상태(200) — 실린 이벤트(시작·종료 정리 뒤)면 카드에 넣는다.
  const isolationExtra = isolationFromEvent(data);
  // 스텝 실시간 스트림(4-5) — 있으면 "현재 단계"로 반영(터미널에선 정리).
  // at: 서버가 알림을 낸 시각(ts, 없으면 받은 시각) — 서킷 차단의 남은 시간을 지금 기준으로 다시 셈하는 기준(재연결 재생으로 늦게 받아도 맞게)
  const stepExtra: Partial<AgentTaskState> = step
    ? { lastStep: { ...step, at: typeof data.ts === "number" ? data.ts : Date.now() } as AgentTaskState["lastStep"] }
    : {};
  const merge = (extra: Partial<AgentTaskState> & AgentTaskVerificationExtra, approvals: PendingApproval[] | undefined) =>
    setChatHistory((prev) =>
      prev.map((m) =>
        m.taskId === taskId
          ? {
              ...m,
              approvals,
              agentTask: {
                goal: m.agentTask?.goal ?? "",
                ...(m.agentTask ?? {}),
                status, currentTurn, progress,
                // 대기 사유는 그 이벤트의 것만 — 다시 돌기 시작하면 지운다
                waitReason: status === "paused" ? (data.waitReason ?? m.agentTask?.waitReason) : undefined,
                ...isolationExtra,
                ...extra,
              } as AgentTaskState,
            }
          : m,
      ),
    );

  // 종료 뒤 정리 결과 알림(reason "isolation")이고 카드가 이미 끝났으면 격리 표시만 바꾼다 — 결과 재조회를 다시 돌리지 않는다.
  const cardStatus = useAppStore.getState().chatHistory.find((m) => m.taskId === taskId)?.agentTask?.status;
  if (isIsolationOnlyUpdate(data.reason, cardStatus)) {
    setChatHistory((prev) => prev.map((m) => (m.taskId === taskId && m.agentTask ? { ...m, agentTask: { ...m.agentTask, ...isolationExtra } } : m)));
  } else if (terminal) {
    const fetchGen = startTerminalFetch(gens, taskId);
    void (async () => {
      let result = "";
      const artifactIds: string[] = [];
      let files: string[] = [];
      let diff: string | undefined;
      let failure: Pick<AgentTaskState, "error" | "failureClass"> = {};
      let isolation: Pick<AgentTaskState, "isolation"> = {};
      let verification: AgentTaskVerificationExtra = {};
      try {
        const r = await ApiClient.get<{
          data: { task: { result?: string; error?: string; failure_class?: string | null; isolation?: AgentTaskIsolation | null; verification_status?: string | null }; steps?: Array<{ step_type: string; content?: string }> };
        }>(`/api/agent-tasks/${taskId}`);
        result = r?.data?.task?.result ?? "";
        if (status === "failed" && r?.data?.task?.error) failure = { error: r.data.task.error, failureClass: r.data.task.failure_class ?? null };
        if (r?.data?.task) isolation = isolationFromTask(r.data.task);
        if (r?.data?.task) verification = verificationFromTask(r.data.task);
        // 코드 작업 diff 스텝 — 채팅 카드에 DiffView 로 인라인 렌더(마지막 diff 사용).
        diff = (r?.data?.steps ?? []).filter((s) => s.step_type === "diff").pop()?.content || undefined;
        // deliverable 아티팩트 — store 등록 후 카드가 칩으로 렌더.
        const arts = (r?.data?.steps ?? [])
          .filter((s) => s.step_type === "artifact")
          .map((s) => { try { return JSON.parse(s.content ?? ""); } catch { return null; } })
          .filter((a): a is { id: string; kind: string; title?: string; lang?: string | null; content?: string } => !!a?.id);
        if (arts.length > 0) {
          registerArtifacts(arts.map((a) => ({
            // taskId: task 산출물은 artifacts 테이블이 아닌 스텝 저장분 — 패널의
            // pdf/docx export 가 task 전용 엔드포인트로 라우팅하는 판별자.
            id: a.id, kind: a.kind, title: a.title ?? a.id, lang: a.lang ?? null, content: a.content ?? "", streaming: false, taskId,
          })));
          for (const a of arts) artifactIds.push(a.id);
        }
      } catch { /* 결과 조회 실패 — 상태만 */ }
      try {
        const f = await ApiClient.get<{ data: { files: string[] } }>(`/api/agent-tasks/${taskId}/files`);
        files = f?.data?.files ?? [];
      } catch { /* 파일 없음 */ }
      if (!isLatestTerminalFetch(gens, taskId, fetchGen)) return;
      merge({ result, artifactIds, files, diff, lastStep: undefined, ...failure, ...isolation, ...verification }, undefined);
    })();
  } else if (status === "paused") {
    // 승인 대기 — 해당 task 의 pending approval 조회 → 카드에 인라인 승인 버튼.
    void (async () => {
      let mine: PendingApproval[] = [];
      try {
        const r = await ApiClient.get<{ data: { pending: PendingApproval[] } }>(`/api/agent-tasks/approvals/pending`);
        mine = (r?.data?.pending ?? []).filter((p) => p.taskId === taskId);
      } catch { /* 조회 실패 — 상태만 */ }
      merge(stepExtra, mine);
    })();
  } else {
    merge(stepExtra, undefined);
  }
}
