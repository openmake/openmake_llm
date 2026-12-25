/**
 * 봉인 경계 — 제안기 쪽 코드(src/rsi)가 봉인·앵커 케이스 본문에 닿을 수 없는지 소스로 확인한다.
 * 검사기가 정말 잡는지는 경계를 어긴 작은 소스 묶음을 만들어 본다.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { findHoldoutAccess, findOutsideHoldoutImporters } from './access-boundary-scan';

const SRC_ROOT = path.resolve(__dirname, '../../..');

describe('저장소 — 제안기는 봉인 케이스에 닿지 않는다', () => {
    test('src/rsi 에서 평가기 안쪽으로 가는 길이 없다', () => {
        expect(findHoldoutAccess(SRC_ROOT)).toEqual([]);
    });

    test('봉인 본문을 다루는 모듈은 평가 폴더 밖에서 부르지 않는다 — 다른 모듈을 거쳐서도', () => {
        expect(findOutsideHoldoutImporters(SRC_ROOT)).toEqual([]);
    });
});

describe('검사기 — 경계를 어긴 코드를 잡는다', () => {
    let root: string;
    const write = (files: Record<string, string>): void => {
        for (const [name, code] of Object.entries(files)) {
            fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
            fs.writeFileSync(path.join(root, name), code);
        }
    };
    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'rsi-boundary-'));
        write({
            'evaluation/rsi/pilot-cases.ts': "import { all } from './case-catalog';\nexport const pilot = all;\n",
            'evaluation/rsi/case-catalog.ts': 'export const all = [];\n',
            'evaluation/rsi/sealed-cases.ts': 'export const open = 1;\n',
            'evaluation/dataset-loader.ts': 'export const load = 1;\n',
        });
    });
    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    test('허용된 통로(pilot-cases, pilot-direction)만 쓰면 위반이 없다 — 통로 안쪽은 따라가지 않는다', () => {
        write({
            'data/repositories/rsi-pareto-repository.ts': 'export const list = 1;\n',
            'evaluation/rsi/pilot-direction.ts': "import { list } from '../../data/repositories/rsi-pareto-repository';\nexport const direction = list;\n",
            'rsi/proposer.ts': "import { pilot } from '../evaluation/rsi/pilot-cases';\nimport { direction } from '../evaluation/rsi/pilot-direction';\nexport const x = [pilot, direction];\n",
        });
        expect(findHoldoutAccess(root)).toEqual([]);
    });

    test.each([
        ['바로 import', "import { open } from '../evaluation/rsi/sealed-cases';\nexport const x = open;\n", /proposer\.ts → evaluation\/rsi\/sealed-cases\.ts/],
        ['타입만 import', "import type { load } from '../evaluation/dataset-loader';\nexport type X = typeof load;\n", /evaluation\/dataset-loader\.ts/],
        ['경로 별칭', "export { all } from '@/evaluation/rsi/case-catalog';\n", /case-catalog\.ts/],
        ['동적 import', "export const x = () => import('../evaluation/rsi/sealed-cases');\n", /sealed-cases\.ts/],
        ['require', "export const x = require('../evaluation/dataset-loader');\n", /dataset-loader\.ts/],
        ['변수로 고른 모듈', "const name = ['sealed', 'cases'].join('-');\nexport const x = () => import('../evaluation/rsi/' + name);\n", /proposer\.ts:2 어떤 모듈을/],
        ['평가셋 파일을 직접 읽기', "import * as fs from 'fs';\nexport const x = fs.readFileSync('apps/api/src/x/golden-agent-tasks.json', 'utf8');\n", /golden-agent-tasks\.json/],
        ['매니페스트를 직접 읽기', "import * as fs from 'fs';\nexport const x = (d: string) => fs.readFileSync(`${d}/splits.json`, 'utf8');\n", /splits\.json/],
    ])('%s', (_name, code, expected) => {
        write({ 'rsi/proposer.ts': code });
        const found = findHoldoutAccess(root);
        expect(found.length).toBeGreaterThan(0);
        expect(found.join('\n')).toMatch(expected);
    });

    test('봉인 결과가 섞인 저장소를 통로 없이 읽는 것도 잡는다', () => {
        write({ 'data/repositories/rsi-pareto-repository.ts': 'export const list = 1;\n', 'rsi/proposer.ts': "import { list } from '../data/repositories/rsi-pareto-repository';\nexport const x = list;\n" });
        expect(findHoldoutAccess(root)).toEqual([expect.stringContaining('봉인 결과가 섞인 저장소')]);
    });

    test('다른 모듈을 거쳐 닿는 길도 잡고, 지나온 순서를 보여 준다', () => {
        write({
            'rsi/proposer.ts': "import { help } from '../services/helper';\nexport const x = help;\n",
            'services/helper.ts': "import { load } from '../evaluation/dataset-loader';\nexport const help = load;\n",
        });
        expect(findHoldoutAccess(root)).toEqual([expect.stringContaining('rsi/proposer.ts → services/helper.ts → evaluation/dataset-loader.ts')]);
    });

    test('평가 폴더 밖의 다른 코드가 봉인 모듈을 부르는 것도 잡는다', () => {
        write({ 'routes/leak.ts': "import { open } from '../evaluation/rsi/sealed-cases';\nexport const x = open;\n" });
        expect(findOutsideHoldoutImporters(root)).toEqual(['routes/leak.ts']);
        write({ 'routes/leak.ts': "import { loadSealedResponses } from '../evaluation/rsi/sealed-dataset';\nexport const x = loadSealedResponses;\n" });
        expect(findOutsideHoldoutImporters(root)).toEqual(['routes/leak.ts']);
        write({ 'routes/leak.ts': "import { loadCodeCases } from '../evaluation/rsi/code-agent-cases';\nexport const x = loadCodeCases;\n" });
        expect(findOutsideHoldoutImporters(root)).toEqual(['routes/leak.ts']);
    });

    test.each(['sealed-cases', 'sealed-dataset', 'case-catalog', 'code-agent-cases', 'staged-evaluation', '../dataset-loader'])('관리자 응답의 셈이 %s 에 닿으면 잡는다 — 셈 파일이 끌어들여도', (module) => {
        write({
            [`evaluation/rsi/${module}.ts`]: 'export const open = 1;\n',
            'evaluation/rsi/headroom.ts': 'export const h = 1;\n',
            'services/rsi-pilot-findings.ts': "import { h } from '../evaluation/rsi/headroom';\nexport const x = h;\n",
        });
        expect(findOutsideHoldoutImporters(root)).toEqual([]);
        write({ 'evaluation/rsi/headroom.ts': `import './${module}';\nexport const h = 1;\n` });
        expect(findOutsideHoldoutImporters(root)).toEqual([expect.stringMatching(/^services\/rsi-pilot-findings\.ts → evaluation\/rsi\/headroom\.ts → /)]);
    });

    test('평가 폴더 안의 다른 모듈을 거쳐 봉인 모듈에 닿는 것도 잡고, 지나온 순서를 보여 준다', () => {
        write({
            'evaluation/rsi/pure.ts': 'export const score = 1;\n',
            'evaluation/rsi/runner.ts': "import { open } from './sealed-cases';\nexport const run = open;\n",
            'evaluation/rsi/stage.ts': "import { score } from './pure';\nimport { run } from './runner';\nexport const stage = [score, run];\n",
            'services/fine.ts': "import { score } from '../evaluation/rsi/pure';\nimport { pilot } from '../evaluation/rsi/pilot-cases';\nexport const x = [score, pilot];\n",
        });
        // 셈만 하는 모듈과, 제안기에 열어 둔 통로는 괜찮다
        expect(findOutsideHoldoutImporters(root)).toEqual([]);
        write({ 'services/leak.ts': "import { stage } from '../evaluation/rsi/stage';\nexport const x = stage;\n" });
        expect(findOutsideHoldoutImporters(root)).toEqual(['services/leak.ts → evaluation/rsi/stage.ts → evaluation/rsi/runner.ts → evaluation/rsi/sealed-cases.ts']);
        write({ 'services/leak.ts': "export const x = async () => (await import('../evaluation/rsi/runner')).run;\n" });
        expect(findOutsideHoldoutImporters(root)).toEqual(['services/leak.ts → evaluation/rsi/runner.ts → evaluation/rsi/sealed-cases.ts']);
    });
});
