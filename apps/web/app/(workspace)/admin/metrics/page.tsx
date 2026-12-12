"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toBcp47 } from "@/i18n/config";
import { RefreshCw } from "lucide-react";
import {
  PageHeader,
  PageBody,
  StatCard,
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  Badge,
  Button,
  Table,
  Th,
  Td,
} from "@/components/ui/primitives";
import { ApiClient } from "@/lib/api-client";
import { AdminTabs } from "@/components/hub-tabs";
import { NodeQueueMetrics } from "@/components/admin/node-queue-metrics";
import { VerificationBadge } from "@/components/agent-tasks/verification-badge";

type NodeStatus = "online" | "degraded" | "offline";

interface NodeRow {
  name: string;
  role: string;
  status: NodeStatus;
  latency: string;
  load: string;
}

const STATUS_TONE: Record<NodeStatus, "success" | "warn" | "danger"> = {
  online: "success",
  degraded: "warn",
  offline: "danger",
};
const STATUS_LABEL_KEY: Record<NodeStatus, string> = {
  online: "status.online",
  degraded: "status.degraded",
  offline: "status.offline",
};

type Cat = { id?: string; name?: string; status?: string; latency?: number | string };

/* ── 에이전트 메트릭 타입 ───────────────────────────────────── */
interface AgentMetric {
  agentId: string;
  requests: number;
  successCount: number;
  totalResponseTime: number;
  totalTokens: number;
}
interface AgentSummary {
  totalAgents: number;
  totalRequests: number;
  avgSuccessRate: number;
  avgResponseTime: number;
  mostUsedAgent: string | null;
}

const STATUS_MAP: Record<string, NodeStatus> = {
  online: "online",
  offline: "offline",
  busy: "degraded",
  unknown: "degraded",
};

/* ── 작업 도구 오류 타입 ───────────────────────────────────── */
interface ToolErrorData {
  days: number;
  summary: {
    totalToolExecutions: number;
    errorCount: number;
    errorRate: number;
    affectedTasks: number;
  };
  affectedTaskStatus: { status: string; tasks: number }[];
  topSignatures: { signature: string; count: number }[];
  byToolName: { toolName: string; count: number }[];
}

/* ── 도구 헬스(실패율) 타입 ────────────────────────────────
 * ToolErrorData 와 별개다: 소스가 audit_logs 라 채팅 경로까지 덮고, 성공 호출도 세므로
 * 분모(calls)가 있어 "6번 호출해 5번 실패" 같은 저빈도·고실패 도구가 드러난다. */
interface ToolHealthData {
  days: number;
  minCalls: number;
  summary: {
    calls: number;
    errors: number;
    errorRate: number;
    distinctTools: number;
    failingTools: number;
  };
  tools: {
    tool: string;
    server: string | null;
    calls: number;
    errors: number;
    errorRate: number;
    p50DurationMs: number | null;
    lastErrorAt: string | null;
    byCategory: Record<string, number>;
  }[];
}

/* ── 서킷 상태 타입 ────────────────────────────────────────
 * 인메모리라 프로세스 재시작 시 비는 것이 정상이다(재시작 리셋이 "고쳤는데 여전히 차단"보다 안전). */
interface CircuitData {
  config: {
    enabled: boolean;
    scope: string;
    failureThreshold: number;
    windowMs: number;
    minCalls: number;
    openMs: number;
    excludedCategories: string[];
  };
  circuits: {
    tool: string;
    state: "closed" | "open" | "half_open";
    failuresInWindow: number;
    callsInWindow: number;
    openMs: number;
    opensInMs: number | null;
    lastCategory?: string;
  }[];
}

/* ── 작업 워크플로우 관측 타입 ─────────────────────────────── */
interface WorkflowData {
  days: number;
  completion: {
    completedTasks: number;
    unjudgedTasks: number;
    unjudgedRate: number;
    byVerdict: {
      completionPath: string | null;
      judgeVerdict: string | null;
      tasks: number;
    }[];
  };
  failures: { reason: string; tasks: number }[];
  /** 검증 결과 4상태(하네스 V1) — 옛 서버는 보내지 않는다 */
  verification?: { status: string | null; tasks: number }[];
  intervention: {
    totalTasks: number;
    retryTasks: number;
    retryRate: number;
    hitlDegradeTasks: number;
    hitlDegradeRate: number;
  };
  planCoverage: {
    plannedTasks: number;
    totalSteps: number;
    attributedSteps: number;
    coverage: number;
  };
}

