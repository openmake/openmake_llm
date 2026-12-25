"use client";

/**
 * 아티팩트 댓글 (F20.6, 147) — 목록·답글(1단계)·해결·삭제와 "모델에게 반영 요청".
 *
 * 반영 요청은 새 채널을 만들지 않고 댓글 본문을 인용한 요청문을 컴포저 드래프트(store.inputDraft)로 넣는다.
 * 본문은 마크다운 평문 — `Markdown`(rehype-raw 없음)으로 렌더한다. 실시간 갱신은 없고 동작 후 재조회한다.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Check, CornerDownRight, Loader2, Trash2, Wand2 } from "lucide-react";
import { ApiClient } from "@/lib/api-client";
import { useAppStore } from "@/lib/store";
import { isoOf, useDateFormat } from "@/lib/date-format";
import type { ApiSuccess } from "@openmake/shared-types";
import { Markdown } from "./markdown";
import { confirmDialog } from "@/lib/confirm-dialog";

interface CommentRow {
  id: string;
  version: number;
  user_id: string;
  parent_id: string | null;
  body: string | null;
  resolved_at: string | null;
  deleted: boolean;
  created_at: string;
}

const BODY_MAX = 4000;

/**
 * allowApply=false — 대화 밖(갤러리)에서는 반영 요청이 엉뚱한 세션의 컴포저로 들어가므로 숨긴다.
 * onCountChange — 불러온 댓글 수(삭제 제외)를 알린다. 패널 머리의 "댓글 N" 이 쓴다(레일이 열려 있을 때만 읽는다).
 */
