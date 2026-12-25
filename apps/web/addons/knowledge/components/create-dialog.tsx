"use client";

/**
 * Knowledge 생성 대화상자 — 이름(필수)·설명(선택). 성공 시 목록/사이드바를 무효화하고 콜백에 새 id 를 준다.
 * 색인 모델은 내 실효 임베딩 설정으로 고정된다 — capabilities.embedding(서버 판정)을 한 줄로 보이고,
 * 실행할 수 없는 상태면 경고만 한다(생성 버튼은 막지 않는다 — 서버가 412 로 판정한다).
 */
import { useId, useState } from "react";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useQueryClient } from "@tanstack/react-query";
import { Button, Dialog } from "@/components/ui/primitives";
import { knowledgeApi } from "../api";
import { qk } from "../constants";
import { embeddingBlock, embeddingErrorKey } from "../helpers";
import { useKnowledgeCapabilities } from "../use-capabilities";
import { blockedProps, EmbeddingBlockNotice, EmbeddingErrorText, toCodedError, type CodedError } from "./embedding-notice";
import { useErrorText } from "@/lib/error-text";

export function CreateSpaceDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated?: (spaceId: string) => void;
}) {
  const t = useTranslations("knowledge");
  const errorText = useErrorText();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<CodedError | null>(null);
  const caps = useKnowledgeCapabilities(open);
  const embedding = caps?.embedding ?? null;
  const block = embeddingBlock(caps);
  const blockId = useId();

  const reset = () => {
    setName("");
    setDescription("");
    setInstructions("");
    setError(null);
  };

  const submit = async () => {
    if (busy || block) return; // Enter 로도 보내지 않는다 — 까닭은 창 위쪽에 있다
    if (!name.trim()) {
      setError({ message: t("create.nameRequired") });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const space = await knowledgeApi.createSpace({
        name: name.trim(),
        description: description.trim() || undefined,
        instructions: instructions.trim() || undefined,
      });
      void queryClient.invalidateQueries({ queryKey: qk.spaces() });
      reset();
      onClose();
      onCreated?.(space.id);
    } catch (e) {
      const failed = toCodedError(e, t("serverError"), errorText);
      setError(failed);
      // 창을 연 뒤에 막혔다 — 다시 읽어 까닭을 보인다
      if (embeddingErrorKey(failed.code)) void queryClient.invalidateQueries({ queryKey: qk.capabilities() });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title={t("create.title")}>
      <div className="space-y-3">
        {/* 사이드바의 창은 화면을 옮겨도 남는다 — 설정으로 떠날 때 닫는다 */}
        {block && <EmbeddingBlockNotice id={blockId} code={block} action="create" onLeave={onClose} />}
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-fg-2">{t("create.nameLabel")}</span>
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void submit();
            }}
            placeholder={t("create.namePlaceholder")}
            className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-accent"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-fg-2">{t("create.descLabel")}</span>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={3}
            placeholder={t("create.descPlaceholder")}
            className="w-full resize-none rounded-md border border-border bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-accent"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-fg-2">{t("create.instructionsLabel")}</span>
          <textarea
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            rows={3}
            placeholder={t("create.instructionsPlaceholder")}
            className="w-full resize-none rounded-md border border-border bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-accent"
          />
        </label>
        {embedding && !block && (
          <p className="text-xs text-muted">
            {t("embedding.createNotice", { model: embedding.modelId })}
          </p>
        )}
        {error && error.code !== block && <EmbeddingErrorText error={error} onLeave={onClose} />}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {t("cancel")}
          </Button>
          <Button onClick={() => void submit()} disabled={!block && (busy || !name.trim())} {...blockedProps(block ? blockId : null)}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {t("create.submit")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
