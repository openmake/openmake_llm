"use client";

import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { Cpu, Loader2, RotateCcw, Save } from "lucide-react";
import {
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  Button,
  Badge,
  Input,
  NativeSelect,
} from "@/components/ui/primitives";
import type {
  ApiSuccess,
  ModelAssignmentsResponse,
  ModelSlotEffective,
  ModelSlotInfo,
} from "@openmake/shared-types";
import { ApiClient } from "@/lib/api-client";
import { fetchModels, type ModelEntry } from "@/lib/models-api";
import { useAppStore } from "@/lib/store";
import { useViewerKnown } from "@/lib/use-viewer-known";
import { cn } from "@/lib/utils";
import { toBcp47 } from "@/i18n/config";
import { useModelOptionNote } from "@/lib/model-unavailable";
import { useServerText } from "@/lib/server-error-text";
import {
  DEFAULT_VALUE,
  EMBED_FILL_REFRESH_MS,
  EMBED_SLOT_ID,
  GROUP_ORDER,
  LOCAL_MODEL_PREFIX,
  PARAM_VALUE_MAX_CHARS,
  SELECT_MIN_WIDTH_CLASS,
  slotAnchorId,
  slotControlId,
} from "./model-assignments-constants";
import { useSlotAnchor } from "./use-slot-anchor";
import { useErrorText } from "@/lib/error-text";
import { refreshModelSetupDependents } from "@/lib/model-setup-queries";
import { RoleModelFallbackRow } from "./role-model-fallback-row";
import { parseEmbedStatus } from "./embed-status";
import { EmbedStatusLine } from "./embed-status-line";
import { fitsSlot } from "./slot-model-kind";

/**
 * 모델 배정 — 역할별(ModelRole)·기능별(Capability) 배정을 합친 **단일 슬롯 배정** 화면.
 * 사용자 설정('모델' 탭)과 관리자 전역(/admin/model-roles)이 scope 만 달리해 같은 컴포넌트를 쓴다.
 * - kind='text' 슬롯은 채팅 가능 모델(usableOnly) 목록에서, kind='modality' 슬롯은 전체 목록에서 고른다
 *   (역할 배정은 소형·비채팅 모델을 걸렀고, 기능 배정은 임베딩·이미지 등 비채팅 모델도 골라야 하기 때문 —
 *    CLAUDE.md "역할 배정 모델 필터").
 * 계약: packages/shared-types/src/model-assignments.ts, 슬롯: apps/api/src/config/model-slots.ts.
 */
