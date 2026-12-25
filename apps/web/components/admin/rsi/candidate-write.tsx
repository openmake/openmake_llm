"use client";

/**
 * 후보 직접 쓰기 — 사이클을 기다리지 않고 관리자가 글을 써서 초안으로 올린다. 고를 수 있는 표면·종류·범위와 상한은 서버의 설정이 준다.
 * 서버는 사이클이 낸 후보와 같은 검사를 하고, 걸리면 까닭과 겹친 지침을 돌려준다 — 적은 글은 그대로 두고 고쳐 다시 올리게 한다.
 */
import { useId, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, PenLine } from "lucide-react";
import { Button, Card, CardContent, CardHeader, CardTitle, Input, NativeSelect, Textarea } from "@/components/ui/primitives";
import { RsiAdminApi, rsiKeys, rsiWriteRefusal, type RsiWriteOptions } from "@/lib/rsi-admin";
import { notify } from "@/lib/toast";
import { candidateHref } from "./candidate-queue";
import { ReasonList, useRefusalText, useRsiFormat } from "./rsi-ui";

const TOOL_GUIDE = "tool_guide";
const TASK_TYPE = "task_type";
const CANDIDATE_REF = "candidate:";
const EMPTY = { surface: "", kind: "", scopeType: "", scopeId: "", target: "", text: "", boundary: "", rationale: "" };
type Draft = typeof EMPTY;

/**
 * 범위 칸의 안내 — 코드 에이전트는 에이전트 이름이 둘뿐이고, 모델 이름을 사용자의 PC 에서 한 번 더 맞춰 본다(서버는 두 이름을 검사하지 않는다).
 * 견주는 모델 이름이 표면마다 다르다: 채팅은 모두 제공자를 붙이고(`local-llm:…`), 에이전트 작업은 붙이지 않고, 코드 에이전트는 외부 모델에만 붙인다.
 */
const scopeHint = (surface: string, type: string | undefined) =>
  surface === "code_agent" ? (type === "agent" ? "codeAgent" : "codeAgentModel") : type === "agent" ? "agent" : surface === "chat" ? "chatModel" : "model";

/** 그 길이 없는 서버면 아무것도 그리지 않는다 */
export function CandidateWrite() {
  const { t } = useRsiFormat();
  const { data: config } = useQuery({ queryKey: rsiKeys.config, queryFn: RsiAdminApi.config, staleTime: 0 });
  const [open, setOpen] = useState(false);
  // 접었다 펴도 적은 글이 남게 여기에 둔다
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const options = config?.manual_candidate;
  if (!options || options.surfaces.length === 0) return null;
  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button variant="outline" aria-expanded={open} className="pointer-coarse:h-11" onClick={() => setOpen(!open)}>
          <PenLine className="h-4 w-4" aria-hidden /> {t(open ? "write.close" : "write.open")}
        </Button>
      </div>
      {open && <WriteForm options={options} criticModel={config.critic_model ?? null} stopped={config.kill_switch} draft={draft} onDraft={setDraft} />}
    </div>
  );
}

function Field({ name, hint, children }: { name: string; hint?: string; children: (ids: { id: string; "aria-describedby"?: string }) => ReactNode }) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1.5 block text-xs font-medium text-fg">{name}</label>
      {children({ id, ...(hint ? { "aria-describedby": `${id}-hint` } : {}) })}
      {hint && <p id={`${id}-hint`} className="mt-1 text-xs text-muted">{hint}</p>}
    </div>
  );
}

