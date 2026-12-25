import { Sidebar } from "@/components/sidebar";
import { MobileSidebar } from "@/components/mobile-sidebar";
import { WorkspaceMain } from "@/components/workspace-main";
import { CommandPalette } from "@/components/command-palette";
import { ToastHost } from "@/components/toast-host";
import { ConfirmHost } from "@/components/confirm-host";
import { RsiNotice } from "@/components/rsi-notice";
import { AccountProtectionNotice } from "@/components/account-protection-notice";

export default function WorkspaceLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    // ⚠️ relative 필수 — 기준(positioned) 조상이 없는 absolute 요소(sr-only 등)는 overflow-hidden 을
    // 빠져나와 문서(html) 높이를 늘린다. 그러면 메시지 목록 끝에서 굴린 휠이 문서로 이어져 셸 전체가
    // 위로 밀리고 아래가 빈 화면이 된다(2026-11-25 신고 — 긴 대화의 "답변 모델" sr-only).
    <div className="relative flex h-dvh overflow-hidden bg-app">
      {/* 신호 수집의 고지(한 번) — 맨 앞에 두어 떠 있는 동안 열리는 다른 대화상자가 그 위에 그려지게 한다 */}
      <RsiNotice />
      <div className="hidden lg:block">
        <Sidebar />
      </div>
      <MobileSidebar />
      {/*
        ⚠️ 레이아웃 계약 — 이 <main> 은 h-dvh + overflow-hidden 이다(채팅이 컴포저를 고정하고
        메시지 목록만 스크롤하는 전제). 따라서 **각 페이지가 스크롤 컨테이너를 직접 만들어야 한다**.
        쪽 화면은 쪽 틀을 루트로 둔다(components/ui/page-frame.tsx — 틀이 min-h-0 flex-1 overflow-y-auto):

            <PageFrame width="…">       ← 스크롤 영역 + 가운데 정렬 안쪽
              <PageHeader … />          ← 흐름 안(함께 스크롤)
              <PageTabs/AdminTabs />    ← 있으면
              <PageBody>…본문…</PageBody>
            </PageFrame>

        빠뜨리면 내용이 뷰포트 밖에서 통째로 잘리고 스크롤도 안 된다 — 화면엔 렌더되므로
        조용한 결함이다(2026-09-13 신고: /admin/model-roles 가 1,280×900 에서 1,314px 접근 불가.
        같은 부류로 /admin/schedules·/api-access 도 작은 창에서 잘렸다).
        틀 밖 화면(종전 PageHeader 띠 + PageBody)은 페이지 루트를 <div> 로 감싸면 flex-1 이 <main> 에 닿지 않으므로
        fragment(<>)를 쓴다 — PageFrame 은 그 자체가 <main> 의 직접 자식이라 루트로 둔다.
      */}
      {/* <main> — 좁은 화면에서 하단 탭바가 있는 화면만 그 높이만큼 아래를 비운다(채팅은 탭바 없음 — lib/mobile-shell) */}
      <WorkspaceMain>{children}</WorkspaceMain>
      {/* 시안 v2 — 명령 팔레트(⌘K, 열렸을 때만 그린다)·토스트 자리(notify)·확인 대화상자 자리(confirmDialog) */}
      <CommandPalette />
      <ToastHost />
      <AccountProtectionNotice />
      <ConfirmHost />
    </div>
  );
}
