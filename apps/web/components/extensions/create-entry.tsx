"use client";

/**
 * 확장 "만들기" 탭의 입구 — 카드 몇 장 + 주소로 가져오기 줄(시안 v2 .x-create, X8).
 * 카드는 입구만 바꾼다: 누르면 지금의 만들기 폼을 그대로 연다 — 켜진 확장 기능이 내놓은 만들기 패널(유형별, `?view=create&type=`)과
 * 커스텀 에이전트 만들기(`/custom-agents?create=1`). 아래 줄은 머리의 "주소로 설치"와 같은 설치 창을 연다.
 * Base 는 어떤 확장 기능인지 모른다 — 패널의 유형(skill · plugin · mcp)만 보고 카드 글자를 고른다.
 */
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Bot, FileCode2, Package, Plug, Wand2, type LucideIcon } from "lucide-react";
import { Button } from "@astryxdesign/core/Button";
import { extensionWorkspacePath, type ExtensionType } from "@/lib/extensions-workspace";

/** 커스텀 에이전트 만들기 폼을 바로 여는 주소 */
export const CUSTOM_AGENT_CREATE_HREF = "/custom-agents?create=1";

const TYPE_ICONS: Record<ExtensionType, LucideIcon> = { skill: Wand2, plugin: Package, mcp: Plug };

/** 시안 .x-create .x-card — 안쪽 18 · 사이 8 · 아이콘 36(accent-soft) · 이름 15/600 · 설명 13/1.5 · "만들기" 단추 */
const CARD =
  "grid content-start gap-2 rounded-[var(--radius-container)] bg-surface p-[18px] ring-1 ring-inset ring-border transition-[box-shadow,transform] hover:-translate-y-px hover:shadow-2 hover:ring-border-strong";
const ICON = "grid h-9 w-9 place-items-center rounded-[var(--radius-container)] bg-accent-soft text-accent";
const ACTION =
  "mt-1 inline-flex h-7 w-fit items-center rounded-[var(--radius-element)] px-2.5 text-[13px] font-medium text-fg ring-1 ring-inset ring-border-strong transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-coarse:h-11";

export function CreateEntry({ types, onImport }: { types: readonly ExtensionType[]; onImport: () => void }) {
  const t = useTranslations("extensionWorkspace.createEntry");
  const cards: { key: string; Icon: LucideIcon; title: string; description: string; href: string }[] = [
    ...types.map((type) => ({
      key: type,
      Icon: TYPE_ICONS[type],
      title: t(`${type}.title`),
      description: t(`${type}.description`),
      href: extensionWorkspacePath({ view: "create", type }),
    })),
    { key: "agent", Icon: Bot, title: t("agent.title"), description: t("agent.description"), href: CUSTOM_AGENT_CREATE_HREF },
  ];
  return (
    <div className="space-y-3" data-create-entry="">
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {cards.map(({ key, Icon, title, description, href }) => (
          <li key={key} data-create-card={key} className={CARD}>
            <span aria-hidden className={ICON}>
              <Icon className="h-[18px] w-[18px]" />
            </span>
            <h3 className="text-[15px] font-semibold text-fg">{title}</h3>
            <p className="text-[13px] leading-normal text-fg-2">{description}</p>
            <Link href={href} className={ACTION} aria-label={t("openAria", { name: title })}>
              {t("open")}
            </Link>
          </li>
        ))}
      </ul>
      {/* 시안 "매니페스트로 가져오기" 줄 — 지금의 설치 창(주소로 설치)을 연다 */}
      <div className="flex flex-wrap items-center gap-3 rounded-[var(--radius-container)] bg-surface px-4 py-3.5 ring-1 ring-inset ring-border" data-create-import="">
        <FileCode2 aria-hidden className="h-[18px] w-[18px] shrink-0 text-fg-2" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-fg">{t("import.title")}</p>
          <p className="text-[13px] text-fg-2">{t("import.description")}</p>
        </div>
        <Button variant="ghost" size="sm" label={t("import.action")} onClick={onImport} />
      </div>
    </div>
  );
}
