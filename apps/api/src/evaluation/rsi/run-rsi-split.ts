/**
 * RSI 분할 매니페스트 CLI.
 *
 *   npm run eval:rsi:split                          # 확인 — 매니페스트가 지금 평가셋과 맞는지, 작업유형별 봉인 수와 부족분. 어긋나면 exit 1
 *   npm run eval:rsi:split -- --write               # 다시 만들기 — 배정된 케이스는 제자리, 새 케이스만 배정(splits.json 을 PR 에 포함)
 *   npm run eval:rsi:split -- --write --retire tool-selection:tool-ws-001   # 본문이 노출된 케이스를 탐색으로 내린다
 *   npm run eval:rsi:split -- --write --from-ledger # 노출 원장(DATABASE_URL)의 disclosure 케이스를 내린다
 *   npm run eval:rsi:split -- --exposures           # 노출 원장 요약(DATABASE_URL)
 *
 * 케이스 본문은 찍지 않는다. 모델을 부르지 않는다. 원장을 읽을 때만 .env 를 읽는다(그 밖에는 CI·로컬 어디서나 같은 결과).
 *
 * @module evaluation/rsi/run-rsi-split
 */
import * as fs from 'fs';
import * as path from 'path';

// 설정 모듈은 import 시점에 환경을 검사한다 — 정적 import 보다 먼저 채운다(run-tool-selection-evaluation 과 같은 방식)
if (require.main === module) {
    if (['--from-ledger', '--exposures'].some((f) => process.argv.includes(f))) {
        require('dotenv').config({ path: path.resolve(__dirname, '../../../../../.env'), quiet: true });
    } else {
        process.env.NODE_ENV ??= 'test';
        process.env.JWT_SECRET ??= 'omk-eval-rsi-split-offline-placeholder-secret-0000';
    }
}

import type { RsiHoldoutLedgerRepository } from '../../data/repositories/rsi-holdout-ledger-repository';
import { catalogExclusions, catalogSources, loadCaseCatalog } from './case-catalog';
import { buildSplitManifest, diffSplitManifest, loadSplitManifest, serializeSplitManifest, splitCapacity, SPLIT_MANIFEST_PATH, type SplitCapacityRow } from './split-manifest';

function argValue(flag: string): string | undefined {
    const i = process.argv.indexOf(flag);
    return i >= 0 ? process.argv[i + 1] : undefined;
}

async function withLedger<T>(fn: (repo: RsiHoldoutLedgerRepository) => Promise<T>): Promise<T> {
    if (!process.env.DATABASE_URL) throw new Error('노출 원장을 읽으려면 DATABASE_URL 이 필요합니다');
    const { Pool } = await import('pg');
    const { RsiHoldoutLedgerRepository: Repository } = await import('../../data/repositories/rsi-holdout-ledger-repository');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    try {
        return await fn(new Repository(pool));
    } finally {
        await pool.end();
    }
}

/** PURE: 작업유형별 표 */
export function renderCapacity(rows: readonly SplitCapacityRow[]): string {
    const sum = (k: 'pilot' | 'sealed' | 'anchor' | 'target' | 'shortage'): number => rows.reduce((n, r) => n + r[k], 0);
    const line = (name: string, r: Omit<SplitCapacityRow, 'taskType'>): string => `  ${name.padEnd(20)} 탐색 ${r.pilot} · 봉인 ${r.sealed} · 앵커 ${r.anchor} · 봉인 목표 ${r.target} · 부족 ${r.shortage}`;
    return [
        ...rows.map((r) => line(r.taskType, r)),
        line('합계', { pilot: sum('pilot'), sealed: sum('sealed'), anchor: sum('anchor'), target: sum('target'), shortage: sum('shortage') }),
    ].join('\n');
}

async function main(): Promise<boolean> {
    if (process.argv.includes('--exposures')) {
        const rows = await withLedger((repo) => repo.summarize());
        console.log(`노출 원장 — 케이스 ${rows.length}건`);
        for (const r of rows) console.log(`  ${r.caseId}: 본문 노출 ${r.disclosures}회 · 평가 ${r.evaluations}회 · 마지막 ${r.lastExposedAt}`);
        return true;
    }
    const catalog = loadCaseCatalog();
    if (process.argv.includes('--write')) {
        const previous = fs.existsSync(SPLIT_MANIFEST_PATH) ? loadSplitManifest() : undefined;
        const disclosed = [
            ...(argValue('--retire')?.split(',').map((x) => x.trim()).filter(Boolean) ?? []),
            ...(process.argv.includes('--from-ledger') ? await withLedger((repo) => repo.listDisclosed()) : []),
        ];
        const next = buildSplitManifest({ cases: catalog, sources: catalogSources(catalog), excluded: catalogExclusions(), ...(previous ? { previous } : {}), disclosed });
        fs.writeFileSync(SPLIT_MANIFEST_PATH, serializeSplitManifest(next));
        console.log(`분할 매니페스트를 썼습니다: ${SPLIT_MANIFEST_PATH}`);
    }
    const manifest = loadSplitManifest();
    const drift = diffSplitManifest(manifest, catalog);
    console.log(`\nRSI 분할 — 케이스 ${manifest.cases.length}건\n${renderCapacity(splitCapacity(manifest))}`);
    for (const e of manifest.excluded) console.log(`  제외 ${e.file} ${e.cases}건: ${e.reason}`);
    const problems = Object.entries({ '배정되지 않음': drift.unassigned, '평가셋에서 사라짐': drift.missing, '내용이 바뀜': drift.changed }).filter(([, keys]) => keys.length);
    for (const [name, keys] of problems) console.log(`  ✗ ${name}: ${keys.join(', ')}`);
    if (problems.length) console.log('평가셋이 바뀌었습니다 — npm --workspace apps/api run eval:rsi:split -- --write 로 다시 만들어 같은 PR 에 넣으세요.');
    return problems.length === 0;
}

if (require.main === module) {
    main().then((ok) => process.exit(ok ? 0 : 1)).catch((e) => {
        console.error('[rsi-split] 실패:', e);
        process.exit(1);
    });
}
