/**
 * @module lib/toast-placement
 * @description 워크스페이스 토스트 자리 계산 — 가로는 시안 v2 `.x-toast`(assets/v2/app.css):
 * `position:absolute;left:50%;bottom:22px;transform:translateX(-50%)` 를 본문 열(`.x-main`) 안에 둔 것처럼,
 * 사이드바를 뺀 본문 열의 가운데에 선다.
 *
 * 세로는 화면 폭과 상관없이 한 규칙이다(2026-12-12 사용자 결정 "토스트는 입력창 위로 올려").
 * 아래에 붙은 요소(탭바·대화 중 입력창 — `data-toast-clearance`)가 있으면 아래에서부터 차례로 비켜 그 위 12px 에 띄우고,
 * 붙은 요소가 없으면(입력창이 없는 화면·입력창이 가운데 뜬 새 대화 화면) 시안대로 본문 열 아래 끝에서 22px 이다.
 * 시안은 데스크톱 토스트를 입력창 아래쪽에 겹쳐 그렸지만, 실패 토스트는 닫기 전까지 남아 입력창 아래 줄(Thinking·모델 칩)을
 * 계속 가렸고, 오른쪽 패널이 열려 입력창이 좁아지면 전송 단추까지 덮었다.
 *
 * 화면을 재는 일은 `components/toast-host.tsx` 가 하고, 이 모듈은 잰 값으로 자리만 계산한다(시험 가능하게 순수 함수).
 */
import { TOAST_BOTTOM_GAP_PX, TOAST_CLEARANCE_GAP_PX, TOAST_DOCK_SLACK_PX } from "@/lib/constants/workspace-shell";

/** 화면 기준 사각형(px) — DOMRect 의 필요한 변만 */
export interface ToastBox {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface ToastPlacementInput {
  viewportWidth: number;
  viewportHeight: number;
  /** 워크스페이스 본문 열 — 토스트는 이 열의 가운데, 이 열의 아래 끝 위에 선다. 없으면 화면 전체 */
  main: ToastBox | null;
  /** 아래에 붙어 있으면 비켜 설 요소들(보이는 것만) — 붙었는지는 여기서 판정한다 */
  clearances: ToastBox[];
}

/** 토스트 묶음이 설 자리 — 화면 왼쪽·오른쪽·아래 끝에서 떨어진 거리(px). 묶음은 start~end 사이 가운데 */
export interface ToastPlacement {
  start: number;
  end: number;
  bottom: number;
}

/**
 * 아래에 붙은 요소들의 맨 위(px, 화면 위에서부터) — 화면 끝에 붙은 것(탭바·데스크톱 입력창)부터 그 위에 붙은 것(입력창)으로
 * 차례로 올라간다. 붙은 것이 없으면 화면 높이 그대로다. 세로 가운데 뜬 입력창(새 대화 화면)은 붙은 것이 아니다.
 */
function dockedTop(viewportHeight: number, clearances: ToastBox[]): number {
  let floor = viewportHeight;
  for (const box of [...clearances].sort((a, b) => b.bottom - a.bottom)) {
    if (box.bottom - box.top <= 0) continue;
    if (box.bottom >= floor - TOAST_DOCK_SLACK_PX && box.top < floor) floor = box.top;
  }
  return floor;
}

export function toastPlacement({ viewportWidth, viewportHeight, main, clearances }: ToastPlacementInput): ToastPlacement {
  const start = main ? Math.max(0, Math.round(main.left)) : 0;
  const end = main ? Math.max(0, Math.round(viewportWidth - main.right)) : 0;
  const floor = dockedTop(viewportHeight, clearances);
  if (floor < viewportHeight) return { start, end, bottom: Math.round(viewportHeight - floor) + TOAST_CLEARANCE_GAP_PX };
  const mainGap = main ? Math.max(0, viewportHeight - main.bottom) : 0;
  return { start, end, bottom: Math.round(mainGap) + TOAST_BOTTOM_GAP_PX };
}

/** 같은 자리인가 — 같으면 다시 그리지 않는다 */
export function samePlacement(a: ToastPlacement, b: ToastPlacement): boolean {
  return a.start === b.start && a.end === b.end && a.bottom === b.bottom;
}
