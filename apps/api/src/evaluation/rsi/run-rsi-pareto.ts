/**
 * RSI Pareto 보관 CLI.
 *
 *   npm run eval:rsi:pareto                     # 끝난 평가 가운데 아직 보관하지 않은 것을 넣고, 탐색 프론트와 탐색 방향을 찍는다
 *   npm run eval:rsi:pareto -- --split sealed   # 봉인 프론트(사람만 본다 — 제안기에는 나가지 않는다)
 *
 * 평가(npm run eval:rsi)가 끝날 때마다 저절로 보관되므로, 이 명령은 보고 싶을 때나 보관이 밀렸을 때 쓴다. 모델을 부르지 않는다.
 * 전제: .env 의 DATABASE_URL, 마이그레이션 245·250.
 *
 * @module evaluation/rsi/run-rsi-pareto
 */
import * as path from 'path';

if (require.main === module) require('dotenv').config({ path: path.resolve(__dirname, '../../../../../.env'), quiet: true });

import type { ParetoSplit, RsiParetoRepository } from '../../data/repositories/rsi-pareto-repository';
import { pilotDirections, placeOnFront, renderFronts, toParetoPoint } from './pareto';

/** 밀린 평가를 보관한다. 넣은 수를 돌려준다 */
export const archiveEvaluations = (repo: Pick<RsiParetoRepository, 'archivePending'>): Promise<number> => repo.archivePending(toParetoPoint, placeOnFront);

export function parseSplit(argv: readonly string[]): ParetoSplit {
    const i = argv.indexOf('--split');
    const split = i < 0 ? 'pilot' : argv[i + 1];
    if (split !== 'pilot' && split !== 'sealed') throw new Error(`--split 은 pilot 또는 sealed 입니다: ${split}`);
    return split;
}

async function main(): Promise<void> {
    const split = parseSplit(process.argv);
    if (!process.env.DATABASE_URL) throw new Error('평가 기록을 읽으려면 DATABASE_URL 이 필요합니다');
    const { Pool } = await import('pg');
    const { RsiParetoRepository: Repository } = await import('../../data/repositories/rsi-pareto-repository');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    try {
        const repo = new Repository(pool);
        console.log(`새로 보관한 평가 ${await archiveEvaluations(repo)}건`);
        const entries = await repo.list(split);
        for (const line of renderFronts(entries, split)) console.log(line);
        for (const d of pilotDirections(entries)) console.log(`탐색 방향(${d.surfaces.join('·')}, ${d.modelId}): ${d.text}`);
    } finally {
        await pool.end();
    }
}

if (require.main === module) {
    main().catch((e) => {
        console.error('[eval-rsi-pareto] 실패:', e instanceof Error ? e.message : e);
        process.exit(1);
    });
}
