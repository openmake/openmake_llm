/**
 * @module lib/toast-placement
 * @description 워크스페이스 토스트 자리 계산 — 시안 v2 `.x-toast`(assets/v2/app.css):
 * `position:absolute;left:50%;bottom:22px;transform:translateX(-50%)` 를 본문 열(`.x-main`) 안에 둔다.
 * 즉 사이드바를 뺀 본문 열의 가운데, 아래 끝에서 22px. 데스크톱 시안은 토스트가 입력창 아래쪽에 겹치지만
 * 입력창(760)보다 좁고 가운데라 전송 단추를 가리지 않는다.
 *
 * 좁은 화면(lg 미만)은 시안에 토스트가 없다. 입력창이 화면 폭을 거의 다 써서 가운데에 두어도 전송 단추와 겹치므로,
 * 아래에 붙은 요소(탭바·입력창 — `data-toast-clearance`)를 아래에서부터 차례로 비켜 그 위에 띄운다.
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
  /** 좁은 화면에서 비켜 설 요소들(보이는 것만) */
  clearances: ToastBox[];
  isDesktop: boolean;
}

/** 토스트 묶음이 설 자리 — 화면 왼쪽·오른쪽·아래 끝에서 떨어진 거리(px). 묶음은 start~end 사이 가운데 */
export interface ToastPlacement {
  start: number;
  end: number;
  bottom: number;
}

export function toastPlacement({ viewportWidth, viewportHeight, main, clearances, isDesktop }: ToastPlacementInput): ToastPlacement {
  const start = main ? Math.max(0, Math.round(main.left)) : 0;
  const end = main ? Math.max(0, Math.round(viewportWidth - main.right)) : 0;
  if (isDesktop) {
    const mainGap = main ? Math.max(0, viewportHeight - main.bottom) : 0;
    return { start, end, bottom: Math.round(mainGap) + TOAST_BOTTOM_GAP_PX };
  }
  // 아래 끝에서부터 붙은 요소를 차례로 쌓는다 — 탭바(화면 끝에 붙음) → 그 위에 붙은 입력창 → …
  let floor = viewportHeight;
  for (const box of [...clearances].sort((a, b) => b.bottom - a.bottom)) {
    if (box.bottom - box.top <= 0) continue;
    if (box.bottom >= floor - TOAST_DOCK_SLACK_PX && box.top < floor) floor = box.top;
  }
  return { start, end, bottom: Math.round(viewportHeight - floor) + TOAST_CLEARANCE_GAP_PX };
}

/** 같은 자리인가 — 같으면 다시 그리지 않는다 */
export function samePlacement(a: ToastPlacement, b: ToastPlacement): boolean {
  return a.start === b.start && a.end === b.end && a.bottom === b.bottom;
}
