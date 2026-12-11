import { getTranslations } from "next-intl/server";
import { MessageList } from "@/components/chat/message-list";
import { ActiveContext } from "@/components/chat/active-context";
import { Composer } from "@/components/chat/composer";
import { ArtifactPanel } from "@/components/chat/artifact-panel";
import { SourcesPanel } from "@/components/chat/sources-panel";
import { ArtifactToggle } from "@/components/chat/artifact-toggle";
import { ConversationShareButton } from "@/components/chat/conversation-share-button";
import { ChatContextBanners } from "@/components/chat/chat-context-banners";
import { ChatScrollArea } from "@/components/chat/chat-scroll-area";
import { ChatHeaderTitle } from "@/components/chat/chat-header-title";

export default async function ChatPage() {
  const t = await getTranslations();
  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center justify-between border-b border-border px-5">
          <div className="min-w-0">
            <ChatHeaderTitle />
            <p className="truncate text-xs text-faint">{t("nav.items.chat")}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <ConversationShareButton />
            <ArtifactToggle />
            <span className="rounded-md bg-surface-2 px-2 py-1 font-mono text-xs text-muted">
              Instrument
            </span>
          </div>
        </header>

        <ChatContextBanners />

        <ChatScrollArea>
          <MessageList />
        </ChatScrollArea>

        <ActiveContext />
        <Composer />
      </div>

      <ArtifactPanel />
      <SourcesPanel />
    </div>
  );
}