/* ── 라우팅 게이트 관측 타입 ───────────────────────────────── */
interface RoutingGatesData {
  days: number;
  orchestration: {
    totalTurns: number;
    intentTurns: number;
    exposedTurns: number;
    calledTurns: number;
    successTurns: number;
    callRate: number;
    successRate: number;
    /** 병렬 위임 채택률(110) */
    spawnIntentTurns?: number;
    spawnCalledTurns?: number;
    spawnAdoptionRate?: number;
    byTool: { tool: string; turns: number; successTurns: number }[];
    toggles: {
      userMode: string;
      turns: number;
      addonToolIntentTurns: number;
      taskDelegateIntentTurns: number;
    }[];
  };
  tailShadow: {
    totalDecisions: number;
    tailDecisions: number;
    tailRate: number;
    labeledDecisions: number;
    groundingFired: number;
    groundingFixed: number;
    lastDecisionAt: string | null;
    byVerifiability: {
      verifiability: string | null;
      decisions: number;
      tailDecisions: number;
    }[];
  };
}

export default function AdminMetricsPage() {
  const t = useTranslations("adminMetrics");
  const locale = toBcp47(useLocale());
  const [updated, setUpdated] = useState<string>("");
  // 클러스터 노드는 /api/metrics 실데이터만 — 그전엔 하드코딩 6행(redis "degraded" 포함)이 실렌더됐다.
  const [nodes, setNodes] = useState<NodeRow[]>([]);
  const [cpu, setCpu] = useState<string | null>(null);
  const [mem, setMem] = useState<{ value: string; delta: string } | null>(null);
  const [agentSummary, setAgentSummary] = useState<AgentSummary | null>(null);
  const [agentMetrics, setAgentMetrics] = useState<AgentMetric[] | null>(null);
  const [toolErrors, setToolErrors] = useState<ToolErrorData | null>(null);
  const [toolHealth, setToolHealth] = useState<ToolHealthData | null>(null);
  const [circuit, setCircuit] = useState<CircuitData | null>(null);
  const [workflow, setWorkflow] = useState<WorkflowData | null>(null);
  const [routingGates, setRoutingGates] = useState<RoutingGatesData | null>(null);

  const load = useCallback(async () => {
    try {
      const [m, detail] = await Promise.allSettled([
        // GET /api/metrics → { data: { cluster: { nodes: [...] } } }
        ApiClient.get<{ data?: { cluster?: { nodes?: Cat[] } } }>("/api/metrics"),
        // GET /api/metrics/metrics → { data: { system: { cpu, memory } } }
        ApiClient.get<{
          data?: {
            system?: {
              cpu?: { cores?: number; loadAvg?: number[] };
              memory?: { used?: number; total?: number; percentage?: number };
            };
          };
        }>("/api/metrics/metrics"),
      ]);

      if (m.status === "fulfilled") {
        const list = m.value.data?.cluster?.nodes ?? [];
        if (list.length) {
          setNodes(
            list.map((n) => ({
              name: n.name ?? n.id ?? "node",
              role: t("nodeRoleLlm"),
              status: STATUS_MAP[String(n.status)] ?? "degraded",
              latency:
                typeof n.latency === "number" ? `${n.latency}ms` : (n.latency ?? "-"),
              load: "-", // 백엔드 미제공
            })),
          );
        }
      }

      if (detail.status === "fulfilled" && detail.value.data?.system) {
        const sys = detail.value.data.system;
        const cores = sys.cpu?.cores ?? 0;
        const load1 = sys.cpu?.loadAvg?.[0];
        if (load1 != null && cores > 0) {
          setCpu(`${Math.min(100, Math.round((load1 / cores) * 100))}%`);
        }
        if (sys.memory?.used != null && sys.memory?.total != null) {
          setMem({
            value: `${(sys.memory.used / 1024).toFixed(1)} GB`,
            delta: t("memoryDelta", { total: (sys.memory.total / 1024).toFixed(1) }),
          });
        }
      }
      // 에이전트 메트릭 로드
      const [agentSummaryRes, agentMetricsRes] = await Promise.allSettled([
        // 백엔드 응답 형태: { totalRequests, totalSuccess, totalFailures, avgResponseTime, byAgent }.
        // 프론트 AgentSummary(totalAgents/avgSuccessRate)로 매핑한다 — 미매핑 시 undefined/NaN 노출.
        ApiClient.get<{ data: { summary: { totalRequests: number; totalSuccess: number; totalFailures: number; avgResponseTime: number; byAgent: Record<string, unknown> } } }>("/api/agents-monitoring/summary"),
        ApiClient.get<{ data: { metrics: Record<string, AgentMetric> } }>("/api/agents-monitoring/metrics"),
      ]);
      if (agentSummaryRes.status === "fulfilled") {
        const s = agentSummaryRes.value?.data?.summary;
        setAgentSummary(
          s
            ? {
                totalAgents: s.byAgent ? Object.keys(s.byAgent).length : 0,
                totalRequests: s.totalRequests ?? 0,
                avgSuccessRate: (s.totalRequests ?? 0) > 0 ? (s.totalSuccess ?? 0) / s.totalRequests : 0,
                avgResponseTime: s.avgResponseTime ?? 0,
                mostUsedAgent: null,
              }
            : null,
        );
      }
      if (agentMetricsRes.status === "fulfilled") {
        const raw = agentMetricsRes.value?.data?.metrics;
        if (raw) {
          setAgentMetrics(Object.values(raw));
        }
      }
      // 작업 도구 오류 로드 (기본 30일)
      const toolErrRes = await ApiClient.get<{ data: ToolErrorData }>(
        "/api/metrics/agent-tasks/tool-errors",
      ).catch(() => null);
      if (toolErrRes?.data) {
        setToolErrors(toolErrRes.data);
      }
      // 도구 헬스 로드 (기본 30일·최소 3회 호출)
      const toolHealthRes = await ApiClient.get<{ data: ToolHealthData }>(
        "/api/metrics/tools/health",
      ).catch(() => null);
      if (toolHealthRes?.data) {
        setToolHealth(toolHealthRes.data);
      }
      // 서킷 상태 (게이트 OFF 면 circuits 는 빈 배열)
      const circuitRes = await ApiClient.get<{ data: CircuitData }>(
        "/api/metrics/tools/circuit",
      ).catch(() => null);
      if (circuitRes?.data) {
        setCircuit(circuitRes.data);
      }
      // 작업 워크플로우 관측 로드 (기본 30일)
      const workflowRes = await ApiClient.get<{ data: WorkflowData }>(
        "/api/metrics/agent-tasks/workflow",
      ).catch(() => null);
      if (workflowRes?.data) {
        setWorkflow(workflowRes.data);
      }
      // 라우팅 게이트 관측 로드 (기본 30일)
      const routingRes = await ApiClient.get<{ data: RoutingGatesData }>(
        "/api/metrics/routing/gates",
      ).catch(() => null);
      if (routingRes?.data) {
        setRoutingGates(routingRes.data);
      }
    } catch {
      /* 401/실패 시 목업 유지 */
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const onRefresh = () => {
    setUpdated(new Date().toLocaleTimeString(locale));
    void load();
  };

  // 서킷 수동 해제 — 오탐 차단을 즉시 되돌리는 수단. 해제 후 목록을 다시 읽는다.
  const onResetCircuit = async (tool: string) => {
    await ApiClient.post("/api/metrics/tools/circuit/reset", { tool }).catch(() => null);
    void load();
  };

  // 도구 → 서킷 상태. 게이트 OFF 거나 추적 항목이 없으면 빈 Map.
  const circuitByTool = new Map((circuit?.circuits ?? []).map((c) => [c.tool, c]));

  return (
    <>
      <PageHeader
        title={t("title")}
        description={updated ? t("lastUpdated", { time: updated }) : t("subtitle")}
        actions={
          <Button variant="outline" size="sm" onClick={onRefresh}>
            <RefreshCw className="h-3.5 w-3.5" /> {t("refresh")}
          </Button>
        }
      />
      <AdminTabs />

      <PageBody>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {/* CPU·메모리는 실 시스템 지표. 요청률/에러율 타일과 24h 요청률 차트는 백엔드 시계열이
              없어 "—"·사인파 목업이었으므로 제거 — 소스가 생기면 그때 되살린다. */}
          <StatCard label={t("stat.cpu")} value={cpu ?? "—"} delta="load avg / cores" deltaTone="success" />
          <StatCard label={t("stat.memory")} value={mem?.value ?? "—"} delta={mem?.delta ?? t("memoryDelta", { total: "16" })} />
        </div>

        <Card className="mt-6">
          <CardHeader>
            <CardTitle>{t("nodeStatusTitle")}</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <thead>
                <tr>
                  <Th>{t("th.node")}</Th>
                  <Th>{t("th.role")}</Th>
                  <Th>{t("th.status")}</Th>
                  <Th>{t("th.latency")}</Th>
                  <Th>{t("th.load")}</Th>
                </tr>
              </thead>
              <tbody>
                {nodes.length === 0 && (
                  <tr><Td className="py-8 text-center text-muted" colSpan={5}>{t("noNodes")}</Td></tr>
                )}
                {nodes.map((n) => (
                  <tr key={n.name}>
                    <Td className="font-mono text-xs text-fg">{n.name}</Td>
                    <Td className="text-muted">{n.role}</Td>
                    <Td>
                      <Badge tone={STATUS_TONE[n.status]}>{t(STATUS_LABEL_KEY[n.status])}</Badge>
                    </Td>
                    <Td className="font-mono text-xs text-fg-2">{n.latency}</Td>
                    <Td className="font-mono text-xs text-fg-2">{n.load}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </CardContent>
        </Card>
        <NodeQueueMetrics refreshKey={updated} />
        {/* 에이전트 메트릭 */}
        {(agentSummary || (agentMetrics && agentMetrics.length > 0)) && (
          <Card className="mt-6">
            <CardHeader>
              <CardTitle>{t("agentMetricsTitle")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {agentSummary && (
                <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                  <StatCard
                    label={t("agent.totalAgents")}
                    value={String(agentSummary.totalAgents)}
                  />
                  <StatCard
                    label={t("agent.totalRequests")}
                    value={agentSummary.totalRequests.toLocaleString()}
                  />
                  <StatCard
                    label={t("agent.avgSuccessRate")}
                    value={`${(agentSummary.avgSuccessRate * 100).toFixed(1)}%`}
                  />
                  <StatCard
                    label={t("agent.avgResponseTime")}
                    value={`${Math.round(agentSummary.avgResponseTime)}ms`}
                  />
                </div>
              )}
              {agentMetrics && agentMetrics.length > 0 && (
                <Table>
                  <thead>
                    <tr>
                      <Th>{t("agentTh.id")}</Th>
                      <Th className="text-right">{t("agentTh.requests")}</Th>
                      <Th className="text-right">{t("agentTh.successRate")}</Th>
                      <Th className="text-right">{t("agentTh.avgResponseTime")}</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {agentMetrics.map((m) => {
                      const successRate =
                        m.requests > 0
                          ? Math.round((m.successCount / m.requests) * 100)
                          : 0;
                      const avgRt =
                        m.requests > 0
                          ? Math.round(m.totalResponseTime / m.requests)
                          : 0;
                      return (
                        <tr key={m.agentId}>
                          <Td className="font-mono text-xs text-fg">{m.agentId}</Td>
                          <Td className="text-right font-mono text-fg-2">
                            {m.requests.toLocaleString()}
                          </Td>
                          <Td className="text-right font-mono text-fg-2">
                            {successRate}%
                          </Td>
                          <Td className="text-right font-mono text-fg-2">
                            {avgRt}ms
                          </Td>
                        </tr>
                      );
                    })}
                  </tbody>
                </Table>
              )}
            </CardContent>
          </Card>
        )}

        {/* 작업 워크플로우 관측 — 완료 판정·실패 사유·구제 장치·플랜 귀속 */}
        {workflow && (
          <Card className="mt-6">
            <CardHeader>
              <CardTitle>
                {t("workflow.title", { days: workflow.days })}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                <StatCard
                  label={t("workflow.unjudgedRate")}
                  value={`${(workflow.completion.unjudgedRate * 100).toFixed(1)}%`}
                  delta={t("workflow.ofCompleted", {
                    unjudged: workflow.completion.unjudgedTasks.toLocaleString(),
                    completed: workflow.completion.completedTasks.toLocaleString(),
                  })}
                />
                <StatCard
                  label={t("workflow.retryRate")}
                  value={`${(workflow.intervention.retryRate * 100).toFixed(1)}%`}
                  delta={t("workflow.ofTasks", {
                    count: workflow.intervention.retryTasks.toLocaleString(),
                    total: workflow.intervention.totalTasks.toLocaleString(),
                  })}
                />
                <StatCard
                  label={t("workflow.hitlDegradeRate")}
                  value={`${(workflow.intervention.hitlDegradeRate * 100).toFixed(1)}%`}
                  delta={t("workflow.ofTasks", {
                    count: workflow.intervention.hitlDegradeTasks.toLocaleString(),
                    total: workflow.intervention.totalTasks.toLocaleString(),
                  })}
                />
                <StatCard
                  label={t("workflow.planCoverage")}
                  value={`${(workflow.planCoverage.coverage * 100).toFixed(1)}%`}
                  delta={t("workflow.ofSteps", {
                    attributed: workflow.planCoverage.attributedSteps.toLocaleString(),
                    total: workflow.planCoverage.totalSteps.toLocaleString(),
                  })}
                />
              </div>
              {workflow.completion.byVerdict.length > 0 && (
                <Table>
                  <thead>
                    <tr>
                      <Th>{t("workflow.th.path")}</Th>
                      <Th>{t("workflow.th.verdict")}</Th>
                      <Th className="text-right">{t("workflow.th.tasks")}</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {workflow.completion.byVerdict.map((v, i) => (
                      <tr key={i}>
                        <Td className="font-mono text-xs text-fg-2">
                          {v.completionPath ?? t("workflow.unrecorded")}
                        </Td>
                        <Td>
                          <Badge
                            tone={
                              v.judgeVerdict === "achieved"
                                ? "success"
                                : v.judgeVerdict === "not_achieved"
                                  ? "danger"
                                  : "warn"
                            }
                          >
                            {v.judgeVerdict ?? t("workflow.unrecorded")}
                          </Badge>
                        </Td>
                        <Td className="text-right font-mono text-fg-2">
                          {v.tasks.toLocaleString()}
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
              {workflow.verification && workflow.verification.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-fg-2">
                  <span>{t("workflow.verification")}</span>
                  {workflow.verification.map((v) => (
                    <span key={v.status ?? "none"} className="inline-flex items-center gap-1">
                      {v.status ? <VerificationBadge status={v.status} /> : <Badge tone="neutral">{t("workflow.unrecorded")}</Badge>}
                      <span className="font-mono">{v.tasks.toLocaleString()}</span>
                    </span>
                  ))}
                </div>
              )}
              {workflow.failures.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {workflow.failures.map((f, i) => (
                    <Badge key={i} tone="danger">
                      {f.reason} · {f.tasks.toLocaleString()}
                    </Badge>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {/* 라우팅 게이트 관측 — 오케스트레이션 자동 배정·tail 셰도우 */}
        {routingGates && (
          <Card className="mt-6">
            <CardHeader>
              <CardTitle>
                {t("routing.title", { days: routingGates.days })}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
                <StatCard
                  label={t("routing.callRate")}
                  value={`${(routingGates.orchestration.callRate * 100).toFixed(1)}%`}
                  delta={t("routing.ofExposed", {
                    called: routingGates.orchestration.calledTurns.toLocaleString(),
                    exposed: routingGates.orchestration.exposedTurns.toLocaleString(),
                  })}
                />
                <StatCard
                  label={t("routing.successRate")}
                  value={`${(routingGates.orchestration.successRate * 100).toFixed(1)}%`}
                  delta={t("routing.ofCalled", {
                    success: routingGates.orchestration.successTurns.toLocaleString(),
                    called: routingGates.orchestration.calledTurns.toLocaleString(),
                  })}
                />
                <StatCard
                  label={t("routing.spawnAdoption")}
                  value={`${((routingGates.orchestration.spawnAdoptionRate ?? 0) * 100).toFixed(1)}%`}
                  delta={t("routing.ofSpawnIntent", {
                    called: (routingGates.orchestration.spawnCalledTurns ?? 0).toLocaleString(),
                    intent: (routingGates.orchestration.spawnIntentTurns ?? 0).toLocaleString(),
                  })}
                />
                <StatCard
                  label={t("routing.tailRate")}
                  value={`${(routingGates.tailShadow.tailRate * 100).toFixed(1)}%`}
                  delta={t("routing.ofDecisions", {
                    tail: routingGates.tailShadow.tailDecisions.toLocaleString(),
                    total: routingGates.tailShadow.totalDecisions.toLocaleString(),
                  })}
                />
                <StatCard
                  label={t("routing.lastShadow")}
                  value={
                    routingGates.tailShadow.lastDecisionAt
                      ? new Date(routingGates.tailShadow.lastDecisionAt).toLocaleDateString(locale)
                      : "—"
                  }
                  delta={
                    routingGates.tailShadow.lastDecisionAt
                      ? t("routing.labeled", {
                          labeled: routingGates.tailShadow.labeledDecisions.toLocaleString(),
                        })
                      : t("routing.shadowOff")
                  }
                />
              </div>
              {routingGates.orchestration.toggles.length > 0 && (
                <Table>
                  <thead>
                    <tr>
                      <Th>{t("routing.th.mode")}</Th>
                      <Th className="text-right">{t("routing.th.turns")}</Th>
                      <Th className="text-right">{t("routing.th.addonToolIntentHits")}</Th>
                      <Th className="text-right">{t("routing.th.delegateHits")}</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {routingGates.orchestration.toggles.map((row) => (
                      <tr key={row.userMode}>
                        <Td className="font-mono text-xs text-fg">{row.userMode}</Td>
                        <Td className="text-right font-mono text-fg-2">
                          {row.turns.toLocaleString()}
                        </Td>
                        <Td className="text-right font-mono text-fg-2">
                          {row.addonToolIntentTurns.toLocaleString()}
                        </Td>
                        <Td className="text-right font-mono text-fg-2">
                          {row.taskDelegateIntentTurns.toLocaleString()}
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
              {(routingGates.orchestration.byTool.length > 0 ||
                routingGates.tailShadow.byVerifiability.length > 0) && (
                <div className="flex flex-wrap gap-2">
                  {routingGates.orchestration.byTool.map((tool) => (
                    <Badge key={tool.tool} tone="success">
                      {tool.tool} · {tool.successTurns.toLocaleString()}/{tool.turns.toLocaleString()}
                    </Badge>
                  ))}
                  {routingGates.tailShadow.byVerifiability.map((v, i) => (
                    <Badge key={i} tone="warn">
                      {v.verifiability ?? t("workflow.unrecorded")} ·{" "}
                      {v.tailDecisions.toLocaleString()}/{v.decisions.toLocaleString()}
                    </Badge>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {/* 작업 도구 오류 */}
        {toolErrors && (
          <Card className="mt-6">
            <CardHeader>
              <CardTitle>
                {t("toolError.title", { days: toolErrors.days })}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                <StatCard
                  label={t("toolError.errorRate")}
                  value={`${(toolErrors.summary.errorRate * 100).toFixed(1)}%`}
                />
                <StatCard
                  label={t("toolError.errorCount")}
                  value={toolErrors.summary.errorCount.toLocaleString()}
                  delta={t("toolError.ofTotal", {
                    total: toolErrors.summary.totalToolExecutions.toLocaleString(),
                  })}
                />
                <StatCard
                  label={t("toolError.affectedTasks")}
                  value={toolErrors.summary.affectedTasks.toLocaleString()}
                />
                <StatCard
                  label={t("toolError.taskStatus")}
                  value={
                    toolErrors.affectedTaskStatus.length > 0
                      ? toolErrors.affectedTaskStatus
                          .map((s) => `${s.status} ${s.tasks}`)
                          .join(" · ")
                      : "—"
                  }
                />
              </div>
              {toolErrors.topSignatures.length > 0 && (
                <Table>
                  <thead>
                    <tr>
                      <Th>{t("toolError.th.signature")}</Th>
                      <Th className="text-right">{t("toolError.th.count")}</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {toolErrors.topSignatures.map((s, i) => (
                      <tr key={i}>
                        <Td className="max-w-0 truncate font-mono text-xs text-fg-2" title={s.signature}>
                          {s.signature}
                        </Td>
                        <Td className="text-right font-mono text-fg-2">
                          {s.count.toLocaleString()}
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
              {toolErrors.byToolName.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {toolErrors.byToolName.map((tool) => (
                    <Badge key={tool.toolName} tone="warn">
                      {tool.toolName} · {tool.count.toLocaleString()}
                    </Badge>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {/* 도구 헬스 — 실패율 기준(분모 포함). 위 '작업 도구 오류'는 건수 기준이라 저빈도·고실패 도구가 보이지 않는다. */}
        {toolHealth && (
          <Card className="mt-6">
            <CardHeader>
              <CardTitle className="flex flex-wrap items-center gap-2">
                {t("toolHealth.title", {
                  days: toolHealth.days,
                  minCalls: toolHealth.minCalls,
                })}
                {circuit && (
                  <Badge tone="success">
                    {t("toolHealth.circuit.enabled", { n: circuit.config.failureThreshold })}
                  </Badge>
                )}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                <StatCard
                  label={t("toolHealth.errorRate")}
                  value={`${(toolHealth.summary.errorRate * 100).toFixed(1)}%`}
                />
                <StatCard
                  label={t("toolHealth.calls")}
                  value={toolHealth.summary.calls.toLocaleString()}
                />
                <StatCard
                  label={t("toolHealth.errors")}
                  value={toolHealth.summary.errors.toLocaleString()}
                />
                <StatCard
                  label={t("toolHealth.failingTools")}
                  value={`${toolHealth.summary.failingTools.toLocaleString()} / ${toolHealth.summary.distinctTools.toLocaleString()}`}
                />
              </div>
              {toolHealth.tools.length > 0 ? (
                <div className="overflow-x-auto">
                  <Table>
                    <thead>
                      <tr>
                        <Th>{t("toolHealth.th.tool")}</Th>
                        <Th className="whitespace-nowrap">{t("toolHealth.th.server")}</Th>
                        <Th className="whitespace-nowrap text-right">{t("toolHealth.th.calls")}</Th>
                        <Th className="whitespace-nowrap text-right">{t("toolHealth.th.errors")}</Th>
                        <Th className="whitespace-nowrap text-right">{t("toolHealth.th.errorRate")}</Th>
                        <Th className="whitespace-nowrap">{t("toolHealth.th.causes")}</Th>
                        <Th className="whitespace-nowrap">{t("toolHealth.th.lastError")}</Th>
                        <Th className="whitespace-nowrap">{t("toolHealth.th.circuit")}</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {toolHealth.tools.map((row) => {
                        const causes = Object.entries(row.byCategory).sort(
                          (a, b) => b[1] - a[1],
                        );
                        return (
                          <tr key={row.tool}>
                            <Td className="font-mono text-xs" title={row.tool}>
                              {row.tool}
                            </Td>
                            <Td className="whitespace-nowrap text-xs text-fg-2">
                              {row.server ?? "—"}
                            </Td>
                            <Td className="text-right font-mono text-fg-2">
                              {row.calls.toLocaleString()}
                            </Td>
                            <Td className="text-right font-mono text-fg-2">
                              {row.errors.toLocaleString()}
                            </Td>
                            <Td className="text-right">
                              <Badge
                                tone={
                                  row.errorRate >= 0.5
                                    ? "danger"
                                    : row.errorRate >= 0.2
                                      ? "warn"
                                      : "neutral"
                                }
                              >
                                {(row.errorRate * 100).toFixed(1)}%
                              </Badge>
                            </Td>
                            <Td className="whitespace-nowrap text-xs text-fg-2">
                              {causes.length > 0
                                ? causes
                                    .slice(0, 3)
                                    .map(([cat, n]) => `${cat} ${n}`)
                                    .join(" · ")
                                : "—"}
                            </Td>
                            <Td className="whitespace-nowrap text-xs text-fg-2">
                              {row.lastErrorAt
                                ? new Date(row.lastErrorAt).toLocaleDateString(locale)
                                : "—"}
                            </Td>
                            <Td className="whitespace-nowrap">
                              {(() => {
                                const c = circuitByTool.get(row.tool);
                                if (!c || c.state === "closed") return <span className="text-xs text-fg-3">—</span>;
                                return (
                                  <span className="flex items-center gap-2">
                                    <Badge tone={c.state === "open" ? "danger" : "warn"}>
                                      {t(`toolHealth.circuit.${c.state}`)}
                                    </Badge>
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      onClick={() => void onResetCircuit(row.tool)}
                                    >
                                      {t("toolHealth.circuit.reset")}
                                    </Button>
                                  </span>
                                );
                              })()}
                            </Td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </Table>
                </div>
              ) : (
                <p className="text-sm text-fg-2">{t("toolHealth.empty")}</p>
              )}
            </CardContent>
          </Card>
        )}
      </PageBody>
    </>
  );
}
