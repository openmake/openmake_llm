import { ArtifactPanel } from "@/components/chat/artifact-panel";
import { SourcesPanel } from "@/components/chat/sources-panel";
import { ArtifactToggle } from "@/components/chat/artifact-toggle";
import { ConversationShareButton } from "@/components/chat/conversation-share-button";
import { ChatContextBanners } from "@/components/chat/chat-context-banners";
import { ChatHeaderTitle } from "@/components/chat/chat-header-title";
import { ChatStage } from "@/components/chat/chat-stage";
import { CompareEntry } from "@/components/chat/empty-hero";

export default function ChatPage() {
  // 루트는 fragment — 머리줄(shrink-0)과 아래 행(flex-1)이 <main>(h-dvh · flex-col)의 자식이 된다((workspace)/layout.tsx 계약)
  return (
    <>
      {/* 머리줄 — 시안 .x-top: 높이 52 · 선 없음 · 좌우 16/12. 제목은 시안 제목 단추(안쪽 여백 8)와 같은 x 에 둔다.
          오른쪽 단추는 시안 ghost sm(28 · 13px · 모서리 8, 터치 44) — 사이 4.
          화면 폭 전체에 걸친다 — 출처 · 아티팩트 패널은 이 아래에서 시작한다(시안 .x-srcpanel · .x-panel) */}
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-1.5 pl-4 pr-3">
        <div className="min-w-0 px-2">
          <ChatHeaderTitle />
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <CompareEntry />
          <ConversationShareButton />
          <ArtifactToggle />
        </div>
      </header>

      {/* 대화 열 + 패널 행 — relative: 넓은 화면 아티팩트 전체 화면(absolute inset-0)이 머리줄 아래 이 행을 채운다 */}
      <div className="relative flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <ChatContextBanners />

          {/* 메시지 목록·컨텍스트·입력창 — 빈 화면과 대화 중 배치를 바꿔도 입력창은 다시 마운트되지 않는다 */}
          <ChatStage />
        </div>

        <ArtifactPanel />
        <SourcesPanel />
      </div>
    </>
  );
}
