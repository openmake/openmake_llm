"use client";

/**
 * 설정 보기(읽기 전용) — 지금 서버가 쓰는 값과 그 환경변수 이름. 켜고 끄는 플래그 셋과 kill-switch 는 시스템 설정에서, 나머지는 서버 환경변수로 바꾼다.
 */
import type { ReactNode } from "react";
import Link from "next/link";
import type { UseQueryResult } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, StatusBadge, Table, Td, Th } from "@/components/ui/primitives";
import type { RsiConfig } from "@/lib/rsi-admin";
import { RsiQuery, useRsiFormat } from "./rsi-ui";

export function SettingsView({ query }: { query: UseQueryResult<RsiConfig | null> }) {
  return <RsiQuery query={query}>{(config) => <Settings config={config} />}</RsiQuery>;
}

function Settings({ config: c }: { config: RsiConfig }) {
  const { t, label, int, canaryLimits } = useRsiFormat();
  /** 서버가 주지 않은 값을 "꺼짐"으로 적지 않는다 */
  const flag = (on: boolean | null | undefined) => (typeof on === "boolean" ? <StatusBadge tone={on ? "success" : "neutral"} label={t(on ? "on" : "off")} /> : "—");
  const days = (n: number) => t("settings.days", { days: int(n) });
  const count = (n: number) => t("settings.tokens", { count: int(n) });
  const { canary_limits: limits, proposal_limits: proposals } = c;
  /** [문구 키, 환경변수(없으면 코드에 고정된 값), 값] */
  const rows: Array<[string, string | null, ReactNode]> = [
    ["notice", "RSI_NOTICE_ENABLED", flag(c.notice_enabled)],
    ["enabled", "RSI_ENABLED", flag(c.enabled)],
    ["cycle", "RSI_CYCLE_ENABLED", flag(c.cycle_enabled)],
    ["injection", "RSI_INJECTION_ENABLED", flag(c.injection_enabled)],
    ["codeAgentSurface", "RSI_CODE_AGENT_SURFACE_ENABLED", flag(c.code_agent_surface)],
    ["killSwitch", "RSI_KILL_SWITCH", flag(c.kill_switch)],
    ["replacesF2", "RSI_REPLACE_F2", flag(c.replaces_f2)],
    ["autoPromote", "RSI_AUTO_PROMOTE", flag(c.auto_promote)],
    ["singleOrgEvidence", "RSI_ALLOW_SINGLE_ORG_EVIDENCE", flag(c.allows_single_org_evidence)],
    ["skillRevisions", "RSI_PROPOSE_SKILL_REVISIONS", flag(c.proposes_skill_revisions)],
    ["manualSecondApprover", "RSI_MANUAL_SECOND_APPROVER", flag(c.manual_second_approver)],
    ["manualCritiqueTokens", "RSI_MANUAL_CRITIQUE_DAILY_TOKENS", c.manual_critique_daily_tokens === undefined ? "—" : count(c.manual_critique_daily_tokens)],
    ["cycleBudget", "RSI_CYCLE_BUDGET_TOKENS", count(c.cycle_budget_tokens)],
    ["evalBudgetTask", "RSI_EVAL_BUDGET_AGENT_TASK_TOKENS", count(c.eval_budget_tokens.agent_task)],
    ["evalBudgetChat", "RSI_EVAL_BUDGET_CHAT_TOKENS", count(c.eval_budget_tokens.chat)],
    ["evalBudgetCodeAgent", "RSI_EVAL_BUDGET_CODE_AGENT_TOKENS", count(c.eval_budget_tokens.code_agent)],
    ["ttl", "RSI_CANDIDATE_TTL_DAYS", days(c.candidate_ttl_days)],
    ["evidenceRetention", "RSI_EVIDENCE_RETENTION_DAYS", days(c.evidence_retention_days)],
    ["draftRetention", "RSI_RUBRIC_DRAFT_RETENTION_DAYS", days(c.rubric_draft_retention_days)],
    ["canaryStages", "RSI_CANARY_STAGES", c.canary_stages.map((s) => label("steps", `canary:${s}`)).join(" → ") || "—"],
    ["canaryLimits", null, limits ? canaryLimits(limits) : "—"],
    ["proposalLimits", null, proposals ? t("settings.proposals", { cycle: int(proposals.max_per_cycle), pending: int(proposals.max_pending) }) : "—"],
  ];
  return (
    <Card data-testid="rsi-settings">
      <CardHeader>
        <CardTitle>{t("settings.title")}</CardTitle>
        <p className="mt-0.5 text-xs text-muted">{t("settings.readOnly")} <Link href="/admin/system-settings" className="font-medium text-accent hover:underline">{t("openSystemSettings")}</Link></p>
      </CardHeader>
      <CardContent>
        <Table>
          <thead><tr><Th>{t("settings.name")}</Th><Th>{t("settings.value")}</Th><Th>{t("settings.env")}</Th></tr></thead>
          <tbody>
            {rows.map(([key, env, value]) => (
              <tr key={key}>
                <Td className="min-w-44 text-xs">{t(`settings.rows.${key}`)}</Td>
                <Td className="text-sm text-fg">{value}</Td>
                <Td className="text-xs text-muted">{env ? <code>{env}</code> : t("settings.fixed")}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </CardContent>
    </Card>
  );
}
