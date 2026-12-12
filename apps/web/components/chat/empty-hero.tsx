"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Brain, Columns2, Languages, MessagesSquare, Sparkles, Telescope } from "lucide-react";
import { useTranslations } from "next-intl";
import { Mark } from "@/components/brand/mark";
import { greetingNameOf } from "@/lib/greeting-name";
import { useAppStore } from "@/lib/store";

const QUICK_STARTS = [
  { icon: MessagesSquare, id: "summarize" },
  { icon: Telescope, id: "research" },
  { icon: Brain, id: "analyze" },
  { icon: Sparkles, id: "brainstorm" },
] as const;

export type DayPart = "morning" | "afternoon" | "evening" | "night";

/** 시간대가 시작하는 시각(0~23시) — 늦은 것부터 보고 처음 넘는 것을 고른다. 새벽(0~4시)은 밤이다. */
const DAY_PART_STARTS: readonly (readonly [number, DayPart])[] = [
  [22, "night"],
  [18, "evening"],
  [12, "afternoon"],
  [5, "morning"],
];

export function dayPartOf(hour: number): DayPart {
  return DAY_PART_STARTS.find(([start]) => hour >= start)?.[1] ?? "night";
}

/**
 * 새 대화의 빈 화면 — 이름 인사(시간대별)와 제목, 그리고 빠른 시작 카드.
 * 두 덩어리를 Fragment 로 돌려준다: 빈 화면에서는 채팅 무대(ChatStage)의 flex 자식이 되어 `order` 로 자리를 잡는다
 * (넓은 화면: 인사·제목 → 입력창 → 카드 → 이어서 하기 / 모바일: 인사·제목이 남는 높이를 채우고 카드는 입력창 바로 위 가로 줄).
 * 입력창(Composer)은 여기서 그리지 않는다 — 무대의 같은 자리에 둔 채 배치만 바뀐다(다시 마운트하면 소켓·임시 저장·첨부가 끊긴다).
 * 대화 목록 같은 서버 조회는 하지 않는다(메시지 목록 단독 시험에는 QueryClient 가 없다) — 이어서 하기는 RecentWork 가 맡는다.
 */
