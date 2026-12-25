/**
 * 클라이언트가 실을 수 있는 지침 — 만들 때(제안기·정리)와 내려 줄 때(지침 조회)가 같은 규칙을 쓴다.
 *
 * 코딩 클라이언트는 상한을 넘는 지침을 자르지 않고 버린다. 그런 지침은 승인해도 아무에게도 실리지 않으므로 만들지도 내려 주지도 않는다.
 *
 * @module rsi/client-limits
 */
import { RSI_CLIENT_GUIDANCE } from '../config/rsi';

/** 클라이언트가 증거를 올리고 지침을 받는 표면 */
export const CLIENT_SURFACES = ['code_agent'] as const;
/** 클라이언트에 내려 주는 종류 — 절차(procedural)는 서버만 쓴다 */
export const GUIDANCE_KINDS = ['prompt', 'tool_guide'] as const;

/** PURE: 이 표면의 지침 한 건이 넘을 수 없는 UTF-8 바이트 수. 서버가 싣는 표면에는 없다 */
export const itemMaxBytes = (surface: string): number | undefined =>
    (CLIENT_SURFACES as readonly string[]).includes(surface) ? RSI_CLIENT_GUIDANCE.ITEM_MAX_BYTES : undefined;

/** PURE: 이 표면에 실리는 종류인가 */
export const kindDelivered = (surface: string, kind: string): boolean =>
    itemMaxBytes(surface) === undefined || (GUIDANCE_KINDS as readonly string[]).includes(kind);

/** PURE: 이 표면에 실리는 길이인가 — 클라이언트처럼 한 줄로 편 글의 바이트를 센다 */
export function fitsSurface(surface: string, text: string): boolean {
    const max = itemMaxBytes(surface);
    return max === undefined || Buffer.byteLength(text.trim().replace(/\s+/gu, ' ')) <= max;
}
