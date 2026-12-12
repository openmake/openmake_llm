/**
 * ============================================================
 * Metrics Routes - 시스템 메트릭 및 모니터링 API 라우트
 * ============================================================
 *
 * 시스템 성능 메트릭, API 사용량, 분석 대시보드, 알림 히스토리,
 * 캐시 통계, 연결 풀 상태, 헬스 체크 등 운영 모니터링 전반을
 * 제공합니다. 모든 엔드포인트는 관리자(admin) 전용입니다.
 *
 * @module routes/metrics.routes
 * @description
 * - GET  /api/metrics               - 시스템 메트릭 (채팅, 시스템, 클러스터, 에이전트, 사용량)
 * - GET  /api/metrics/metrics       - 상세 시스템 메트릭 (CPU, 메모리, 캐시)
 * - GET  /api/metrics/usage         - API 사용량 요약
 * - GET  /api/metrics/usage/daily   - 일별 사용량
 * - GET  /api/metrics/analytics     - 종합 분석 대시보드
 * - GET  /api/metrics/analytics/agents   - 에이전트 성능 분석
 * - GET  /api/metrics/analytics/behavior - 사용자 행동 분석
 * - GET  /api/metrics/analytics/cost     - 비용 분석
 * - GET  /api/metrics/alerts        - 알림 히스토리
 * - GET  /api/metrics/cache/stats   - 캐시 통계
 * - POST /api/metrics/cache/clear   - 캐시 초기화
 * - GET  /api/metrics/pool/stats    - 연결 풀 통계
 * - GET  /api/metrics/health        - 시스템 헬스 체크
 * - GET  /api/metrics/gpu           - vLLM/DCGM 노드 스냅샷·추이 (143)
 * - GET  /api/metrics/queues        - 큐 깊이 스냅샷·추이 (143)
 * - GET  /api/metrics/slo           - SLO 상태·에러 버짓·burn-rate (145)
 * - GET  /api/metrics/slo/history   - SLO 일별 스냅샷 (145)
 *
 * @requires requireAuth - JWT 인증 미들웨어
 * @requires requireAdmin - 관리자 권한 미들웨어
 * @requires ApiUsageTracker - API 사용량 추적기
 * @requires AnalyticsSystem - 분석 시스템
 * @requires AlertSystem - 알림 시스템
 */

import { Router, Request, Response } from 'express';
import { promises as fsp } from 'fs';
import * as path from 'path';
import { getApiUsageTracker } from '../llm';
import { getCacheSystem } from '../cache';
import { getAlertSystem } from '../monitoring/alerts';
import { getAnalyticsSystem } from '../monitoring/analytics';
import { ClusterManager } from '../cluster/manager';
import { getAgentMonitor } from '../agents';
import * as os from 'os';
import { success } from '../utils/api-response';
import { requireAuth, requireAdmin } from '../auth';
import { asyncHandler, AppError } from '../utils/error-handler';
import { GATE_REPORT, NODE_METRICS } from '../config/runtime-limits';
import { NodeMetricsRepository, resolveSeriesWindow } from '../data/repositories/node-metrics-repository';
import { getNodeMetricsStates, resolveNodeMetricsUrls } from '../cluster/node-metrics-collector';
import { getLastQueueDepth, QUEUE_DEPTH_METRIC } from '../monitoring/queue-depth-sampler';
import { SLO_LIMITS, resolveSloTargets } from '../config/slo';
import { SloRepository } from '../data/repositories/slo-repository';
import { computeSloEvaluations } from '../monitoring/slo-runner';
import { getPool } from '../data/models/unified-database';
import { ConversationRepository } from '../data/repositories/conversation-repository';
import { AgentTaskMetricsRepository } from '../data/repositories/agent-task-metrics-repository';
import { RoutingMetricsRepository } from '../data/repositories/routing-metrics-repository';
import { PAGINATION } from '../config/http-data-limits';

/** days 쿼리 파라미터 정수 파싱 + clamp(1~365). interval 인젝션 방지를 위해 항상 정수 반환. */
function parseDays(raw: unknown, fallback = 7): number {
    const n = parseInt(String(raw ?? ''), 10);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(365, Math.max(1, n));
}