export function EmptyHero() {
  const t = useTranslations("chat");
  const setInputDraft = useAppStore((s) => s.setInputDraft);
  const isGuest = useAppStore((s) => !s.auth.currentUser);
  // 소셜 로그인 계정은 이름(username)이 이메일 주소라 `@` 앞부분만 부른다 — 이메일 전체를 인사에 드러내지 않는다
  const name = useAppStore((s) => greetingNameOf(s.auth.currentUser));
  // 시각은 브라우저에서만 안다 — 서버에서 그린 HTML 과 어긋나지 않게 마운트 뒤에 채운다
  const [hour, setHour] = useState<number | null>(null);
  useEffect(() => setHour(new Date().getHours()), []);
  const greeting = hour === null ? null : t(`emptyState.greeting.${dayPartOf(hour)}`);

  return (
    <>
      {/* 빈 화면 기둥 폭 — 시안 .x-hero-in 760(+ 좌우 16). 인사 · 입력창 · 빠른 시작 · 이어서 하기가 같은 양끝에 선다.
          넓은 화면: 제목 아래 30(시안 .x-greet), 위는 16 — 세로 가운데 맞춤의 나머지 여백은 무대(ChatStage)의 아래 여백이 맡는다 */}
      <div className="relative isolate order-first mx-auto flex w-full max-w-[49.5rem] shrink-0 flex-col items-center justify-center px-4 pb-6 pt-10 text-center max-md:flex-1 md:pb-7.5 md:pt-4">
        {/* 오로라 — 정지 상태(움직임 없음). 색은 토큰(--aurora-*)이 있으면 그것, 없으면 강조색을 옅게 */}
        <div aria-hidden className="pointer-events-none absolute left-1/2 top-1/2 -z-10 h-[20rem] w-[min(55rem,100vw)] -translate-x-1/2 -translate-y-1/2 opacity-95 blur-[36px]">
          <span className="absolute left-[12%] top-[18%] h-[62%] w-[46%] rounded-full bg-[radial-gradient(closest-side,var(--aurora-1,color-mix(in_srgb,var(--accent)_20%,transparent)),transparent)]" />
          <span className="absolute right-[10%] top-[24%] h-[58%] w-[44%] rounded-full bg-[radial-gradient(closest-side,var(--aurora-2,color-mix(in_srgb,var(--second)_16%,transparent)),transparent)]" />
          <span className="absolute left-[30%] top-[34%] h-[52%] w-[40%] rounded-full bg-[radial-gradient(closest-side,var(--aurora-3,color-mix(in_srgb,var(--accent)_12%,transparent)),transparent)]" />
        </div>
        <p className="mb-3 flex min-h-8 items-center gap-2.5 text-[15px] text-muted">
          {/* 인사 옆 캐릭터(시안 v2 — 모바일 28 · 넓은 화면 32px) — 장식이라 읽지 않는다, 쉬는 표정이고 움직이지 않는다 */}
          <Mark kind="core" state="idle" size={32} className="h-7 w-7 md:h-8 md:w-8" />
          {greeting && <span>{name ? t("emptyState.greetingNamed", { greeting, name }) : greeting}</span>}
        </p>
        <h2 className="font-display text-[1.875rem] font-semibold leading-[1.18] tracking-[-0.035em] text-fg md:text-[2.5rem]">
          {t.rich("emptyState.title", {
            grad: (chunks) => (
              <span className="bg-[linear-gradient(92deg,var(--fg)_30%,color-mix(in_srgb,var(--accent)_70%,var(--fg))_70%,color-mix(in_srgb,var(--second)_70%,var(--fg)))] bg-clip-text text-transparent">
                {chunks}
              </span>
            ),
          })}
        </h2>
        {/* 게스트 다국어 안내 — UI 언어가 Accept-Language 자동 감지라 방문자 언어로 렌더되어
            "이 언어로 물으면 이 언어로 답한다"를 그 자체로 보여준다(백엔드 language-policy 실동작). */}
        {isGuest && (
          <p className="mt-3 flex items-center gap-1.5 text-xs text-muted">
            <Languages className="h-3.5 w-3.5 shrink-0" aria-hidden />
            {t("emptyState.languageHint")}
          </p>
        )}
      </div>

      {/* 빠른 시작 — 시안 .x-sug. 넓은 화면은 입력창 아래 16(입력창 감싸개의 아래 여백 18 에서 2 를 겹친다) 4칸 줄,
          좁은 폭은 입력창 바로 위 가로 줄(시안 모바일 .x-sug — 아이콘 28 · 왼쪽 12 · 오른쪽 14 · 두 줄 사이 1).
          테두리는 안쪽 1px 고리(시안 inset box-shadow) — 상자 크기에 들어가지 않아 안쪽 여백이 시안 값 그대로다 */}
      <div
        data-testid="quick-starts"
        className="mx-auto flex w-full max-w-[49.5rem] shrink-0 gap-2 overflow-x-auto px-4 pb-2.5 [scrollbar-width:none] md:order-1 md:-mt-0.5 md:grid md:grid-cols-4 md:gap-2.5 md:overflow-visible md:pb-0"
      >
        {QUICK_STARTS.map((q) => (
          <button
            key={q.id}
            type="button"
            onClick={() => setInputDraft(t(`quickStarts.${q.id}.prompt`))}
            className="flex min-h-14 max-w-[15rem] shrink-0 items-center gap-2.5 rounded-lg bg-surface/70 py-2.5 pl-3 pr-3.5 text-left text-sm font-medium text-fg inset-ring inset-ring-border transition hover:bg-surface hover:shadow-2 hover:inset-ring-border-strong [[data-theme=dark]_&]:bg-surface-2/60 [[data-theme=dark]_&]:hover:bg-surface-2 motion-safe:md:hover:-translate-y-0.5 md:max-w-none md:flex-col md:items-start md:gap-2.75 md:px-3.5 md:pb-3.25 md:pt-3"
          >
            <q.icon className="box-content h-[18px] w-[18px] shrink-0 rounded-md bg-surface-2 p-1.25 text-muted [[data-theme=dark]_&]:bg-surface-3 md:p-1.5" aria-hidden />
            <span className="min-w-0 break-words">
              <span className="block leading-[1.45]">{t(`quickStarts.${q.id}.label`)}</span>
              {/* 설명 13/1.4 — 시안 .x-sug span. 좁은 폭은 한 줄(넘치면 말줄임) */}
              <span className="mt-px block text-[13px] font-normal leading-[1.4] text-muted max-md:truncate md:mt-0.75">{t(`quickStarts.${q.id}.description`)}</span>
            </span>
          </button>
        ))}
      </div>
    </>
  );
}

/** 빈 화면의 헤더 진입점 — 모델 비교(/compare). 대화가 시작되면 숨긴다. */
export function CompareEntry() {
  const t = useTranslations("chat");
  const empty = useAppStore((s) => s.chatHistory.length === 0);
  if (!empty) return null;
  return (
    <Link
      href="/compare"
      title={t("emptyState.compareHint")}
      // 시안 ghost sm — 높이 28 · 13px · 모서리 8(터치 44). 머리줄의 공유 · 아티팩트 단추와 같은 모양
      className="inline-flex min-h-7 items-center gap-1.5 rounded-[var(--radius-element)] px-2.5 text-[13px] font-medium text-fg-2 transition hover:bg-[var(--color-overlay-hover)] hover:text-fg pointer-coarse:min-h-11"
    >
      <Columns2 className="h-[15px] w-[15px] shrink-0" aria-hidden />
      <span className="max-sm:sr-only">{t("emptyState.compareCta")}</span>
    </Link>
  );
}
