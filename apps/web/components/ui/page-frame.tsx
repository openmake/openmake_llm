"use client";

/**
 * 쪽 화면 틀 — 시안 v2 `.x-page` · `.x-page-in` · `.x-ph1`(design/web-app-mockup/assets/v2/app.css:389–395, 모바일 :552–553).
 *
 * 시안은 기록 · 확장 · 설정 · 관리자 · 에이전트 작업을 "가운데 정렬된 쪽" 으로 그린다(워크스페이스의 다른 쪽 화면도 같은 틀을 쓴다 —
 * 화면을 오갈 때 머리 모양이 달라지지 않게. 채팅 · 모델 비교처럼 화면 전체를 쓰는 화면은 틀 밖):
 *   - 스크롤 영역(`.x-page`)의 여백 28/40, 그 위 52px 빈 머리줄 → 제목 y80. 모바일은 여백 16.
 *   - 안쪽(`.x-page-in`)은 최대 폭(화면마다 960 · 1000 · 1040 · 1120)으로 가운데 정렬.
 *   - 머리(`.x-ph1`)는 스크롤 흐름 안에 있다 — 제목 26/1.2(모바일 24) · 설명 14 · 오른쪽 동작, 아래 18, 선 없음.
 *
 * 쓰는 법 — `PageFrame` 이 스크롤 컨테이너(layout.tsx 계약: `min-h-0 flex-1 overflow-y-auto`)를 만들고,
 * 그 안의 `PageHeader` · `PageBody` · 허브 탭(`AdminTabs` · `PageTabs`)은 틀 안에 있는지(`useInPageFrame`)를 보고
 * 흐름 안 모양으로 바뀐다. 그래서 관리자처럼 레이아웃(또는 add-on catch-all)이 `PageFrame` 으로 감싸기만 하면
 * 안쪽 화면은 손대지 않아도 같은 틀을 받는다 — Base 는 그 안에 어떤 add-on 화면이 오는지 알 필요가 없다.
 * 틀 밖의 `PageHeader` · `PageBody` 는 종전 모양(화면 폭 머리 띠 + 1152 본문)을 그대로 쓴다.
 *
 * 이 파일이 "use client" 인 이유: 서버 컴포넌트인 레이아웃 · catch-all 페이지가 `PageFrame` 을 import 한다(context 는 클라이언트에서만).
 */
import * as React from "react";
import { cn } from "@/lib/utils";

const PageFrameContext = React.createContext(false);

/** 이 요소가 `PageFrame` 안에 있는가 — 흐름 안 머리 · 탭 모양을 고를 때 */
export function useInPageFrame(): boolean {
  return React.useContext(PageFrameContext);
}

/** 안쪽 최대 폭 — 시안 `.x-page-in`(기본 960)과 화면마다 덮어쓴 값(pages.js) */
export type PageFrameWidth = "default" | "form" | "catalog" | "wide";
const PAGE_FRAME_WIDTH: Record<PageFrameWidth, string> = {
  /** 960 — 대화 기록 · 딥 리서치(시안 `.x-page-in` 기본값), 한 열 흐름(설치) */
  default: "max-w-[960px]",
  /** 1000 — 설정 */
  form: "max-w-[1000px]",
  /** 1040 — 확장 */
  catalog: "max-w-[1040px]",
  /**
   * 1120 — 관리자 · 에이전트 작업(시안), 그리고 시안에 없는 표 · 격자 · 차트 화면(아티팩트 · 승인 대기 · 사용량 ·
   * 개발자 허브 · 커스텀 에이전트 · 조직 배포 · 지식). 1440 에서 안쪽 1096 — 종전 본문(1128)보다 32 만 좁아 열 수가 그대로다.
   */
  wide: "max-w-[1120px]",
};

/**
 * 쪽 화면의 스크롤 컨테이너 + 가운데 정렬 안쪽.
 * - 여백: 모바일 16(시안 `.x-app.m .x-page`) · 640–1023 은 종전 24 · 데스크톱(lg)은 좌우 40, 위 80(52 빈 머리줄 + 28), 아래 28.
 *   아래 여백은 모바일에서도 24 로 둔다 — 설정 저장 막대(sticky -bottom-3)가 스크롤 영역 아래 여백만큼 위에서 멈추므로 종전 틈을 지킨다.
 * - `relative` — 기준 조상이 없는 absolute 요소(sr-only 등)가 문서 높이를 늘리지 않게(CLAUDE.md 페이지 스크롤 · #1979).
 * className 은 안쪽 폭 컨테이너에 붙는다.
 */
export function PageFrame({
  width = "default",
  className,
  children,
}: {
  width?: PageFrameWidth;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <PageFrameContext.Provider value={true}>
      <div data-page-frame="" className="relative min-h-0 flex-1 overflow-y-auto px-4 pb-6 pt-4 sm:px-6 sm:pt-6 lg:px-10 lg:pb-7 lg:pt-20">
        <div className={cn("mx-auto w-full", PAGE_FRAME_WIDTH[width], className)}>{children}</div>
      </div>
    </PageFrameContext.Provider>
  );
}