const router = Router();

// 시스템 메트릭은 관리자 전용
router.use(requireAuth, requireAdmin);

// 클러스터 매니저 참조 (서버에서 주입)
let clusterManager: ClusterManager | null = null;

export function setClusterManager(cluster: ClusterManager) {
    clusterManager = cluster;
}

// 활성 WebSocket 연결 수 게터 (서버에서 주입)
let activeConnectionsGetter: () => number = () => 0;

export function setActiveConnectionsGetter(getter: () => number) {
    activeConnectionsGetter = getter;
}

// ================================================
// 시스템 메트릭 (admin-metrics.html용)
// ================================================

/**
 * GET /api/metrics
 * 시스템 메트릭 API (admin-metrics.html에서 사용)
 */
router.get('/', asyncHandler(async (req: Request, res: Response) => {
    const clusterStats = clusterManager?.getStats();
    const nodes = clusterManager?.getNodes() || [];

    // 프로세스 메모리 정보
    const memoryUsage = process.memoryUsage();

    // AgentMonitor에서 에이전트별 메트릭
    const monitor = getAgentMonitor();
    const agentSummary = monitor.getSummary();

    // ApiUsageTracker에서 영구 저장된 통계 가져오기
    const usageTracker = getApiUsageTracker();
    const usageSummary = usageTracker.getSummary();

    // allTime 통계 사용 (api-usage.json에서 가져옴)
    const totalRequests = usageSummary.allTime.totalRequests;
    const totalTokens = usageSummary.allTime.totalTokens;
    const totalErrors = usageSummary.allTime.totalErrors;

    // 평균 응답 시간 계산 (주간 데이터 기반)
    const weeklyData = usageSummary.weekly;
    const avgResponseTime = weeklyData.avgResponseTime || 0;

    res.json(success({
        chat: {
            totalRequests: totalRequests,
            avgResponseTime: avgResponseTime,
            failedRequests: totalErrors,
            successCount: totalRequests - totalErrors,
            totalTokens: totalTokens
        },
        system: {
            uptime: process.uptime(),
            memoryUsage: {
                heapUsed: memoryUsage.heapUsed,
                heapTotal: memoryUsage.heapTotal,
                rss: memoryUsage.rss
            },
            activeConnections: activeConnectionsGetter()
        },
        cluster: {
            totalNodes: clusterStats?.totalNodes || 0,
            onlineNodes: clusterStats?.onlineNodes || 0,
            totalModels: clusterStats?.totalModels || 0,
            nodes: nodes.map(n => ({
                id: n.id,
                name: n.name,
                status: n.status,
                latency: n.latency
            }))
        },
        agents: agentSummary.byAgent,
        usage: {
            today: usageSummary.today,
            weekly: usageSummary.weekly,
            quota: usageSummary.quota
        }
    }));
}));

// ================================================
// 상세 시스템 메트릭
// ================================================

/**
 * GET /api/metrics/metrics
 * 상세 시스템 메트릭 조회
 */
router.get('/metrics', asyncHandler(async (req: Request, res: Response) => {
    const tracker = getApiUsageTracker();
    const summary = tracker.getSummary();
    const cache = getCacheSystem();

    // 시스템 정보
    const uptime = process.uptime();
    const memUsage = process.memoryUsage();

    res.json(success({ system: { uptime: Math.round(uptime), memory: { used: Math.round(memUsage.heapUsed / 1024 / 1024), total: Math.round(memUsage.heapTotal / 1024 / 1024), percentage: Math.round((memUsage.heapUsed / memUsage.heapTotal) * 100) }, cpu: { cores: os.cpus().length, loadAvg: os.loadavg() } }, cluster: clusterManager ? { name: clusterManager.clusterName, stats: clusterManager.getStats(), nodes: clusterManager.getNodes().map(n => ({ id: n.id, name: n.name, status: n.status, latency: n.latency, models: n.models.length })) } : null, ...summary, cache: cache.getStats() }));
}));

// ================================================
// API 사용량
// ================================================

/**
 * GET /api/usage
 * API 사용량 조회
 */
