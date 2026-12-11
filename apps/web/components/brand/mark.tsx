/**
 * OpenMake 마크(로고·캐릭터) — 디자인 시안 v2 `assets/marks.js` 의 React 판.
 * `<Mark kind state once size />` · kind 기본 `core`(① 코어) · state 는 idle·thinking·ask·done.
 *
 * - 도형은 `lib/brand-mark.ts`, 색과 키프레임은 `app/globals.css` 의 `.om` 구역이다(문자열 innerHTML 없이 JSX 로 그린다).
 * - SVG 마다 자기 `<defs>`(그라디언트 3 · 마스크 1)를 가지고 id 는 `useId()` 로 만든다 — 한 화면에 여럿 있어도 겹치지 않는다.
 * - 반복 모션(회전·숨·둘러보기·후광)은 생성 중(thinking)에만 붙는다. idle 의 깜빡임은 `blink` 로만 켠다.
 *   `once` 면 완료(파동·튀기·링 닫힘)와 되묻기(흔들림) 모션을 한 번만 재생한다. 움직임 줄이기는 전역 블록이 끈다.
 *   `still` 이면 그 모션을 아예 그리지 않는다(다시 연 대화처럼 이미 끝난 것을 보여 줄 때 — 표정만 남는다).
 * - 기본은 장식(`aria-hidden`). `label` 을 주면 `role="img"` + `aria-label` 로 읽힌다.
 */
import { useId, type ReactNode } from "react";
import { clsx, type ClassValue } from "clsx";
import {
  CORE_BODY,
  CORE_FACE,
  DEFAULT_MARK_KIND,
  DEFAULT_MARK_SIZE,
  DEFAULT_MARK_STATE,
  GEAR_BODY,
  GEAR_FACE,
  GEAR_LINE,
  GEAR_LOGO,
  GEAR_SOFT,
  KEYHOLE,
  MARK_CENTER,
  MARK_MASK_BOX,
  MARK_MASK_OPAQUE,
  MARK_VIEWBOX,
  ORBIT_BODY,
  ORBIT_FACE,
  ORBIT_RING,
  markIds,
  paintRef,
  type MarkIds,
  type MarkKind,
  type MarkState,
} from "@/lib/brand-mark";

export type MarkProps = {
  /** 로고만 · ① 코어 · ② 톱니 · ③ 궤도 (기본 core) */
  kind?: MarkKind;
  state?: MarkState;
  /** 완료·되묻기 모션을 한 번만 재생한다(생성 중이 아닐 때) */
  once?: boolean;
  /** 완료·되묻기 모션 없이 표정만 그린다(이미 끝난 것). once 보다 우선한다 */
  still?: boolean;
  /** idle 의 눈 깜빡임(무한 반복)을 켠다 — 기본 꺼짐 */
  blink?: boolean;
  /** 한 변 길이(px) */
  size?: number;
  /** 주면 이미지로 읽힌다. 없으면 장식(aria-hidden) */
  label?: string;
  className?: string;
};

type BodyProps = { state: MarkState; once: boolean; still: boolean; blink: boolean; ids: MarkIds };

/** 빈 class 속성을 남기지 않는다 */
const cls = (...values: ClassValue[]) => clsx(values) || undefined;
const C = MARK_CENTER;

/** 회전해도 그라디언트(위 밝음 → 아래 어두움)는 고정 — 마스크 안의 톱니만 돌린다 */
function GearLayer({ path, spin, strokeWidth, fillId, maskId }: {
  path: string;
  spin?: string;
  strokeWidth: number;
  fillId: string;
  maskId: string;
}) {
  return (
    <>
      <mask id={maskId} maskUnits="userSpaceOnUse" {...MARK_MASK_BOX}>
        <g className={spin}>
          <path
            d={path}
            fill={MARK_MASK_OPAQUE}
            stroke={MARK_MASK_OPAQUE}
            strokeWidth={strokeWidth}
            strokeLinejoin="round"
          />
        </g>
      </mask>
      <rect x="0" y="0" width="100" height="100" fill={paintRef(fillId)} mask={paintRef(maskId)} />
    </>
  );
}

