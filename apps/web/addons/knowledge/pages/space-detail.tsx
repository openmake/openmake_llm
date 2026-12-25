"use client";

/**
 * /knowledge/[spaceId] 상세 — 이름·설명(canEdit 시 인라인 편집), 새 대화·자료 추가·기존 대화 연결,
 * 문서 상태(처리 중·재색인 중일 때만 폴링)·재시도·삭제, 대화 목록(열기·연결 해제), Space 삭제.
 * 색인 모델·상태(서버 판정 embedding)를 한 줄로 보이고, 서버 상태가 허락하면 "현재 설정 모델로 다시 색인" 을 연다.
 * ?doc=&chunk= 가 있으면 우측에 인용 미리보기 패널을 연다.
 * 레이아웃 계약: main(flex-col) 안에서 flex-1 행 — 왼쪽 스크롤 컬럼 + 오른쪽 인용 패널.
 */
import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Pencil,
  Check,
  X,
  Upload,
  MessageSquarePlus,
  Link2,
  Unlink,
  Trash2,
  Loader2,
  FileText,
  MessageSquare,
  RefreshCw,
} from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Badge, Button, Dialog } from "@/components/ui/primitives";
import { knowledgeApi } from "../api";
import { qk, PROCESSING_POLL_MS } from "../constants";
import { canOfferReindex, embeddingBlock, embeddingErrorKey, embeddingStatusKey, isProcessing, splitBlockedReasons, uploadBlock } from "../helpers";
import { useKnowledgeCapabilities } from "../use-capabilities";
import { blockedProps, EmbeddingBlockNotice, EmbeddingErrorText, toCodedError, type CodedError } from "../components/embedding-notice";
import { useErrorText } from "@/lib/error-text";
import { MODEL_SETUP_META } from "@/lib/model-setup-queries";
import { useSessionActions } from "../session-actions";
import { DocumentList } from "../components/document-list";
import { BindConversationDialog } from "../components/bind-picker";
import { CitationPanel } from "../components/citation-panel";
import { MemorySection } from "../components/memory-section";
import { confirmDialog } from "@/lib/confirm-dialog";