router.get('/usage', asyncHandler(async (req: Request, res: Response) => {
    const tracker = getApiUsageTracker();
    res.json(success(tracker.getSummary()));
}));

/**
 * GET /api/usage/daily
 * 일별 사용량 조회
 */
router.get('/usage/daily', asyncHandler(async (req: Request, res: Response) => {
    const tracker = getApiUsageTracker();
    const days = parseInt(req.query.days as string, 10) || PAGINATION.DEFAULT_STATS_DAYS;
    res.json(success(tracker.getDailyStats(days)));
}));

// ================================================
// 분석 대시보드
// ================================================

/**
 * GET /api/analytics/daily-conversations?days=N
 * 전체 일별 대화량 (메시지 수 + 세션 수 + 사용자 질문 수 queries) — conversation_messages 집계 (관리자)
 */
router.get('/analytics/daily-conversations', asyncHandler(async (req: Request, res: Response) => {
    const days = parseDays(req.query.days);
    const rows = await new ConversationRepository(getPool()).getDailyConversationCounts(days);
    const daily = rows.map((row) => ({
        date: row.date,
        messages: Number(row.messages),
        sessions: Number(row.sessions),
        queries: Number(row.queries),
    }));
    res.json(success({ daily }));
}));

/**
 * GET /api/analytics/model-usage?days=N
 * 모델별 assistant 응답 수 집계 (관리자). 백분율은 프론트에서 합계 대비 계산.
 */
router.get('/analytics/model-usage', asyncHandler(async (req: Request, res: Response) => {
    const days = parseDays(req.query.days);
    const rows = await new ConversationRepository(getPool()).getModelUsageCounts(days);
    const models = rows.map((row) => ({
        model: row.model,
        count: Number(row.count),
    }));
    res.json(success({ models }));
}));

/**
 * GET /api/metrics/agent-tasks/tool-errors?days=N
 * 에이전트 작업 도구 실행 오류 관측 (관리자). 기본 30일.
 * 총 도구 실행 수·오류 수·오류율, 오류 발생 작업 수와 상태 분포,
 * 오류 시그니처 상위 N(기본 10), tool_name 별 오류 수를 반환.
 */
router.get('/agent-tasks/tool-errors', asyncHandler(async (req: Request, res: Response) => {
    const days = parseDays(req.query.days, 30);
    const repo = new AgentTaskMetricsRepository(getPool());
    const [summaryRow, statusRows, signatureRows, byToolRows] = await Promise.all([
        repo.getToolErrorSummary(days),
        repo.getToolErrorTaskStatusDistribution(days),
        repo.getToolErrorSignatures(days, 10),
        repo.getToolErrorByToolName(days, 10),
    ]);

    const totalToolExecutions = Number(summaryRow.total_tool_executions);
    const errorCount = Number(summaryRow.error_count);
    const errorRate = totalToolExecutions > 0 ? errorCount / totalToolExecutions : 0;

    res.json(success({
        days,
        summary: {
            totalToolExecutions,
            errorCount,
            errorRate,
            affectedTasks: Number(summaryRow.affected_tasks),
        },
        affectedTaskStatus: statusRows.map((r) => ({
            status: r.status,
            tasks: Number(r.tasks),
        })),
        topSignatures: signatureRows.map((r) => ({
            signature: r.signature,
            count: Number(r.count),
        })),
        byToolName: byToolRows.map((r) => ({
            toolName: r.tool_name,
            count: Number(r.count),
        })),
    }));
}));

/**
 * GET /api/metrics/agent-tasks/workflow?days=N
 * 에이전트 작업 워크플로우 관측 (관리자). 기본 30일.
 * ① 완료 판정 분포(completion_path × judge_verdict) ② 실패 사유 분포
 * ③ 구제 장치(retry·hitl_degrade) 발생률 ④ plan 귀속 커버리지.
 */
