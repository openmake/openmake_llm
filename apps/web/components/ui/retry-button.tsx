"use client";

import { useLayoutEffect, useRef, type ButtonHTMLAttributes, type ComponentProps, type MouseEvent } from "react";
import { Button, withoutPointerLook } from "./primitives";

/** 사라진 단추 대신 초점을 받을 수 있는 자리 — 표·문단 안의 요소는 이름 없이 읽혀 뺀다 */
const PLACE = 'div, section, main, [role="dialog"]';

function placesAround(at: Element): HTMLElement[] {
  const found: HTMLElement[] = [];
  for (let up = at.parentElement; up; up = up.parentElement) if (up.matches(PLACE)) found.push(up);
  return found;
}

/**
 * "다시 시도" 단추 — 누르면 오류 안내가 사라지며 단추도 함께 사라진다. 그대로 두면 초점이 문서 맨 앞으로 떨어져, 키보드·낭독기 사용자가
 * 읽던 자리를 잃는다. 누른 단추가 사라질 때 초점이 갈 곳이 없으면 남아 있는 가장 가까운 자리가 받는다. 누르지 않았거나 초점이 다른 데 있으면
 * 옮기지 않는다. 다시 읽는 동안에는 disabled 대신 aria-disabled 로 꺼서 초점이 단추에 남는다.
 *
 * `plain` 은 공용 단추의 모양 없이 className 만 입힌다(글 속의 밑줄 단추·아이콘 단추).
 */
export function RetryButton({ plain, disabled, variant, size, onClick, ...props }: ComponentProps<typeof Button> & { plain?: boolean }) {
  const pressed = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => () => {
    const at = pressed.current;
    if (!at || (document.activeElement !== at && document.activeElement !== document.body)) return;
    const places = placesAround(at);
    // 이 정리는 단추가 문서에서 빠지기 직전에 돈다 — 빠진 뒤에 무엇이 남았는지 본다
    queueMicrotask(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      const place = places.find((p) => p.isConnected);
      if (!place) return;
      if (!place.hasAttribute("tabindex")) place.tabIndex = -1;
      place.focus({ preventScroll: true });
    });
  }, []);

  const off = disabled || props["aria-disabled"] === true || props["aria-disabled"] === "true";
  const shared: ButtonHTMLAttributes<HTMLButtonElement> = {
    type: "button",
    "aria-disabled": off || undefined,
    onClick: (e: MouseEvent<HTMLButtonElement>) => {
      if (off) return;
      pressed.current = e.currentTarget;
      onClick?.(e);
    },
  };
  return plain ? <button {...props} {...shared} className={off && props.className ? withoutPointerLook(props.className) : props.className} /> : <Button variant={variant} size={size} {...props} {...shared} />;
}