/** 완료 파동 — 로고·코어·궤도 */
function Ping({ r, strokeWidth, once }: { r: number; strokeWidth: number; once: boolean }) {
  return (
    <circle
      className={cls("om-ping", once && "om-once", "om-brand-green-line")}
      cx={C}
      cy={C}
      r={r}
      fill="none"
      strokeWidth={strokeWidth}
    />
  );
}

/** 로고·코어 공통: 톱니 + 잉크 원 + 머리카락 테두리 */
function CoreShell({ state, ids }: Pick<BodyProps, "state" | "ids">) {
  return (
    <>
      <GearLayer
        path={GEAR_LOGO}
        spin={state === "thinking" ? "om-spin" : undefined}
        strokeWidth={CORE_BODY.gearStroke}
        fillId={ids.blue}
        maskId={ids.mask}
      />
      <circle cx={C} cy={C} r={CORE_BODY.inkR} fill={paintRef(ids.ink)} />
      <circle className="om-ring-hair" cx={C} cy={C} r={CORE_BODY.hairR} fill="none" strokeWidth={CORE_BODY.hairStroke} />
    </>
  );
}

/** 로고 그대로 — 상태는 모션으로만(생각 중엔 기어가 돌고 코어가 숨 쉰다) */
function LogoBody({ state, once, still, ids }: BodyProps) {
  const thinking = state === "thinking";
  return (
    <>
      {thinking && <circle className="om-halo" cx={C} cy={C} r={CORE_BODY.haloR} fill={paintRef(ids.green)} />}
      <g className={cls(state === "ask" && !still && "om-wobble", state === "ask" && once && "om-once")}>
        <CoreShell state={state} ids={ids} />
        <g className={cls(thinking && "om-breath")}>
          <circle cx={C} cy={C} r={CORE_BODY.coreR} fill={paintRef(ids.green)} />
          <g className="om-eye">
            <circle cx={KEYHOLE.cx} cy={KEYHOLE.cy} r={KEYHOLE.r} />
            <path d={KEYHOLE.d} />
          </g>
        </g>
      </g>
      {state === "done" && !still && <Ping r={CORE_BODY.pingR} strokeWidth={CORE_BODY.pingStroke} once={once} />}
    </>
  );
}

function CoreFace({ state, blink }: Pick<BodyProps, "state" | "blink">) {
  const { eye, ask, done } = CORE_FACE;
  if (state === "done") {
    return (
      <g className="om-eye-line" fill="none" strokeWidth={done.stroke} strokeLinecap="round">
        <path d={done.left} />
        <path d={done.right} />
      </g>
    );
  }
  if (state === "ask") {
    return (
      <>
        <g className="om-eye" transform={ask.shift}>
          <rect x={eye.leftX} y={eye.y} width={eye.w} height={eye.h} rx={eye.rx} />
          <rect x={ask.rightX} y={ask.rightY} width={eye.w} height={ask.rightH} rx={eye.rx} />
        </g>
        <path d={ask.brow} className="om-eye-line" strokeWidth={ask.browStroke} strokeLinecap="round" />
      </>
    );
  }
  return (
    <g className={cls(state === "thinking" && "om-look")}>
      <g className={cls("om-eye", state === "idle" && blink && "om-blink")}>
        <rect x={eye.leftX} y={eye.y} width={eye.w} height={eye.h} rx={eye.rx} />
        <rect x={eye.rightX} y={eye.y} width={eye.w} height={eye.h} rx={eye.rx} />
      </g>
    </g>
  );
}

