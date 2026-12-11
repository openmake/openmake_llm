/**
 * OpenMake 마크(로고·캐릭터) 도형 — 디자인 시안 v2 `assets/marks.js` 를 옮긴 순수 계산·상수.
 * `components/brand/mark.tsx` 가 이 값으로 SVG 를 그린다.
 *
 * - viewBox 100. 로고 비율은 `public/logo.svg`(512) 에서 환산했다. iOS 시안과 같은 도형·이름이라 고치면 함께 고친다.
 * - 색은 여기에 두지 않는다 — `app/globals.css` 의 `--mk-*`·`--brand-*`·`--orbit-line`(로고 보조색은
 *   `[data-brand="off"]` 로 끈다). 모션도 globals.css 의 `.om .om-*` 키프레임이다.
 */

export const MARK_KINDS = ["logo", "core", "gear", "orbit"] as const;
export type MarkKind = (typeof MARK_KINDS)[number];

/** idle 기본 · thinking 생성 중 · ask 사람에게 되묻기 · done 완료 */
export const MARK_STATES = ["idle", "thinking", "ask", "done"] as const;
export type MarkState = (typeof MARK_STATES)[number];

/** 시안의 임시 결정 — 캐릭터 기본은 ① 코어 */
export const DEFAULT_MARK_KIND: MarkKind = "core";
export const DEFAULT_MARK_STATE: MarkState = "idle";
/** 시안 `MK()` 의 기본 크기(px) */
export const DEFAULT_MARK_SIZE = 28;

export const MARK_VIEWBOX = "0 0 100 100";
export const MARK_CENTER = 50;
/** 마스크 영역 — 톱니가 회전해도 viewBox 밖 모서리가 잘리지 않게 여유를 둔다 */
export const MARK_MASK_BOX = { x: -20, y: -20, width: 140, height: 140 } as const;
/** 마스크 휘도(불투명). 색 토큰이 아니라 마스크가 "보이는 부분"을 뜻하는 값이다 */
export const MARK_MASK_OPAQUE = "white";

