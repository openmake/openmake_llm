import { cn } from "@/lib/utils";

/**
 * 설정 한 줄 = 라벨 · 도움말 · 컨트롤(시안 `.x-field`). 넓은 화면에선 한 줄, 좁은 화면에선 컨트롤이 아래로 간다.
 * `inline` — 짧은 컨트롤(스위치 · 세그먼트 · 단추 하나)은 좁은 화면에서도 라벨 오른쪽 한 줄에 둔다(시안 v2 설정 모바일).
 *   라벨 칸이 10rem 아래로 줄어들 만큼 좁으면(320 의 단추, 390 이하의 세그먼트) 컨트롤이 다음 줄 오른쪽으로 내려간다. 넓은 화면(sm 이상)은 종전과 같다.
 * 줄 사이 경계선은 카드 안에서만 — 마지막 줄 아래엔 없다.
 */
export function FieldRow({
  title,
  description,
  descriptionId,
  inline = false,
  headingLevel = 3,
  children,
}: {
  title: string;
  description?: string;
  /** 설명을 입력 칸의 `aria-describedby` 로 묶을 때 */
  descriptionId?: string;
  inline?: boolean;
  /** 행 제목 단계 — 제목 줄이 없는 카드(대부분)는 쪽의 탭 제목(h2, 화면 낭독기 전용) 바로 아래라 h3, 제목 줄이 있는 카드(비밀번호 변경) 안은 h4 */
  headingLevel?: 3 | 4;
  children: React.ReactNode;
}) {
  const Heading = headingLevel === 4 ? "h4" : "h3";
  return (
    <div
      data-field-row={inline ? "inline" : "stack"}
      className={cn(
        "flex border-b border-border py-3.5 last:border-b-0 sm:flex-row sm:items-center sm:gap-5",
        inline ? "flex-wrap items-center gap-x-5 gap-y-3 sm:flex-nowrap" : "flex-col gap-3",
      )}
    >
      <div className={cn("min-w-0", inline ? "flex-[1_1_10rem]" : "flex-1")}>
        <Heading className="text-sm font-medium text-fg">{title}</Heading>
        {description && <p id={descriptionId} className="mt-0.5 text-[13px] leading-[1.45] text-muted">{description}</p>}
      </div>
      {/* 폭이 있는 컨트롤(select·입력)은 w-full 로 칸을 채우고, 스위치·세그먼트·버튼은 오른쪽에 붙는다 */}
      <div className={cn("flex shrink-0 flex-col sm:w-full sm:max-w-xs sm:items-end", inline && "ml-auto max-w-full items-end")}>{children}</div>
    </div>
  );
}
