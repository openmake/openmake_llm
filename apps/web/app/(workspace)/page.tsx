import { ArtifactPanel } from "@/components/chat/artifact-panel";
import { SourcesPanel } from "@/components/chat/sources-panel";
import { ArtifactToggle } from "@/components/chat/artifact-toggle";
import { ConversationShareButton } from "@/components/chat/conversation-share-button";
import { ChatContextBanners } from "@/components/chat/chat-context-banners";
import { ChatHeaderTitle } from "@/components/chat/chat-header-title";
import { ChatStage } from "@/components/chat/chat-stage";
import { CompareEntry } from "@/components/chat/empty-hero";

export default function ChatPage() {
  return (
    <div className="relative flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border px-5">
          <div className="min-w-0">
            <ChatHeaderTitle />
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <CompareEntry />
            <ConversationShareButton />
            <ArtifactToggle />
          </div>
        </header>

        <ChatContextBanners />

        {/* 메시지 목록·컨텍스트·입력창 — 빈 화면과 대화 중 배치를 바꿔도 입력창은 다시 마운트되지 않는다 */}
        <ChatStage />
      </div>

      <ArtifactPanel />
      <SourcesPanel />
    </div>
  );
}