/** ① 코어 — 로고를 거의 그대로, 열쇠구멍 자리에 눈 두 개 */
function CoreBody({ state, once, still, blink, ids }: BodyProps) {
  const thinking = state === "thinking";
  return (
    <>
      {thinking && <circle className="om-halo" cx={C} cy={C} r={CORE_BODY.haloR} fill={paintRef(ids.green)} />}
      <g className={cls(state === "ask" && "om-tilt")}>
        <CoreShell state={state} ids={ids} />
        <g className={cls(thinking && "om-breath")}>
          <circle cx={C} cy={C} r={CORE_BODY.coreR} fill={paintRef(ids.green)} />
          <CoreFace state={state} blink={blink} />
        </g>
      </g>
      {state === "done" && !still && <Ping r={CORE_BODY.pingR} strokeWidth={CORE_BODY.pingStroke} once={once} />}
    </>
  );
}

type Dot = { cx: number; cy: number; r: number };

function GearEyes({ eyes }: { eyes: ReadonlyArray<Dot & { glint: Dot }> }) {
  return (
    <>
      {eyes.map((e) => (
        <g key={e.cx}>
          <circle className="om-ink" cx={e.cx} cy={e.cy} r={e.r} />
          <circle className="om-eye" cx={e.glint.cx} cy={e.glint.cy} r={e.glint.r} />
        </g>
      ))}
    </>
  );
}

function GearFace({ state, blink }: Pick<BodyProps, "state" | "blink">) {
  const { smile, flat, ask, done } = GEAR_FACE;
  if (state === "done") {
    return (
      <>
        <g className="om-ink-line" fill="none" strokeWidth={done.eyeStroke} strokeLinecap="round">
          <path d={done.left} />
          <path d={done.right} />
        </g>
        <path d={done.mouth} className="om-ink om-ink-line" strokeWidth={done.mouthStroke} strokeLinejoin="round" />
      </>
    );
  }
  if (state === "ask") {
    return (
      <>
        <GearEyes eyes={ask.eyes} />
        <path d={ask.brow.d} className="om-ink-line" strokeWidth={ask.brow.stroke} strokeLinecap="round" />
        <circle className="om-ink-line" cx={ask.mouth.cx} cy={ask.mouth.cy} r={ask.mouth.r} fill="none" strokeWidth={ask.mouth.stroke} />
      </>
    );
  }
  const mouth = state === "thinking" ? flat : smile;
  return (
    <>
      <g className={cls(state === "thinking" && "om-look")}>
        <g className={cls(state === "idle" && blink && "om-blink")}>
          <GearEyes eyes={GEAR_FACE.eyes} />
        </g>
      </g>
      <path d={mouth.d} className="om-ink-line" fill="none" strokeWidth={mouth.stroke} strokeLinecap="round" />
    </>
  );
}

/** ② 톱니 — 둥근 기어 몸통 + 흰 얼굴 + 잉크 링 + 초록 볼 */
function GearBody({ state, once, still, blink, ids }: BodyProps) {
  return (
    <>
      {state === "thinking" && <circle className="om-halo" cx={C} cy={C} r={GEAR_BODY.haloR} fill={paintRef(ids.blue)} />}
      <g className={cls(state === "done" && !still && "om-bounce", state === "done" && once && "om-once")}>
        <g className={cls(state === "ask" && "om-tilt")}>
          <GearLayer
            path={GEAR_SOFT}
            spin={state === "thinking" ? "om-spin" : undefined}
            strokeWidth={GEAR_BODY.gearStroke}
            fillId={ids.blue}
            maskId={ids.mask}
          />
          <circle className="om-eye" cx={C} cy={C} r={GEAR_BODY.faceR} />
          <circle cx={C} cy={C} r={GEAR_BODY.faceR} fill="none" stroke={paintRef(ids.ink)} strokeWidth={GEAR_BODY.ringStroke} />
          {GEAR_BODY.cheeks.map((c) => (
            <ellipse key={c.cx} cx={c.cx} cy={c.cy} rx={GEAR_BODY.cheekRx} ry={GEAR_BODY.cheekRy} fill={paintRef(ids.green)} />
          ))}
          <GearFace state={state} blink={blink} />
        </g>
      </g>
    </>
  );
}