router.get('/agent-tasks/workflow', asyncHandler(async (req: Request, res: Response) => {
    const days = parseDays(req.query.days, 30);
    const repo = new AgentTaskMetricsRepository(getPool());
    const [verdictRows, failureRows, interventionRow, coverageRow, verificationRows] = await Promise.all([
        repo.getCompletionVerdictDistribution(days),
        repo.getFailureReasons(days, 10),
        repo.getInterventionCounts(days),
        repo.getPlanAttributionCoverage(days),
        repo.getVerificationStatusDistribution(days),
    ]);

    const completedTasks = verdictRows.reduce((sum, r) => sum + Number(r.tasks), 0);
    // 무판정 = judge 가 achieved/not_achieved 를 내지 않은 완료 (미기록·skipped·unknown 포함).
    const unjudgedTasks = verdictRows
        .filter((r) => r.judge_verdict !== 'achieved' && r.judge_verdict !== 'not_achieved')
        .reduce((sum, r) => sum + Number(r.tasks), 0);

    const totalTasks = Number(interventionRow.total_tasks);
    const retryTasks = Number(interventionRow.retry_tasks);
    const hitlDegradeTasks = Number(interventionRow.hitl_degrade_tasks);

    const totalSteps = Number(coverageRow.total_steps);
    const attributedSteps = Number(coverageRow.attributed_steps);

    res.json(success({
        days,
        completion: {
            completedTasks,
            unjudgedTasks,
            unjudgedRate: completedTasks > 0 ? unjudgedTasks / completedTasks : 0,
            byVerdict: verdictRows.map((r) => ({
                completionPath: r.completion_path,
                judgeVerdict: r.judge_verdict,
                tasks: Number(r.tasks),
            })),
        },
        failures: failureRows.map((r) => ({
            reason: r.reason,
            tasks: Number(r.tasks),
        })),
        // 검증 결과 4상태(하네스 V1) — 끝난 작업의 passed·not_run·inconclusive·failed, null 은 이 값을 남기기 전의 기록
        verification: verificationRows.map((r) => ({ status: r.verification_status, tasks: Number(r.tasks) })),
        intervention: {
            totalTasks,
            retryTasks,
            retryRate: totalTasks > 0 ? retryTasks / totalTasks : 0,
            hitlDegradeTasks,
            hitlDegradeRate: totalTasks > 0 ? hitlDegradeTasks / totalTasks : 0,
        },
        planCoverage: {
            plannedTasks: Number(coverageRow.planned_tasks),
            totalSteps,
            attributedSteps,
            coverage: totalSteps > 0 ? attributedSteps / totalSteps : 0,
        },
    }));
}));

/**
 * GET /api/metrics/routing/gates?days=N
 * 라우팅 게이트 관측 (관리자). 기본 30일.
 * measure-first 게이트 판정 근거 — ① 오케스트레이션 자동 배정(086): 노출/호출/성공,
 * 사용자 토글 턴 의도 적중(재현율 프록시) ② tail 라우팅 셰도우(061): tail 비율,
 * 캘리브레이션 라벨·grounding 수, 전기간 마지막 적재 시각(셰도우 OFF 신선도).
 */