/* ── PageBody ───────────────────────────────────────────── */
/**
 * 워크스페이스 페이지의 스크롤 컨테이너 — layout.tsx 계약(각 페이지가 스크롤 영역을 직접 만든다)에
 * 맞춰 `min-h-0 flex-1 overflow-y-auto p-6` 로 세우고 본문을 `mx-auto w-full max-w-6xl`(1152px)로 가운데 정렬한다.
 * 전 페이지가 같은 최대 폭·24px 패딩을 공유하도록 이 하나를 쓴다(채팅·비교 등 full-bleed 화면 제외).
 * className 은 안쪽 폭 컨테이너에 붙는다(space-y-* 등 본문 간격 지정용).
 * `PageFrame` 안에서는 스크롤 · 여백 · 폭을 틀이 이미 맡으므로 className 만 단 블록이 된다(스크롤 영역을 겹쳐 만들지 않는다).
 */
export function PageBody({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  if (useInPageFrame()) return <div className={className}>{children}</div>;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-6">
      <div className={cn("mx-auto w-full max-w-6xl", className)}>{children}</div>
    </div>
  );
}

/* ── PageHeader ─────────────────────────────────────────── */
/**
 * 쪽 머리 — 제목 · 설명 · 오른쪽 동작.
 * - `PageFrame` 안: 시안 `.x-ph1` — 흐름 안, 아래 18, 선 없음. 동작은 아래 끝에 맞춘다(items-end).
 *   제목 칸은 14rem 아래로는 줄지 않는다 — 좁은 폭에서 동작이 짧으면(단추 하나) 시안처럼 제목 옆에 남고,
 *   동작이 길면(작업 실패 때 단추 넷 등) 다음 줄 오른쪽으로 내려가 제목이 단추 옆에서 몇 줄로 꺾이지 않는다.
 *   제목 굵기는 전역 h1 규칙(--fw-heading: 라이트 600 · 다크 500, 시안 `html[data-theme=dark] .x-ph1 h1`)을 따른다.
 * - 틀 밖: 종전 화면 폭 머리 띠(아래 선).
 * `badge` 는 제목 바로 옆(시안 관리자 "관리자 전용"). 제목(h1) 밖에 둬 제목의 접근 이름은 그대로다.
 * `description` 은 글이면 문단, 요소면(상태 배지 줄 등) 같은 글자 모양의 블록으로 그린다.
 * `actionsClassName` 은 틀 안 동작 칸에 더하는 클래스 — 예: `max-sm:ml-0` 은 좁은 폭에서 동작이 다음 줄로 내려갔을 때
 *   왼쪽부터 놓는다(제목 칸이 남는 폭을 채우므로 제목 옆에 남을 때는 그대로 오른쪽 끝이다).
 */
export function PageHeader({
  title,
  description,
  actions,
  badge,
  actionsClassName,
}: {
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  badge?: React.ReactNode;
  actionsClassName?: string;
}) {
  const framed = useInPageFrame();
  const hasDescription = description !== undefined && description !== null && description !== "";
  if (framed) {
    const descriptionClass = "mt-1 break-words text-sm leading-[1.45] text-muted";
    return (
      <div data-page-header="" className="mb-[18px] flex flex-wrap items-end gap-3">
        <div className="min-w-0 max-w-full flex-[1_1_14rem]">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h1 className="min-w-0 break-words font-display text-[24px] leading-[1.2] tracking-[-0.03em] text-fg sm:text-[26px]">{title}</h1>
            {badge}
          </div>
          {hasDescription && (typeof description === "string"
            ? <p className={descriptionClass}>{description}</p>
            : <div className={descriptionClass}>{description}</div>)}
        </div>
        {actions && <div data-page-actions="" className={cn("ml-auto flex flex-wrap items-center gap-2", actionsClassName)}>{actions}</div>}
      </div>
    );
  }
  const legacyDescriptionClass = "mt-1 break-words text-sm text-muted sm:truncate";
  const legacyTitle = <h1 className="min-w-0 break-words font-display text-[26px] font-semibold leading-tight tracking-[-0.03em] text-fg sm:truncate">{title}</h1>;
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 border-b border-border px-4 py-5 sm:flex-nowrap sm:px-6">
      <div className="min-w-0 max-w-full">
        {badge ? <div className="flex min-w-0 items-center gap-2.5">{legacyTitle}{badge}</div> : legacyTitle}
        {hasDescription && (typeof description === "string"
          ? <p className={legacyDescriptionClass}>{description}</p>
          : <div className={legacyDescriptionClass}>{description}</div>)}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 sm:shrink-0">{actions}</div>}
    </div>
  );
}