export function ArtifactComments({
  sessionId,
  artifactId,
  title,
  allowApply = true,
  onCountChange,
}: {
  sessionId: string;
  artifactId: string;
  title: string;
  allowApply?: boolean;
  onCountChange?: (count: number) => void;
}) {
  const t = useTranslations("artifacts.comments");
  const date = useDateFormat();
  const myId = useAppStore((s) => (s.auth.currentUser?.id != null ? String(s.auth.currentUser.id) : null));
  const setInputDraft = useAppStore((s) => s.setInputDraft);
  const [rows, setRows] = useState<CommentRow[]>([]);
  const [canWrite, setCanWrite] = useState(false);
  const [loaded, setLoaded] = useState(false);
  // 상대 시각("방금" · "5분 전")의 기준 — 목록을 받은 시각
  const [loadedAt, setLoadedAt] = useState(() => new Date());
  const [text, setText] = useState("");
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const base = `/api/sessions/${encodeURIComponent(sessionId)}/artifacts/${encodeURIComponent(artifactId)}/comments`;

  const load = useCallback(async () => {
    try {
      const r = await ApiClient.get<ApiSuccess<{ comments: CommentRow[]; canWrite: boolean }>>(base);
      setRows(r?.data?.comments ?? []);
      setLoadedAt(new Date());
      setCanWrite(!!r?.data?.canWrite);
      setError(null);
    } catch {
      setError(t("loadFailed"));
    } finally {
      setLoaded(true);
    }
  }, [base, t]);
  useEffect(() => { setLoaded(false); setRows([]); void load(); }, [load]);

  const onCountRef = useRef(onCountChange);
  useEffect(() => { onCountRef.current = onCountChange; }, [onCountChange]);
  const liveCount = rows.filter((c) => !c.deleted).length;
  useEffect(() => { if (loaded) onCountRef.current?.(liveCount); }, [loaded, liveCount]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    try { await fn(); await load(); }
    catch { setError(t("actionFailed")); }
    finally { setBusy(false); }
  }

  const submit = () => run(async () => {
    await ApiClient.post(base, { body: text, ...(replyTo ? { parentId: replyTo } : {}) });
    setText(""); setReplyTo(null);
  });
  const toggleResolved = (c: CommentRow) => run(() => ApiClient.patch(`/api/artifact-comments/${c.id}`, { resolved: !c.resolved_at }));
  const remove = async (c: CommentRow) => { if (await confirmDialog({ message: t("deleteConfirm"), confirmLabel: t("delete"), tone: "danger" })) void run(() => ApiClient.del(`/api/artifact-comments/${c.id}`)); };
  const askModel = (c: CommentRow) => {
    const quoted = (c.body ?? "").split("\n").map((l) => `> ${l}`).join("\n");
    setInputDraft(`${t("applyPrompt", { title })}\n\n${quoted}\n`);
  };

  const topLevel = rows.filter((c) => !c.parent_id);
  const repliesOf = (id: string) => rows.filter((c) => c.parent_id === id);

  const item = (c: CommentRow, isReply: boolean) => {
    const author = c.user_id === myId ? t("me") : t("user", { id: c.user_id });
    return (
      <div key={c.id} className={isReply ? "ml-3 border-l border-border pl-2.5" : ""}>
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted">
          {isReply && <CornerDownRight aria-hidden className="h-3 w-3" />}
          <span aria-hidden className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-accent text-[10px] font-semibold text-accent-fg">
            {author.slice(0, 1).toUpperCase()}
          </span>
          <span className="text-[13px] font-medium text-fg">{author}</span>
          <span>· v{c.version}</span>
          {/* 시안 "사용자 · 방금" · "팀원 · 5분 전" — 정확한 시각은 title */}
          <span>· <time dateTime={isoOf(c.created_at)} title={date.full(c.created_at)}>{date.relative(c.created_at, loadedAt)}</time></span>
          {c.resolved_at && <span className="rounded bg-success-soft px-1 text-success">{t("resolved")}</span>}
        </div>
        {c.deleted ? (
          <p className="mt-1 text-xs italic text-muted">{t("deletedPlaceholder")}</p>
        ) : (
          <div className="mt-1 text-[13px] leading-normal text-fg-2 [&_p]:my-0.5"><Markdown content={c.body ?? ""} /></div>
        )}
        {!c.deleted && (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
            {allowApply && (
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2 py-0.5 text-fg-2 hover:bg-surface-2 hover:text-fg pointer-coarse:min-h-11"
                onClick={() => askModel(c)}
                title={t("applyHint")}
              >
                <Wand2 aria-hidden className="h-3 w-3" /> {t("apply")}
              </button>
            )}
            {canWrite && !isReply && (
              <button type="button" className="text-accent hover:underline pointer-coarse:min-h-11" onClick={() => setReplyTo(c.id)}>{t("reply")}</button>
            )}
            {canWrite && !isReply && (
              <button type="button" className="text-muted hover:text-fg disabled:opacity-50 pointer-coarse:min-h-11" onClick={() => toggleResolved(c)} disabled={busy}>
                {c.resolved_at ? t("unresolve") : t("resolve")}
              </button>
            )}
            {canWrite && (
              <button
                type="button"
                className="inline-flex items-center text-muted hover:text-danger disabled:opacity-50 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                onClick={() => void remove(c)}
                disabled={busy}
                aria-label={t("delete")}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!loaded ? (
          <Loader2 className="mx-auto my-3 h-4 w-4 animate-spin text-muted" />
        ) : topLevel.length === 0 ? (
          <p className="px-3.5 py-3 text-xs text-muted">{t("empty")}</p>
        ) : (
          topLevel.map((c) => (
            <div key={c.id} className="space-y-2.5 border-b border-border px-3.5 py-3">
              {item(c, false)}
              {repliesOf(c.id).map((r) => item(r, true))}
            </div>
          ))
        )}
        {error && <p className="px-3.5 py-2 text-xs text-danger" role="alert">{error}</p>}
      </div>
      {canWrite && (
        <div className="border-t border-border p-2.5">
          {replyTo && (
            <div className="mb-1 flex items-center justify-between text-xs text-muted">
              <span>{t("replying")}</span>
              <button type="button" className="hover:text-fg" onClick={() => setReplyTo(null)}>{t("cancelReply")}</button>
            </div>
          )}
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value.slice(0, BODY_MAX))}
            placeholder={t("placeholder")}
            aria-label={t("placeholder")}
            rows={1}
            // 한 줄 입력(34) — 시안 댓글 레일 입력(.x-input · 높이 34 · 13px · 모서리 8 · 입력 테두리, 포커스는 강조 선 + 3px 링).
            // 여러 줄은 그대로 쓸 수 있고 세로로 늘릴 수 있다.
            className="block min-h-[34px] w-full resize-y rounded-[var(--radius-element)] bg-surface px-2.5 py-2 text-[13px] leading-[1.4] text-fg ring-1 ring-inset ring-[color:var(--border-control)] focus:shadow-[0_0_0_3px_var(--accent-ring)] focus:outline-none focus:ring-accent"
          />
          <div className="mt-1 flex justify-end">
            <button
              type="button"
              disabled={busy || !text.trim()}
              onClick={submit}
              className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50 pointer-coarse:min-h-11"
            >
              {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />} {t("submit")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
