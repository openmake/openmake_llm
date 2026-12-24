/**
 * eslint 경계 규칙 fixture — RSI 제안기(apps/api/src/rsi)는 봉인 케이스를 다루는 평가 모듈을 import 하지 못한다.
 * 저장소의 eslint.config.mjs 를 그대로 읽어 가상 파일을 검사한다(node --test).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const eslint = new ESLint({ cwd: ROOT });

/** 가상 파일을 lint 해 import 제한에 걸린 줄 번호를 돌려준다 */
async function restrictedLines(relPath, code) {
    const [result] = await eslint.lintText(code, { filePath: join(ROOT, relPath) });
    return result.messages.filter((m) => m.ruleId === 'no-restricted-imports').map((m) => m.line);
}

const PROPOSER_FILE = 'apps/api/src/rsi/__boundary_fixture__.ts';

test('제안기는 평가기 안쪽을 import 할 수 없다', async () => {
    const code = [
        "import { openHoldoutCases } from '../evaluation/rsi/sealed-cases';",
        "import { loadCaseCatalog } from '../evaluation/rsi/case-catalog';",
        "import { loadGoldenDataset } from '../evaluation/dataset-loader';",
        "import golden from '../evaluation/golden-agent-tasks.json';",
        "import { sealed } from '@/evaluation/rsi/split-manifest';",
        "import { nested } from '../evaluation/rsi/pilot-cases/inner';",
        "import { RsiParetoRepository } from '../data/repositories/rsi-pareto-repository';",
        "import { RsiPredictionRepository } from '../data/repositories/rsi-prediction-repository';",
        'export const x = [openHoldoutCases, loadCaseCatalog, loadGoldenDataset, golden, sealed, nested, RsiParetoRepository, RsiPredictionRepository];',
        '',
    ].join('\n');
    assert.deepEqual(await restrictedLines(PROPOSER_FILE, code), [1, 2, 3, 4, 5, 6, 7, 8]);
});

test('제안기는 탐색 케이스와 탐색 요약의 통로를 import 할 수 있다', async () => {
    const code = "import { loadPilotCases } from '../evaluation/rsi/pilot-cases';\nimport { readPilotDirections } from '../evaluation/rsi/pilot-direction';\nexport const x = [loadPilotCases, readPilotDirections];\n";
    assert.deepEqual(await restrictedLines(PROPOSER_FILE, code), []);
});

test('제안기에도 Base → Add-on import 금지가 그대로 걸린다', async () => {
    const code = "import { x } from '../addons/skill-runtime/skill-manager';\nexport const y = x;\n";
    assert.deepEqual(await restrictedLines(PROPOSER_FILE, code), [1]);
});

test('평가기 자신은 봉인 모듈을 쓸 수 있다', async () => {
    const code = "import { openHoldoutCases } from './sealed-cases';\nexport const x = openHoldoutCases;\n";
    assert.deepEqual(await restrictedLines('apps/api/src/evaluation/rsi/__boundary_fixture__.ts', code), []);
});