export function SpaceDetail({
  spaceId,
  docId,
  chunkId,
}: {
  spaceId: string;
  docId: string | null;
  chunkId: string | null;
}) {
  const t = useTranslations("knowledge");
  const errorText = useErrorText();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { openSession, startConversation } = useSessionActions();
  const fileRef = useRef<HTMLInputElement>(null);

  const noUploadId = useId();
  const noReindexId = useId();

  const [bindOpen, setBindOpen] = useState(false);
  const [editName, setEditName] = useState<string | null>(null);
  const [editDesc, setEditDesc] = useState<string | null>(null);
  const [editInstructions, setEditInstructions] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<CodedError | null>(null);
  const [uploading, setUploading] = useState(false);
  const [reindexOpen, setReindexOpen] = useState(false);
  const [reindexBusy, setReindexBusy] = useState(false);
  const [reindexError, setReindexError] = useState<CodedError | null>(null);
  const [citationOpen, setCitationOpen] = useState<boolean>(!!(docId && chunkId));

  const caps = useKnowledgeCapabilities();

  const { data: space, isLoading } = useQuery({
    queryKey: qk.space(spaceId),
    queryFn: () => knowledgeApi.getSpace(spaceId),
    retry: false,
    meta: MODEL_SETUP_META,
    refetchInterval: (q) => {
      const d = q.state.data;
      const busy = d && (d.embedding.status === "reindexing" || d.documents.some((doc) => isProcessing(doc.status)));
      return busy ? PROCESSING_POLL_MS : false;
    },
  });

  useEffect(() => setCitationOpen(!!(docId && chunkId)), [docId, chunkId]);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: qk.space(spaceId) });

  const saveName = async () => {
    const name = (editName ?? "").trim();
    if (name && space && name !== space.name) {
      await knowledgeApi.updateSpace(spaceId, { name });
      void invalidate();
      void queryClient.invalidateQueries({ queryKey: qk.spaces() });
    }
    setEditName(null);
  };

  const saveDesc = async () => {
    const description = (editDesc ?? "").trim();
    await knowledgeApi.updateSpace(spaceId, { description: description || null });
    void invalidate();
    setEditDesc(null);
  };

  const saveInstructions = async () => {
    const instructions = (editInstructions ?? "").trim();
    await knowledgeApi.updateSpace(spaceId, { instructions: instructions || null });
    void invalidate();
    setEditInstructions(null);
  };

  const onPickFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // 같은 파일 재선택 허용
    if (!file) return;
    setUploadError(null);
    if (caps && caps.maxFileBytes > 0 && file.size > caps.maxFileBytes) {
      setUploadError({ message: t("upload.tooLarge") });
      return;
    }
    setUploading(true);
    try {
      await knowledgeApi.uploadDocument(spaceId, file);
      void invalidate();
    } catch (err) {
      const e2 = toCodedError(err, t("serverError"), errorText);
      // 412(임베딩 키·미배정)는 코드별 안내 + 설정 열기 — EmbeddingErrorText 가 code 로 고른다
      setUploadError(e2.status === 409 || e2.code === "DUPLICATE_DOCUMENT" ? { message: t("upload.duplicate") } : e2);
      // 화면을 연 뒤에 막혔다 — 다시 읽어 까닭을 보이고 단추를 막는다
      if (embeddingErrorKey(e2.code)) {
        void invalidate();
        void queryClient.invalidateQueries({ queryKey: qk.capabilities() });
      }
    } finally {
      setUploading(false);
    }
  };

  const runReindex = async () => {
    setReindexBusy(true);
    setReindexError(null);
    try {
      await knowledgeApi.reindexSpace(spaceId);
      setReindexOpen(false);
      void invalidate();
      void queryClient.invalidateQueries({ queryKey: qk.spaces() });
    } catch (err) {
      setReindexError(toCodedError(err, t("serverError"), errorText));
    } finally {
      setReindexBusy(false);
    }
  };

  const unbind = async (sessionId: string) => {
    if (!(await confirmDialog({ message: t("conv.unbindConfirm"), confirmLabel: t("conv.unbind"), tone: "danger" }))) return;
    await knowledgeApi.unbindConversation(spaceId, sessionId);
    void invalidate();
  };

  const removeSpace = async () => {
    if (!space || !(await confirmDialog({ message: t("deleteSpaceConfirm", { name: space.name }), confirmLabel: t("deleteSpace"), tone: "danger" }))) return;
    await knowledgeApi.deleteSpace(spaceId);
    void queryClient.invalidateQueries({ queryKey: qk.spaces() });
    router.push("/knowledge");
  };

  const canEdit = space?.canEdit ?? false;
  const accept = caps?.supportedMimeTypes?.join(",");
  const embedding = space?.embedding;
  const offerReindex = !!space && canOfferReindex(space);
  const noUpload = canEdit ? uploadBlock(embedding, caps) : null;
  const noReindex = offerReindex ? embeddingBlock(caps) : null;
  // 색인이 없는 프로젝트는 둘 다 내 배정을 봐 까닭이 같다 — 알림 하나가 둘을 함께 말한다
  const sameBlock = !!noUpload && noUpload === noReindex;
  const uploadProps = { disabled: uploading, ...blockedProps(noUpload && noUploadId) };

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col">
        {/* 헤더 — 뒤로가기 + 이름(인라인 편집) + 주요 동작 */}
        <header className="flex flex-wrap items-center gap-2 border-b border-border px-5 py-3">
          <Link
            href="/knowledge"
            aria-label={t("back")}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-faint transition hover:bg-surface-3 hover:text-fg"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {editName !== null ? (
              <>
                <input
                  autoFocus
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void saveName();
                    if (e.key === "Escape") setEditName(null);
                  }}
                  className="min-w-0 flex-1 rounded-md border border-border bg-surface px-2 py-1 text-base font-bold text-fg outline-none focus:border-accent"
                />
                <button type="button" aria-label={t("save")} onClick={() => void saveName()} className="text-accent">
                  <Check className="h-4 w-4" />
                </button>
                <button type="button" aria-label={t("cancel")} onClick={() => setEditName(null)} className="text-faint">
                  <X className="h-4 w-4" />
                </button>
              </>
            ) : (
              <>
                <span className="mr-1 text-xl">{space?.icon || "📚"}</span>
                <h1 className="truncate text-lg font-bold text-fg">{space?.name ?? (isLoading ? "…" : t("notFound"))}</h1>
                {canEdit && (
                  <button
                    type="button"
                    aria-label={t("rename")}
                    onClick={() => setEditName(space?.name ?? "")}
                    className="shrink-0 text-faint transition hover:text-fg"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                )}
              </>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button size="sm" onClick={() => void startConversation(spaceId)}>
              <MessageSquarePlus className="h-4 w-4" />
              {t("newConversation")}
            </Button>
            {canEdit && (
              <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()} {...uploadProps}>
                {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                {t("upload.add")}
              </Button>
            )}
          </div>
          <input
            ref={fileRef}
            type="file"
            accept={accept}
            onChange={(e) => void onPickFile(e)}
            className="hidden"
          />
        </header>

        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-6">
          {/* 설명 */}
          <section>
            {editDesc !== null ? (
              <div className="space-y-2">
                <textarea
                  autoFocus
                  value={editDesc}
                  onChange={(e) => setEditDesc(e.target.value)}
                  rows={3}
                  className="w-full resize-none rounded-md border border-border bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-accent"
                />
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => void saveDesc()}>{t("save")}</Button>
                  <Button size="sm" variant="outline" onClick={() => setEditDesc(null)}>{t("cancel")}</Button>
                </div>
              </div>
            ) : (
              <div className="group flex items-start gap-2">
                <p className="text-sm text-muted">{space?.description || t("noDescription")}</p>
                {canEdit && (
                  <button
                    type="button"
                    aria-label={t("editDescription")}
                    onClick={() => setEditDesc(space?.description ?? "")}
                    className="shrink-0 text-faint opacity-0 transition group-hover:opacity-100 hover:text-fg"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}
          </section>

          {/* 지침 — 이 프로젝트 대화에 매 턴 주입되는 소유자 안내 */}
          <section className="space-y-2">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-fg">{t("instructions.title")}</h2>
              {canEdit && editInstructions === null && (
                <button
                  type="button"
                  aria-label={t("instructions.edit")}
                  onClick={() => setEditInstructions(space?.instructions ?? "")}
                  className="shrink-0 text-faint transition hover:text-fg"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {editInstructions !== null ? (
              <div className="space-y-2">
                <textarea
                  autoFocus
                  value={editInstructions}
                  onChange={(e) => setEditInstructions(e.target.value)}
                  rows={4}
                  placeholder={t("instructions.placeholder")}
                  className="w-full resize-none rounded-md border border-border bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-accent"
                />
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => void saveInstructions()}>{t("save")}</Button>
                  <Button size="sm" variant="outline" onClick={() => setEditInstructions(null)}>{t("cancel")}</Button>
                </div>
              </div>
            ) : (
              <p className="whitespace-pre-wrap text-sm text-muted">{space?.instructions || t("instructions.empty")}</p>
            )}
          </section>

          {/* 색인 모델·상태 — 서버 판정(embedding)을 그대로 그린다 */}
          {embedding && (
            <section className="space-y-1.5 text-xs">
              <div className="flex flex-wrap items-center gap-2 text-muted">
                <span className="break-all font-mono">
                  {embedding.index
                    ? t("embedding.indexModel", { model: embedding.index.modelId, dimension: embedding.index.dimension })
                    : t("embedding.notPinned")}
                </span>
                {embedding.status !== "ready" && (
                  <Badge tone={embedding.status === "reindexing" ? "accent" : "warn"} className="shrink-0 whitespace-nowrap">
                    {embedding.status === "reindexing" && <Loader2 className="h-3 w-3 animate-spin" />}
                    {t(embeddingStatusKey(embedding.status))}
                  </Badge>
                )}
                {offerReindex && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => { setReindexError(null); setReindexOpen(true); }}
                    {...blockedProps(noReindex && (sameBlock ? noUploadId : noReindexId))}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    {t("embedding.reindex")}
                  </Button>
                )}
              </div>
              {embedding.mismatch && embedding.effective && (
                <p className="text-warn">{t("embedding.mismatch", { model: embedding.effective.modelId })}</p>
              )}
            </section>
          )}

          {noReindex && !sameBlock && <EmbeddingBlockNotice id={noReindexId} code={noReindex} action="reindex" />}
          {noUpload && <EmbeddingBlockNotice id={noUploadId} code={noUpload} action={sameBlock ? "uploadReindex" : "upload"} />}
          {uploadError && uploadError.code !== noUpload && <EmbeddingErrorText error={uploadError} className="text-sm text-danger" />}
          {/* 플랫폼 사유만 — 임베딩 설정·키 사유는 위 공간 embedding 절이 공간 색인 기준으로 보인다 */}
          {caps && !caps.ready && splitBlockedReasons(caps.blockedReasons).platform.length > 0 && (
            <p className="rounded-md border border-warn/40 bg-warn-soft/30 px-3 py-2 text-xs text-warn">
              {t("notReadyNotice")}
            </p>
          )}

          {/* 문서 */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-1.5 text-sm font-semibold text-fg">
                <FileText className="h-4 w-4 text-muted" />
                {t("doc.section", { count: space?.documentCount ?? 0 })}
              </h2>
              {canEdit && (
                <Button size="sm" variant="ghost" onClick={() => fileRef.current?.click()} {...uploadProps}>
                  <Upload className="h-3.5 w-3.5" />
                  {t("upload.add")}
                </Button>
              )}
            </div>
            {space && <DocumentList spaceId={spaceId} documents={space.documents} canEdit={canEdit} blockedBy={noUpload ? noUploadId : null} />}
          </section>

          {/* 메모리 (수동) */}
          <MemorySection spaceId={spaceId} canEdit={canEdit} />

          {/* 대화 */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-1.5 text-sm font-semibold text-fg">
                <MessageSquare className="h-4 w-4 text-muted" />
                {t("conv.section", { count: space?.conversationCount ?? 0 })}
              </h2>
              <Button size="sm" variant="ghost" onClick={() => setBindOpen(true)}>
                <Link2 className="h-3.5 w-3.5" />
                {t("conv.bindExisting")}
              </Button>
            </div>
            {space && space.conversations.length === 0 ? (
              <p className="rounded-md border border-dashed border-border px-3 py-6 text-center text-sm text-faint">
                {t("noConversations")}
              </p>
            ) : (
              <ul className="space-y-1">
                {space?.conversations.map((c) => (
                  <li key={c.sessionId} className="group flex items-center gap-2 rounded-md border border-border px-3 py-2">
                    <button
                      type="button"
                      onClick={() => void openSession(c.sessionId, c.title ?? undefined)}
                      className="min-w-0 flex-1 truncate text-left text-sm text-fg-2 transition hover:text-fg"
                    >
                      {c.title || t("untitledConversation")}
                    </button>
                    <button
                      type="button"
                      aria-label={t("conv.unbind")}
                      onClick={() => void unbind(c.sessionId)}
                      className="shrink-0 text-faint opacity-0 transition group-hover:opacity-100 hover:text-danger"
                    >
                      <Unlink className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* 위험 구역 */}
          {canEdit && (
            <section className="border-t border-border pt-4">
              <Button variant="danger" size="sm" onClick={() => void removeSpace()}>
                <Trash2 className="h-4 w-4" />
                {t("deleteSpace")}
              </Button>
            </section>
          )}
        </div>
      </div>

      {citationOpen && docId && chunkId && (
        <CitationPanel spaceId={spaceId} chunkId={chunkId} onClose={() => setCitationOpen(false)} />
      )}

      <BindConversationDialog spaceId={spaceId} open={bindOpen} onClose={() => setBindOpen(false)} />

      <Dialog open={reindexOpen} onClose={() => setReindexOpen(false)} title={t("embedding.reindexConfirmTitle")}>
        <p className="text-sm text-muted">
          {t("embedding.reindexConfirmBody", {
            count: space?.documentCount ?? 0,
            model: embedding?.effective?.modelId ?? "",
          })}
        </p>
        {reindexError && <EmbeddingErrorText error={reindexError} className="mt-2 text-xs text-danger" />}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="outline" onClick={() => setReindexOpen(false)} disabled={reindexBusy}>
            {t("cancel")}
          </Button>
          <Button onClick={() => void runReindex()} disabled={reindexBusy}>
            {reindexBusy && <Loader2 className="h-4 w-4 animate-spin" />}
            {t("embedding.reindex")}
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