export function ModelAssignmentsSection({ scope }: { scope: "user" | "global" }) {
  const t = useTranslations("modelAssignments");
  const errorText = useErrorText();
  // "{time} 저장됨" 은 설정 화면의 저장 시각 문구를 같이 쓴다
  const tSettings = useTranslations("settings");
  const bcp47 = toBcp47(useLocale());
  const base =
    scope === "global"
      ? "/api/admin/model-assignments"
      : "/api/users/me/model-assignments";

  const currentUserId = useAppStore((st) => st.auth.currentUser?.id ?? null);
  const viewerKnown = useViewerKnown();
  // 키가 ["models"] 로 시작한다 — 외부 키 토글·삭제·등록의 invalidateQueries(["models"]) 가 배정·목록·effective 를 다시 읽게 한다
  // (mount 때 한 번만 읽으면 새로고침 전까지 "(목록에 없음)"·키 꺼짐 경고가 남았다)
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["models", "assignments", scope, currentUserId ?? "guest"],
    enabled: viewerKnown,
    queryFn: async () => ({ data: (await ApiClient.get<ApiSuccess<ModelAssignmentsResponse>>(base))?.data ?? null }),
    // 다시 읽기가 실패하면 남아 있는 옛 값이 "채우는 중"이어도 멈춘다 — 창을 다시 볼 때 읽는다
    refetchInterval: ({ state }) =>
      state.status !== "error" &&
      parseEmbedStatus(state.data?.data?.effective?.find((e) => e.slot === EMBED_SLOT_ID))?.state === "filling" &&
      EMBED_FILL_REFRESH_MS,
  });
  // 고를 모델 목록은 따로 읽는다 — 채우기의 진행을 다시 읽을 때마다 함께 부르지 않게 한다
  const lists = useQuery({
    queryKey: ["models", "assignable", currentUserId ?? "guest"],
    enabled: viewerKnown,
    queryFn: async () => {
      const [usable, all] = await Promise.all([fetchModels({ usableOnly: true }), fetchModels()]);
      return { textModels: usable.models, modalityModels: all.models };
    },
  });
  // 다시 읽기가 실패해도 직전 데이터를 유지한다(useQuery 기본) — 첫 읽기만 로딩 표시
  // 둘 다 읽기 전에는 그리지 않는다 — 목록이 없으면 배정한 모델이 모두 "(목록에 없음)" 으로 보인다
  const data = (lists.data && query.data?.data) ?? null;
  const textModels = lists.data?.textModels ?? [];
  const modalityModels = lists.data?.modalityModels ?? [];
  const loading = query.isPending || lists.isPending;
  // 저장 중인 슬롯 → 고른 값. 외부 모델은 저장 전에 서버가 실제로 호출해 보므로(최대 수십 초) 그 슬롯만 잠그고,
  // 그동안 고른 값을 보여 준다(옛 값으로 되돌아가면 "선택이 안 되는" 것처럼 보였다).
  const [pending, setPending] = useState<Record<string, string>>({});
  const [slotErrors, setSlotErrors] = useState<Record<string, string>>({});
  // 슬롯별 마지막 저장 성공 시각 — 고르면 바로 저장돼 저장 버튼이 없으므로 그 줄에 "저장됨" 을 남긴다.
  // 다음 저장을 시작하면 지우고(저장 중 문구로 바뀐다), 성공하면 새 시각, 실패하면 사유만 남는다.
  const [savedAt, setSavedAt] = useState<Record<string, string>>({});
  const loadError = query.error ?? lists.error;
  const error = loadError ? errorText(loadError, t("loadError")) : null;
  // 슬롯별 params 초안 — 사용자가 고친 값만 둔다(보여 줄 값 = 초안 ?? 서버 값). 배경 다시 읽기가 입력을 날리지 않고,
  // 저장 성공 뒤 그 슬롯의 초안만 지운다.
  const [paramDrafts, setParamDrafts] = useState<Record<string, Record<string, string>>>({});
  useSlotAnchor(!!data);

  const assignments = useMemo(
    () => new Map((data?.assignments ?? []).map((a) => [a.slot, a])),
    [data],
  );
  const effective = useMemo(
    () => new Map((data?.effective ?? []).map((e) => [e.slot, e])),
    [data],
  );

  /** 서버 params 위에 사용자가 고친 값을 얹은 화면 값 */
  function draftFor(slot: string): Record<string, string> {
    return { ...toStringMap(assignments.get(slot)?.params ?? {}), ...(paramDrafts[slot] ?? {}) };
  }

  /** 슬롯에 모델을 배정(fullId) 하거나 해제(DEFAULT_VALUE)한다. params 는 초안에서 비어있지 않은 값만 보낸다. */
  async function assign(slot: ModelSlotInfo, fullId: string) {
    setPending((p) => ({ ...p, [slot.id]: fullId }));
    setSlotErrors((prev) => omitKey(prev, slot.id));
    setSavedAt((prev) => omitKey(prev, slot.id));
    try {
      if (fullId === DEFAULT_VALUE) {
        if (assignments.has(slot.id)) await ApiClient.del(`${base}/${slot.id}`);
      } else {
        const params = compactParams(draftFor(slot.id));
        await ApiClient.put(`${base}/${slot.id}`, {
          model: fullId,
          ...(params ? { params } : {}),
        });
      }
      // 다시 읽기가 끝난 뒤에 초안을 지운다 — 먼저 지우면 읽는 동안 입력칸이 옛 서버 값으로 돌아가고,
      // 다시 읽기가 실패하면(refetch 는 throw 하지 않는다) 저장한 값 대신 옛 값이 남는다.
      refreshModelSetupDependents(queryClient);
      const refetched = await query.refetch();
      if (!refetched.isError) {
        setParamDrafts((d) => omitKey(d, slot.id));
      }
      // 저장은 끝났다 — 다시 읽기가 실패해도 저장 자체는 성공이다
      setSavedAt((prev) => ({ ...prev, [slot.id]: new Date().toLocaleTimeString(bcp47) }));
    } catch (e) {
      const message = errorText(e, t("saveFailed"));
      setSlotErrors((prev) => ({ ...prev, [slot.id]: message }));
    } finally {
      setPending((p) => omitKey(p, slot.id));
    }
  }

  function setParam(slot: string, key: string, value: string) {
    setParamDrafts((d) => ({ ...d, [slot]: { ...(d[slot] ?? {}), [key]: value } }));
  }

  // 서버 slots 는 화면 순서. 그룹 묶음 순서만 GROUP_ORDER 로 고정한다.
  const groups = GROUP_ORDER.map((group) => ({
    group,
    slots: (data?.slots ?? []).filter((s) => s.group === group),
  })).filter((g) => g.slots.length > 0);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Cpu className="h-4 w-4" aria-hidden />
          {t("title")}
        </CardTitle>
        <p className="mt-1 text-xs text-muted">
          {t(scope === "global" ? "descriptionGlobal" : "description")}
        </p>
        <p className="mt-0.5 text-xs text-muted">{t("autoSaveNote")}</p>
        <p className="mt-0.5 text-xs text-muted">{t("externalNote")}</p>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* 배정한 외부 모델을 못 쓸 때의 전환 방식 — 사용자 설정에만(관리자 기본값은 시스템 설정 ROLE_MODEL_FALLBACK_DEFAULT) */}
        {scope === "user" && <RoleModelFallbackRow />}
        {error && (
          <p className="text-sm text-danger" role="alert">
            {error}
          </p>
        )}

        {loading ? (
          <div className="flex items-center gap-2 text-sm text-muted">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            {t("loading")}
          </div>
        ) : groups.length === 0 ? (
          <p className="text-sm text-muted">{t("empty")}</p>
        ) : (
          <div className="space-y-5">
            {groups.map(({ group, slots }) => (
              <div key={group} className="space-y-2">
                <div>
                  <h4 className="text-sm font-medium text-fg">{t(`groups.${group}`)}</h4>
                  <p className="text-xs text-muted">{t(`groupDesc.${group}`)}</p>
                </div>
                <div className="@container space-y-2">
                  {slots.map((slot) => (
                    <SlotRow
                      key={slot.id}
                      scope={scope}
                      slot={slot}
                      models={(slot.kind === "modality" ? modalityModels : textModels).filter((m) => fitsSlot(slot, m.kind))}
                      assigned={assignments.get(slot.id)?.fullId ?? DEFAULT_VALUE}
                      eff={effective.get(slot.id)}
                      draft={draftFor(slot.id)}
                      saved={toStringMap(assignments.get(slot.id)?.params ?? {})}
                      pending={pending[slot.id]}
                      saveError={slotErrors[slot.id]}
                      savedLabel={
                        savedAt[slot.id] ? tSettings("savedAt", { time: savedAt[slot.id] }) : undefined
                      }
                      onAssign={(fullId) => void assign(slot, fullId)}
                      onParamChange={(key, v) => setParam(slot.id, key, v)}
                      onParamApply={() =>
                        void assign(slot, assignments.get(slot.id)?.fullId ?? DEFAULT_VALUE)
                      }
                      t={t}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
        {scope === "global" && !loading && (
          <p className="text-xs text-muted">{t("cacheNote")}</p>
        )}
      </CardContent>
    </Card>
  );
}

/* ── 한 슬롯 행 ─────────────────────────────────────────── */

const SOURCE_TONE = {
  user: "accent",
  global: "success",
  default: "neutral",
  none: "warn",
} as const;

function slotKey(id: string): string {
  return id.replace(/\./g, "_");
}

/**
 * 임베딩 슬롯은 코드 기본값이 없다(개인 → 전역만) — 빈 선택·초기화 문구를 scope 별 의미로 바꾼다.
 * 관리자: 해제 = 미배정, 개인: 해제 = 전역 배정 사용(실행 가능 여부는 서버 effective 가 판정한다). 다른 슬롯은 종전 문구.
 */
function emptyChoiceLabels(
  slotId: string,
  scope: "user" | "global",
  t: ReturnType<typeof useTranslations>,
): { option: string; reset: string } {
  if (slotId !== EMBED_SLOT_ID) return { option: t("defaultOption"), reset: t("resetLabel") };
  return scope === "global"
    ? { option: t("embedGlobalOption"), reset: t("embedGlobalResetLabel") }
    : { option: t("embedUserOption"), reset: t("embedUserResetLabel") };
}

function SlotRow({
  scope,
  slot,
  models,
  assigned,
  eff,
  draft,
  saved,
  pending,
  saveError,
  savedLabel,
  onAssign,
  onParamChange,
  onParamApply,
  t,
}: {
  scope: "user" | "global";
  slot: ModelSlotInfo;
  models: ModelEntry[];
  assigned: string;
  eff: ModelSlotEffective | undefined;
  draft: Record<string, string>;
  saved: Record<string, string>;
  /** 저장 중이면 고른 값 — 이 슬롯만 잠근다 */
  pending: string | undefined;
  saveError: string | undefined;
  /** 마지막 저장 성공 문구("{time} 저장됨") — 없으면 표시하지 않는다 */
  savedLabel: string | undefined;
  onAssign: (fullId: string) => void;
  onParamChange: (key: string, value: string) => void;
  onParamApply: () => void;
  t: ReturnType<typeof useTranslations>;
}) {
  const key = slotKey(slot.id);
  const label = t(`slots.${key}.title`);
  const empty = emptyChoiceLabels(slot.id, scope, t);
  const optionNote = useModelOptionNote();
  const unavailable = !slot.available;
  const embedStatus = slot.id === EMBED_SLOT_ID && !eff?.error ? parseEmbedStatus(eff) : null;
  const busy = pending !== undefined;
  const shown = pending ?? assigned;
  const dirty =
    assigned !== DEFAULT_VALUE && slot.paramKeys.length > 0 && !paramsEqual(saved, draft);

  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3 @xl:flex-row @xl:items-start @xl:justify-between">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span id={slotAnchorId(slot.id)} className="text-sm font-medium">{label}</span>
          {assigned !== DEFAULT_VALUE && (
            <Badge tone="accent" className="shrink-0 whitespace-nowrap">
              {t("assignedBadge")}
            </Badge>
          )}
          {/* 구조적 미가용(어댑터 없음·add-on 꺼짐)만 여기서 표시 — 해석 오류는 EffectiveLine 이 사유와 함께 낸다 */}
          {unavailable && !eff?.error && (
            <Badge tone="warn" className="shrink-0 whitespace-nowrap">
              {t("unavailableBadge")}
            </Badge>
          )}
        </div>
        <p className="text-xs text-muted">{t(`slots.${key}.description`)}</p>
        <EffectiveLine eff={eff} t={t} />
        {embedStatus && (
          <EmbedStatusLine status={embedStatus} external={!eff?.fullId?.startsWith(LOCAL_MODEL_PREFIX)} />
        )}
        {/* 저장 중 → 저장됨 이 한 요소에서 바뀌어 화면 읽기 프로그램이 바뀐 문구를 읽는다.
            고친 params 를 아직 적용하지 않았으면 "저장됨" 을 내린다(입력한 값이 저장된 것처럼 보이지 않게). */}
        {(busy || (savedLabel && !dirty)) && (
          <p className={cn("text-xs", busy ? "text-muted" : "text-success")} role="status">
            {busy
              ? t(pending === DEFAULT_VALUE || pending.startsWith(LOCAL_MODEL_PREFIX) ? "saving" : "checkingModel")
              : savedLabel}
          </p>
        )}
        {saveError && (
          <p className="break-words text-xs text-danger" role="alert">
            {saveError}
          </p>
        )}
        {slot.paramKeys.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {slot.paramKeys.map((pk) => (
              <Input
                key={pk}
                inputSize="sm"
                type="text"
                className="w-28 bg-surface-2 font-mono"
                placeholder={pk}
                title={pk}
                aria-label={`${label} ${pk}`}
                maxLength={PARAM_VALUE_MAX_CHARS}
                value={draft[pk] ?? ""}
                disabled={assigned === DEFAULT_VALUE || busy}
                onChange={(e) => onParamChange(pk, e.target.value)}
              />
            ))}
            {dirty && (
              <Button
                size="sm"
                variant="ghost"
                className="whitespace-nowrap"
                disabled={busy}
                onClick={onParamApply}
              >
                <Save className="h-4 w-4" aria-hidden />
                {t("paramsApply")}
              </Button>
            )}
            <span className="text-xs text-muted">{t("paramsHint")}</span>
          </div>
        )}
      </div>
      {/* 선택 상자는 가장 긴 모델 이름만큼 넓어진다 — 반을 넘지 않게 해 설명이 눌리지 않게 하고, 반이 최소 폭보다 좁은 카드에서는 위아래로 쌓는다 */}
      <div className="flex shrink-0 items-center gap-2 @xl:max-w-1/2">
        {busy && <Loader2 className="h-4 w-4 animate-spin text-muted" aria-hidden />}
        <NativeSelect
          className={`w-auto truncate ${SELECT_MIN_WIDTH_CLASS}`}
          value={shown}
          disabled={busy || unavailable}
          aria-label={label}
          id={slotControlId(slot.id)}
          onChange={(e) => onAssign(e.target.value)}
        >
          <option value={DEFAULT_VALUE}>{empty.option}</option>
          {/* 저장된 배정이 필터된 목록 밖이면 값을 보존하는 옵션을 덧붙인다(구 model-roles 규칙) */}
          {shown !== DEFAULT_VALUE && !models.some((m) => m.modelId === shown) && (
            <option value={shown}>
              {shown} {t("notInList")}
            </option>
          )}
          {models.map((m) => (
            <option key={m.modelId} value={m.modelId}>
              {m.name}
              {optionNote(m)}
            </option>
          ))}
        </NativeSelect>
        {assigned !== DEFAULT_VALUE && !busy && (
          <Button
            variant="ghost"
            size="sm"
            aria-label={empty.reset}
            title={empty.reset}
            onClick={() => onAssign(DEFAULT_VALUE)}
          >
            <RotateCcw className="h-4 w-4" aria-hidden />
          </Button>
        )}
      </div>
    </div>
  );
}

/** 실효 값 표시 — fullId + source 배지. 오류가 있으면 경고 문구. */
function EffectiveLine({
  eff,
  t,
}: {
  eff: ModelSlotEffective | undefined;
  t: ReturnType<typeof useTranslations>;
}) {
  const serverText = useServerText();
  if (!eff) return null;
  if (eff.error) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Badge tone="warn" className="shrink-0 whitespace-nowrap">
          {t("unavailableBadge")}
        </Badge>
        <span className="text-warn">
          {eff.code === "CAPABILITY_UNASSIGNED" ? t("unassigned") : serverText({ code: eff.code ?? null, message: eff.error, params: eff.errorParams })}
        </span>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
      <span className="break-all font-mono">{eff.fullId ?? "—"}</span>
      <Badge tone={SOURCE_TONE[eff.source]} className="shrink-0 whitespace-nowrap">
        {t(`source.${eff.source}`)}
      </Badge>
      {eff.keyPolicy === "actor-byok" && (
        <Badge tone="neutral" className="shrink-0 whitespace-nowrap">
          {t("actorByokBadge")}
        </Badge>
      )}
    </div>
  );
}

/* ── params 유틸 ────────────────────────────────────────── */

function omitKey<T>(map: Record<string, T>, key: string): Record<string, T> {
  const next = { ...map };
  delete next[key];
  return next;
}

function toStringMap(params: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(params ?? {})) out[k] = v == null ? "" : String(v);
  return out;
}

/** 비어 있지 않은(trim) 값만 남긴 params — PUT body 용. 없으면 undefined. */
function compactParams(draft: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!draft) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(draft)) {
    const s = v.trim();
    if (s) out[k] = s;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** 저장값과 초안이 같은지 (빈 값은 없는 것으로 취급) */
function paramsEqual(
  saved: Record<string, string> | undefined,
  draft: Record<string, string> | undefined,
): boolean {
  const a = compactParams(saved) ?? {};
  const b = compactParams(draft) ?? {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) if (a[k] !== b[k]) return false;
  return true;
}
