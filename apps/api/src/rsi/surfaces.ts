/**
 * 루프가 지침을 만드는 표면. 코드 에이전트는 따로 켠다(RSI_CODE_AGENT_SURFACE_ENABLED) — 꺼져 있으면 증거만 모은다.
 *
 * @module rsi/surfaces
 */
import { getConfig } from '../config/env';
import { RSI_PROPOSAL } from '../config/rsi';
import type { EvidenceSurface } from './evidence-types';

/** 루브릭과 후보를 만들고, 승격한 지침을 싣는 표면 */
export function openSurfaces(): readonly EvidenceSurface[] {
    return getConfig().rsi.codeAgentSurface ? [...RSI_PROPOSAL.SURFACES, 'code_agent'] : RSI_PROPOSAL.SURFACES;
}

/** 닫힌 표면이면 앞서 승격한 지침도 싣지 않고 넓히지 않는다 */
export const isSurfaceOpen = (surface: EvidenceSurface): boolean => openSurfaces().includes(surface);