router.get('/routing/gates', asyncHandler(async (req: Request, res: Response) => {
    const days = parseDays(req.query.days, 30);
    const repo = new RoutingMetricsRepository(getPool());
    const [dispatchRow, byToolRows, toggleRows, tailRow, verifiabilityRows] = await Promise.all([
        repo.getOrchestrationDispatchSummary(days),
        repo.getOrchestrationByTool(days),
        repo.getOrchestrationToggleRecall(days),
        repo.getTailShadowSummary(days),
        repo.getTailShadowByVerifiability(days),
    ]);

    const exposedTurns = Number(dispatchRow.exposed_turns);
    const calledTurns = Number(dispatchRow.called_turns);
    const successTurns = Number(dispatchRow.success_turns);

    const totalDecisions = Number(tailRow.total_decisions);
    const tailDecisions = Number(tailRow.tail_decisions);

    res.json(success({
        days,
        orchestration: {
            totalTurns: Number(dispatchRow.total_turns),
            intentTurns: Number(dispatchRow.intent_turns),
            exposedTurns,
            calledTurns,
            successTurns,
            callRate: exposedTurns > 0 ? calledTurns / exposedTurns : 0,
            successRate: calledTurns > 0 ? successTurns / calledTurns : 0,
            // 병렬 위임 채택률(110) — 의도 매칭 턴 중 spawn_agents 를 실제 호출한 비율.
            spawnIntentTurns: Number(dispatchRow.spawn_intent_turns),
            spawnCalledTurns: Number(dispatchRow.spawn_called_turns),
            spawnAdoptionRate: Number(dispatchRow.spawn_intent_turns) > 0
                ? Number(dispatchRow.spawn_called_turns) / Number(dispatchRow.spawn_intent_turns) : 0,
            byTool: byToolRows.map((r) => ({
                tool: r.tool_called,
                turns: Number(r.turns),
                successTurns: Number(r.success_turns),
            })),
            toggles: toggleRows.map((r) => ({
                userMode: r.user_mode,
                turns: Number(r.turns),
                addonToolIntentTurns: Number(r.addon_tool_intent_turns),
                taskDelegateIntentTurns: Number(r.task_delegate_intent_turns),
            })),
        },
        tailShadow: {
            totalDecisions,
            tailDecisions,
            tailRate: totalDecisions > 0 ? tailDecisions / totalDecisions : 0,
            labeledDecisions: Number(tailRow.labeled_decisions),
            groundingFired: Number(tailRow.grounding_fired_decisions),
            groundingFixed: Number(tailRow.grounding_fixed_decisions),
            lastDecisionAt: tailRow.last_decision_at,
            byVerifiability: verifiabilityRows.map((r) => ({
                verifiability: r.verifiability,
                decisions: Number(r.decisions),
                tailDecisions: Number(r.tail_decisions),
            })),
        },
    }));
}));

/**
 * GET /api/metrics/routing/report?date=YYYY-MM-DD|latest
 * 주간 게이트 판정 리포트 HTML (관리자). 기본 latest.
 * monitoring/gate-report.ts 가 주 1회 생성한 스냅샷을 서빙 — 운영 지표라 공개 정적
 * 경로(schedule-publish) 대신 admin 인증 뒤에서만 노출한다.
 */
router.get('/routing/report', asyncHandler(async (req: Request, res: Response) => {
    const raw = String(req.query.date ?? 'latest');
    // 날짜 형식 강제 — 파일명으로 쓰이므로 경로 탈출을 원천 차단한다.
    const name = raw === 'latest' || /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
    if (!name) {
        throw new AppError('date 는 YYYY-MM-DD 또는 latest 여야 합니다.', 400, true, 'INVALID_DATE');
    }
    let html: string;
    try {
        html = await fsp.readFile(path.join(GATE_REPORT.DIR, `${name}.html`), 'utf8');
    } catch {
        throw new AppError('게이트 리포트가 아직 생성되지 않았습니다.', 404, true, 'REPORT_NOT_FOUND');
    }
    res.type('html').send(html);
}));

/**
 * GET /api/analytics
 * 종합 분석 대시보드
 */
router.get('/analytics', asyncHandler(async (req: Request, res: Response) => {
    const analytics = getAnalyticsSystem();
    res.json(success(analytics.getDashboard()));
}));

/**
 * GET /api/analytics/agents
 * 에이전트 성능 분석
 */
router.get('/analytics/agents', asyncHandler(async (req: Request, res: Response) => {
    const analytics = getAnalyticsSystem();
    res.json(success(analytics.getAgentPerformance()));
}));

/**
 * GET /api/analytics/behavior
 * 사용자 행동 분석
 */
router.get('/analytics/behavior', asyncHandler(async (req: Request, res: Response) => {
    const analytics = getAnalyticsSystem();
    res.json(success(analytics.getUserBehavior()));
}));

/**
 * GET /api/analytics/cost
 * 비용 분석
 */
router.get('/analytics/cost', asyncHandler(async (req: Request, res: Response) => {
    const analytics = getAnalyticsSystem();
    res.json(success(analytics.getCostAnalysis()));
}));

// ================================================
// 알림
// ================================================

/**
 * GET /api/alerts
 * 알림 히스토리 조회
 */
router.get('/alerts', asyncHandler(async (req: Request, res: Response) => {
    const alerts = getAlertSystem();
    const limit = parseInt(req.query.limit as string, 10) || PAGINATION.DEFAULT_LIMIT;
    res.json(success({ status: alerts.getStatus(), history: alerts.getAlertHistory(limit) }));
}));