/** 시계 12시를 0°로 잰 극좌표 → viewBox 좌표 */
export function polar(deg: number, r: number, cx = MARK_CENTER, cy = MARK_CENTER): [number, number] {
  const t = ((deg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(t), cy + r * Math.sin(t)];
}

/**
 * 사다리꼴 이(teeth)를 가진 톱니 외곽선.
 * @param rt 이 끝 반지름 @param rb 이 뿌리 반지름 @param tipHalf 이 끝 반각(°) @param baseHalf 이 뿌리 반각(°)
 */
export function gearPath(rt: number, rb: number, tipHalf = 7, baseHalf = 15.75, teeth = 8): string {
  const step = 360 / teeth;
  let d = "";
  for (let i = 0; i < teeth; i++) {
    const a = i * step;
    const corners: Array<[number, number]> = [
      [a - baseHalf, rb],
      [a - tipHalf, rt],
      [a + tipHalf, rt],
      [a + baseHalf, rb],
    ];
    corners.forEach(([g, r], j) => {
      const [x, y] = polar(g, r);
      d += `${i === 0 && j === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)} `;
    });
  }
  return `${d}Z`;
}

/** 로고 톱니(logo.svg 와 같은 비율) · 둥근 톱니(② 톱니 몸통) · 윤곽선 톱니(③ 궤도) */
export const GEAR_LOGO = gearPath(46.9, 35.2);
export const GEAR_SOFT = gearPath(41.5, 34.5, 10, 18.5);
export const GEAR_LINE = gearPath(45.2, 35.4, 7.5, 16);

/** 열쇠구멍 (logo.svg: 원 r28.49 @ (256,251.5), 사다리꼴 y281.49–348.96, 폭 19→62) */
export const KEYHOLE = {
  cx: 50,
  cy: 49.12,
  r: 5.56,
  d: "M48.14 54.98 L51.86 54.98 L56.05 68.16 L43.95 68.16 Z",
} as const;

/** 로고·① 코어 공통 몸통 — 톱니 · 잉크 원 · 머리카락 테두리 · 초록 코어 · 생각 중 후광 · 완료 파동 */
export const CORE_BODY = {
  gearStroke: 1.76,
  inkR: 28.5,
  hairR: 28.9,
  hairStroke: 0.9,
  coreR: 17.77,
  haloR: 19,
  pingR: 30,
  pingStroke: 2.4,
} as const;

/** ① 코어의 눈 — 열쇠구멍 자리에 세운 막대 두 개 */
export const CORE_FACE = {
  eye: { w: 4.8, h: 9, rx: 2.4, y: 44.6, leftX: 42.3, rightX: 52.9 },
  /** 되묻기: 얼굴을 살짝 옮기고 오른눈을 가늘게, 눈썹 하나 */
  ask: {
    shift: "translate(-1.6 0)",
    rightX: 53,
    rightY: 47,
    rightH: 5.4,
    brow: "M52.6 42.2 L58.4 43.4",
    browStroke: 1.8,
  },
  /** 완료: 웃는 눈(호) */
  done: {
    left: "M41.6 51.2 Q44.6 46.6 47.6 51.2",
    right: "M52.4 51.2 Q55.4 46.6 58.4 51.2",
    stroke: 2.5,
  },
} as const;

/** ② 톱니 — 둥근 기어 몸통 + 흰 얼굴 + 잉크 링 + 초록 볼 */
export const GEAR_BODY = {
  gearStroke: 8.5,
  faceR: 26.6,
  ringStroke: 3.4,
  haloR: 30,
  cheeks: [
    { cx: 35.4, cy: 55.6 },
    { cx: 64.6, cy: 55.6 },
  ],
  cheekRx: 3.9,
  cheekRy: 2.5,
} as const;

export const GEAR_FACE = {
  /** 기본·생각 중: 동그란 눈동자 + 반짝임 */
  eyes: [
    { cx: 41.6, cy: 47.6, r: 3.9, glint: { cx: 42.9, cy: 46.2, r: 1.3 } },
    { cx: 58.4, cy: 47.6, r: 3.9, glint: { cx: 59.7, cy: 46.2, r: 1.3 } },
  ],
  smile: { d: "M45.4 55.4 Q50 60.2 54.6 55.4", stroke: 2.3 },
  /** 생각 중: 일자 입 */
  flat: { d: "M47.4 57.6 H52.6", stroke: 2.2 },
  /** 되묻기: 짝눈 + 눈썹 + 오 하는 입 */
  ask: {
    eyes: [
      { cx: 41.6, cy: 47.6, r: 3.7, glint: { cx: 42.9, cy: 46.3, r: 1.25 } },
      { cx: 58.4, cy: 47, r: 4.6, glint: { cx: 59.9, cy: 45.4, r: 1.45 } },
    ],
    brow: { d: "M54.2 39.6 L62.2 40.8", stroke: 2 },
    mouth: { cx: 50.6, cy: 57.6, r: 2.1, stroke: 2 },
  },
  /** 완료: 웃는 눈 + 벌린 입 */
  done: {
    left: "M38.2 48.6 Q41.8 43.8 45.4 48.6",
    right: "M54.6 48.6 Q58.2 43.8 61.8 48.6",
    eyeStroke: 2.6,
    mouth: "M44.6 54.6 Q50 63.4 55.4 54.6 Z",
    mouthStroke: 1.4,
  },
} as const;

const ORBIT_R = 24;
/** 2π·r 을 소수 첫째 자리로 — 닫힌 링의 점선 길이 */
const ORBIT_CIRCUMFERENCE = Math.round(2 * Math.PI * ORBIT_R * 10) / 10;

/** ③ 궤도 — 기어 윤곽선 + 한쪽이 열린 링 + 초록 코어. 완료 때 링이 닫힌다 */
export const ORBIT_BODY = {
  gearStroke: 3.4,
  ringR: ORBIT_R,
  ringStroke: 3.6,
  coreR: 12.4,
  /** 되묻기: 코어가 링의 열린 쪽으로 기운다 */
  askShift: "translate(-4.2 -3.6)",
  pingR: 27,
  pingStroke: 2.2,
} as const;

/** 상태별 링의 점선(그린 길이 빈 길이)과 시작 각도. 완료는 둘레 전체 — 닫힌 링 */
export const ORBIT_RING: Readonly<Record<MarkState, { dash: string; rotate: number }>> = {
  idle: { dash: "118 33", rotate: -50 },
  thinking: { dash: "104 47", rotate: -50 },
  ask: { dash: "108 43", rotate: 205 },
  done: { dash: `${ORBIT_CIRCUMFERENCE} 0`, rotate: -50 },
};

export const ORBIT_FACE = {
  eye: { w: 3, h: 6.2, rx: 1.5, y: 46.4, leftX: 45.2, rightX: 51.8 },
  /** 되묻기: 오른눈을 가늘게 */
  askRightH: 4.4,
  done: {
    left: "M44.4 51 Q46.6 47.6 48.8 51",
    right: "M51.2 51 Q53.4 47.6 55.6 51",
    stroke: 1.9,
  },
} as const;

/** 한 SVG 안의 그라디언트·마스크 id — `useId()` 값을 받아 같은 화면의 다른 마크와 겹치지 않게 만든다 */
export function markIds(uid: string) {
  return {
    blue: `${uid}-blue`,
    green: `${uid}-green`,
    ink: `${uid}-ink`,
    mask: `${uid}-mask`,
  } as const;
}
export type MarkIds = ReturnType<typeof markIds>;

/** `fill`·`stroke` 에 넣는 그라디언트 참조 */
export const paintRef = (id: string) => `url(#${id})`;