function WriteForm({ options, criticModel, stopped, draft, onDraft }: { options: RsiWriteOptions; criticModel: string | null; stopped: boolean; draft: Draft; onDraft: (next: Draft) => void }) {
  const { t, label, int } = useRsiFormat();
  const refusalText = useRefusalText();
  const router = useRouter();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; reasons: string[]; matched: string[] } | null>(null);

  // 고른 것이 지금의 표면에 없으면 첫 것으로 — 표면을 바꾸면 종류와 범위도 함께 바뀐다
  const surface = options.surfaces.find((s) => s.surface === draft.surface) ?? options.surfaces[0];
  const kind = surface.kinds.find((k) => k.kind === draft.kind) ?? surface.kinds[0];
  const scopeType = surface.scope_types.find((s) => s === draft.scopeType) ?? surface.scope_types[0];
  const listed = scopeType === TASK_TYPE;
  const scopeId = listed ? surface.task_types.find((s) => s === draft.scopeId) ?? surface.task_types[0] ?? "" : draft.scopeId.trim();
  const target = kind.kind === TOOL_GUIDE ? draft.target.trim() : "";
  const written = { text: draft.text.trim(), boundary: draft.boundary.trim(), rationale: draft.rationale.trim() };
  const ready = scopeId !== "" && (kind.kind !== TOOL_GUIDE || target !== "") && Object.values(written).every((v) => v.length >= options.min_chars);
  // 보내는 동안 칸을 끄지 않고 바꾼 것만 받지 않는다 — 초점이 있던 칸이나 단추를 끄면 초점이 문서 맨 앞으로 떨어진다.
  // 글 칸은 읽기 전용이다. 고르는 칸은 읽기 전용이 없어 끈다 — 켜 두면 고른 값이 말없이 되돌아간다. 보내기는 단추나 글 칸에서 시작하므로 그때 초점은 고르는 칸에 없다
  const change = (next: Partial<Draft>) => { if (busy) return; onDraft({ ...draft, ...next }); setError(null); };
  const set = (key: keyof Draft) => (e: { target: { value: string } }) => change({ [key]: e.target.value });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy || stopped) return;
    setBusy(true);
    setError(null);
    try {
      const { id } = await RsiAdminApi.writeCandidate({ surface: surface.surface, kind: kind.kind, scope: { type: scopeType, id: scopeId }, ...(target ? { target } : {}), ...written });
      onDraft(EMPTY);
      notify({ message: t("write.saved"), tone: "success" });
      void client.invalidateQueries({ queryKey: rsiKeys.all });
      router.push(candidateHref(id));
    } catch (failure) {
      const refused = rsiWriteRefusal(failure);
      setError(refused ? { text: t("write.refused"), ...refused } : { text: refusalText(failure), reasons: [], matched: [] });
      setBusy(false);
    }
  };

  const held = { disabled: busy };
  const minimumId = useId();
  const minimum = t("write.minimum", { min: int(options.min_chars) });
  return (
    <Card data-testid="rsi-write">
      <CardHeader>
        <CardTitle>{t("write.title")}</CardTitle>
        <p className="mt-1 text-xs text-muted">{t("write.help")}</p>
      </CardHeader>
      <CardContent>
        {stopped && <p role="status" className="mb-4 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">{t("blocked.kill_switch")}</p>}
        <form onSubmit={(e) => void submit(e)}>
          <fieldset disabled={stopped} className="min-w-0 space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field name={t("detail.surface")}>
                {(ids) => <NativeSelect {...ids} {...held} name="surface" value={surface.surface} onChange={set("surface")}>{options.surfaces.map((s) => <option key={s.surface} value={s.surface}>{label("surfaces", s.surface)}</option>)}</NativeSelect>}
              </Field>
              <Field name={t("write.kind")}>
                {(ids) => <NativeSelect {...ids} {...held} name="kind" value={kind.kind} onChange={set("kind")}>{surface.kinds.map((k) => <option key={k.kind} value={k.kind}>{label("kinds", k.kind)}</option>)}</NativeSelect>}
              </Field>
              <Field name={t("write.scopeType")}>
                {(ids) => <NativeSelect {...ids} {...held} name="scopeType" value={scopeType} onChange={(e) => change({ scopeType: e.target.value, scopeId: "" })}>{surface.scope_types.map((s) => <option key={s} value={s}>{label("scopeTypes", s)}</option>)}</NativeSelect>}
              </Field>
              <Field name={t("detail.scope")} hint={listed ? undefined : t(`write.scopeHint.${scopeHint(surface.surface, scopeType)}`)}>
                {(ids) => listed
                  ? <NativeSelect {...ids} {...held} name="scopeId" className="font-mono" value={scopeId} onChange={set("scopeId")}>{surface.task_types.map((s) => <option key={s} value={s}>{s}</option>)}</NativeSelect>
                  : <Input {...ids} readOnly={busy} name="scopeId" className="font-mono" value={draft.scopeId} onChange={set("scopeId")} />}
              </Field>
              {kind.kind === TOOL_GUIDE && (
                <Field name={t("write.target")} hint={t("write.targetHint")}>
                  {(ids) => <Input {...ids} readOnly={busy} name="target" className="font-mono" value={draft.target} onChange={set("target")} />}
                </Field>
              )}
            </div>
            <Field name={t("write.text")} hint={`${t("write.textLimit", { chars: int(kind.max_chars), lines: int(kind.max_lines) })}${surface.max_bytes === null ? "" : ` ${t("write.byteLimit", { bytes: int(surface.max_bytes) })}`}`}>
              {(ids) => <Textarea {...ids} readOnly={busy} name="text" rows={4} maxLength={kind.max_chars} value={draft.text} onChange={set("text")} />}
            </Field>
            <Field name={t("write.boundary")} hint={t("write.boundaryHint")}>
              {(ids) => <Input {...ids} readOnly={busy} name="boundary" maxLength={kind.max_chars} value={draft.boundary} onChange={set("boundary")} />}
            </Field>
            <Field name={t("write.rationale")} hint={t("write.rationaleHint", { max: int(options.rationale_max_chars) })}>
              {(ids) => <Textarea {...ids} readOnly={busy} name="rationale" rows={2} maxLength={options.rationale_max_chars} value={draft.rationale} onChange={set("rationale")} />}
            </Field>
            <p data-testid="rsi-write-critique" className="text-xs text-fg-2">
              {t(options.critic_assigned ? "write.critiqueWillRun" : "write.critiqueWillSkip")}
              {criticModel !== null && ` ${t("write.criticModel", { model: criticModel })}`}
            </p>
            {error && (
              <div role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
                <p className="break-words">{error.text}</p>
                <ReasonList codes={error.reasons} />
                {error.matched.filter((ref) => ref.startsWith(CANDIDATE_REF)).map((ref) => ref.slice(CANDIDATE_REF.length)).map((id) => (
                  <Link key={id} href={candidateHref(id)} className="mr-2 mt-1 inline-block text-xs font-medium underline">{t("write.matched", { id })}</Link>
                ))}
              </div>
            )}
            <div className="flex flex-wrap items-center justify-end gap-3">
              {!ready && <p id={minimumId} className="text-xs text-muted">{minimum}</p>}
              <Button type="submit" disabled={!ready || stopped} aria-disabled={busy || undefined} aria-describedby={ready ? undefined : minimumId} className="pointer-coarse:h-11">
                {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} {t("write.submit")}
              </Button>
            </div>
          </fieldset>
        </form>
      </CardContent>
    </Card>
  );
}