// ================================================
// 캐시
// ================================================

/**
 * GET /api/cache/stats
 * 캐시 통계 조회
 *
 * 라우팅 캐시(에이전트 LLM 라우팅 결과)만 운영한다 — 응답 캐시는 2026-09-17 제거(사용자 간 응답 혼입 위험, 호출처 없음).
 */
router.get('/cache/stats', asyncHandler(async (req: Request, res: Response) => {
    const cache = getCacheSystem();
    res.json(success({
        routingCache: cache.getStats(),
    }));
}));

/**
 * POST /api/cache/clear
 * 캐시 초기화
 */
router.post('/cache/clear', requireAdmin, asyncHandler(async (req: Request, res: Response) => {
    const cache = getCacheSystem();
    cache.clear();
    res.json(success({ message: '캐시가 초기화되었습니다.' }));
}));

// 연결 풀 엔드포인트(/api/pool/stats) 제거됨 — OpenAI SDK 가 자체 connection 관리.

// ================================================
// 노드 지표·큐 깊이 (F24.4, 143)
// ================================================

/**
 * GET /api/metrics/gpu?hours=N — vLLM(선택: DCGM) 노드별 최신 스냅샷(stale 표시)과 KV 캐시·대기·실행 요청 추이.
 */
router.get('/gpu', asyncHandler(async (req: Request, res: Response) => {
    const { hours, bucketMinutes } = resolveSeriesWindow(req.query.hours);
    const series = await new NodeMetricsRepository(getPool())
        .series(['vllm_kv_cache_pct', 'vllm_requests_waiting', 'vllm_requests_running', 'dcgm_gpu_util'], hours, bucketMinutes)
        .catch(() => []);
    res.json(success({ enabled: NODE_METRICS.ENABLED, targets: resolveNodeMetricsUrls().length, nodes: getNodeMetricsStates(), hours, bucketMinutes, series }));
}));

/**
 * GET /api/metrics/queues?hours=N — 최근 큐 깊이 샘플(작업 큐 대기·실행·DB queued·오케스트레이터 job·vLLM 대기)과 추이.
 */
router.get('/queues', asyncHandler(async (req: Request, res: Response) => {
    const { hours, bucketMinutes } = resolveSeriesWindow(req.query.hours);
    const series = await new NodeMetricsRepository(getPool()).series([QUEUE_DEPTH_METRIC], hours, bucketMinutes).catch(() => []);
    res.json(success({ enabled: NODE_METRICS.ENABLED, current: getLastQueueDepth(), hours, bucketMinutes, series }));
}));

/**
 * GET /api/metrics/slo — SLO 4종 즉시 계산(목표·SLI·버짓 잔량·burn fast/slow·상태). 계산 실패 소스는 insufficient.
 * GET /api/metrics/slo/history?days=N — 일별 마지막 스냅샷(기본 30일, 상한 90일)
 */
router.get('/slo', asyncHandler(async (_req: Request, res: Response) => {
    const { targets, ttftThresholdMs } = resolveSloTargets();
    res.json(success({ computedAt: new Date().toISOString(), targets, ttftThresholdMs, evaluations: await computeSloEvaluations(getPool()) }));
}));

router.get('/slo/history', asyncHandler(async (req: Request, res: Response) => {
    const days = Math.min(parseDays(req.query.days, 30), SLO_LIMITS.HISTORY_MAX_DAYS);
    const rows = await new SloRepository(getPool()).dailyHistory(days).catch(() => []);
    res.json(success({ days, rows }));
}));

// ================================================
// 시스템 헬스
// ================================================

/**
 * GET /api/health
 * 시스템 헬스 체크
 */
router.get('/health', asyncHandler(async (req: Request, res: Response) => {
    const analytics = getAnalyticsSystem();
    const health = analytics.getSystemHealth();

    const statusCode = health.status === 'critical' ? 503 :
        health.status === 'degraded' ? 200 : 200;

    res.status(statusCode).json(success(health));
}));

export default router;