function OrbitFace({ state, blink }: Pick<BodyProps, "state" | "blink">) {
  const { eye, askRightH, done } = ORBIT_FACE;
  if (state === "done") {
    return (
      <g className="om-eye-line" fill="none" strokeWidth={done.stroke} strokeLinecap="round">
        <path d={done.left} />
        <path d={done.right} />
      </g>
    );
  }
  return (
    <g className={cls(state === "thinking" && "om-look")}>
      <g className={cls("om-eye", state === "idle" && blink && "om-blink")}>
        <rect x={eye.leftX} y={eye.y} width={eye.w} height={eye.h} rx={eye.rx} />
        <rect x={eye.rightX} y={eye.y} width={eye.w} height={state === "ask" ? askRightH : eye.h} rx={eye.rx} />
      </g>
    </g>
  );
}

/** ③ 궤도 — 선 위주. 기어 윤곽선 + 한쪽이 열린 링 + 초록 코어 */
function OrbitBody({ state, once, still, blink, ids }: BodyProps) {
  const thinking = state === "thinking";
  const ring = ORBIT_RING[state];
  const ringCircle = (
    <circle
      className={cls("om-orbit-ring", state === "done" && !still && "om-close", state === "done" && once && "om-once")}
      cx={C}
      cy={C}
      r={ORBIT_BODY.ringR}
      fill="none"
      strokeWidth={ORBIT_BODY.ringStroke}
      strokeLinecap="round"
      strokeDasharray={ring.dash}
      transform={`rotate(${ring.rotate} ${C} ${C})`}
    />
  );
  return (
    <>
      <g className={cls(thinking && "om-spin-rev")}>
        <path d={GEAR_LINE} className="om-brand-blue-line" fill="none" strokeWidth={ORBIT_BODY.gearStroke} strokeLinejoin="round" />
      </g>
      {thinking ? <g className="om-spin-fast">{ringCircle}</g> : ringCircle}
      <g transform={state === "ask" ? ORBIT_BODY.askShift : undefined}>
        <g className={cls(thinking && "om-breath")}>
          <circle cx={C} cy={C} r={ORBIT_BODY.coreR} fill={paintRef(ids.green)} />
          <OrbitFace state={state} blink={blink} />
        </g>
      </g>
      {state === "done" && !still && <Ping r={ORBIT_BODY.pingR} strokeWidth={ORBIT_BODY.pingStroke} once={once} />}
    </>
  );
}

const BODIES: Record<MarkKind, (props: BodyProps) => ReactNode> = {
  logo: LogoBody,
  core: CoreBody,
  gear: GearBody,
  orbit: OrbitBody,
};

export function Mark({
  kind = DEFAULT_MARK_KIND,
  state = DEFAULT_MARK_STATE,
  once = false,
  still = false,
  blink = false,
  size = DEFAULT_MARK_SIZE,
  label,
  className,
}: MarkProps) {
  const ids = markIds(`om${useId()}`);
  const Body = BODIES[kind];
  return (
    <svg
      className={clsx("om", `om-${kind}`, `st-${state}`, className)}
      viewBox={MARK_VIEWBOX}
      width={size}
      height={size}
      focusable="false"
      role={label ? "img" : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : true}
    >
      <defs>
        <linearGradient id={ids.blue} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" className="om-stop-blue-a" />
          <stop offset="1" className="om-stop-blue-b" />
        </linearGradient>
        <linearGradient id={ids.ink} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" className="om-stop-ink-a" />
          <stop offset="1" className="om-stop-ink-b" />
        </linearGradient>
        <linearGradient id={ids.green} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" className="om-stop-green-a" />
          <stop offset="1" className="om-stop-green-b" />
        </linearGradient>
      </defs>
      <Body state={state} once={once && !still} still={still} blink={blink} ids={ids} />
    </svg>
  );
}
