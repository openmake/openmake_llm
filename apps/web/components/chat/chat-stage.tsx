"use client";

import { Fragment } from "react";
import { MessageList } from "@/components/chat/message-list";
import { ActiveContext } from "@/components/chat/active-context";
import { Composer } from "@/components/chat/composer";
import { ChatScrollArea } from "@/components/chat/chat-scroll-area";
import { RecentWork } from "@/components/chat/recent-work";
import { useAppStore } from "@/lib/store";
import { cn } from "@/lib/utils";

/**
 * 채팅 무대 — 메시지 목록·현재 컨텍스트·입력창을 한 줄기로 둔다.
 *
 * 빈 화면(새 대화)에서는 인사·제목 → 가운데 뜬 입력창 → 빠른 시작 → 이어서 하기 순으로 세로 가운데에 모이고,
 * 대화가 시작되면 메시지 목록이 스크롤 영역을 차지하며 입력창은 아래로 내려간다.
 * ⚠️ 입력창(Composer)은 두 상태에서 **같은 자리(같은 부모·같은 key)** 에 있다 — 배치는 CSS(flex `order`·정렬)로만 바뀐다.
 * 다시 마운트하면 소켓·쓰던 글·첨부가 끊긴다(tests/web/chat-stage.test.tsx 가 고정). 바뀌는 것은 메시지 목록을 감싸는
 * 스크롤 영역뿐이다 — 빈 화면에서는 무대 자체가 스크롤 영역이고(작은 화면에서 넘칠 때), 대화 중에는 ChatScrollArea 다.
 */
export function ChatStage() {
  const empty = useAppStore((s) => s.chatHistory.length === 0);
  return (
    <div
      data-chat-stage={empty ? "empty" : "conversation"}
      // relative — 안쪽 absolute 요소(sr-only 등)가 셸 밖으로 새지 않게(shell-containing-block).
      // 빈 화면 넓은 폭의 아래 여백 56 = 시안 .x-hero 아래 40 + 인사 위 16(EmptyHero) — 가운데 맞춤이 시안과 같은 자리에 선다
      className={cn("relative flex min-h-0 flex-1 flex-col", empty && "overflow-y-auto overflow-x-hidden md:justify-center-safe md:pb-14")}
    >
      {empty ? (
        <Fragment key="messages">
          <MessageList />
        </Fragment>
      ) : (
        <ChatScrollArea key="messages">
          <MessageList />
        </ChatScrollArea>
      )}
      {/* 토스트가 아래 붙은 입력창과 그 머리의 컨텍스트 줄(에이전트·스킬 칩, 사용자 에이전트 해제 단추)을 비켜 그 위에 뜨게 하는
          표시(components/toast-host.tsx, 화면 폭과 상관없이) — 상자 없는 감싸개(contents)라 안의 것은 그대로 이 무대의 flex 자식으로
          배치된다. key 는 감싸개에 — 두 상태에서 같은 자리다. 컨텍스트 줄은 답이 오면 생기고 새 대화에서 사라진다(감싸개는 늘 있다) */}
      <div key="context" data-toast-clearance className="contents">
        <ActiveContext />
      </div>
      <div key="composer" data-toast-clearance className="contents">
        <Composer />
      </div>
      {empty && <RecentWork key="recent" />}
    </div>
  );
}
