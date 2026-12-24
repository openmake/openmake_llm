/**
 * 탐색 방향 — 제안기 쪽 코드(src/rsi)가 평가 결과에서 읽을 수 있는 통로. 탐색 분할의 요약만 내준다.
 *
 * 봉인 결과를 요약에 섞으면 제안기가 봉인 점수에 맞춰 가고, 그 봉인은 더 이상 증거가 아니다. 후보 이름과 케이스별 결과도 내주지 않는다.
 *
 * @module evaluation/rsi/pilot-direction
 */
import type { Pool } from 'pg';
import { RsiParetoRepository } from '../../data/repositories/rsi-pareto-repository';
import { pilotDirections, type PilotDirection } from './pareto';
import { loadSplitManifest, splitManifestHash } from './split-manifest';

export type { PilotDirection } from './pareto';

/** 지금 분할로 잰 탐색 결과의 요약 — 아직 잰 후보가 없으면 빈 목록 */
export async function readPilotDirections(pool: Pool): Promise<PilotDirection[]> {
    return pilotDirections(await new RsiParetoRepository(pool).listPilot(splitManifestHash(loadSplitManifest())));
}
