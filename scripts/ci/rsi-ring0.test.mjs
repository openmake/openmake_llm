import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectFeatures } from './feature-checks.mjs';
import { failureMessage, MANIFEST_PATH, NOT_PINNED, readManifest, roleOf, verify, write } from './rsi-ring0.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const script = resolve(repo, 'scripts/ci/rsi-ring0.mjs');
const E = 'apps/api/src/evaluation';

function fixture(t) {
    const root = mkdtempSync(resolve(tmpdir(), 'rsi-ring0-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const put = (path, text) => { mkdirSync(dirname(resolve(root, path)), { recursive: true }); writeFileSync(resolve(root, path), text); };
    put('docs/rsi/protocol.md', '# 프로토콜\n');
    put(`${E}/golden-a.json`, JSON.stringify({ cases: [{ id: 'a' }, { id: 'b' }], browserCases: [{ id: 'c' }] }));
    put(`${E}/paired-comparison.ts`, 'export const x = 1;\n');
    put(`${E}/run-something.ts`, 'export {};\n');
    return { root, put };
}

test('저장소: 평가셋·채점기·승격 통계·프로토콜이 고정된 해시와 같다', () => {
    const problems = verify(repo);
    assert.ok(problems.length === 0, failureMessage(problems));
});

test('저장소: 추적 중인 골든 데이터는 고정돼 있거나, 고정하지 않는 이유가 적혀 있다', () => {
    const { files } = readManifest(repo);
    const tracked = spawnSync('git', ['ls-files', 'apps/api/src'], { cwd: repo, encoding: 'utf8' }).stdout.split('\n')
        .filter((path) => path.startsWith(`${E}/`) && !/__tests__|\/baselines\//.test(path) && /\.(?:json|png)$/.test(path));
    assert.ok(tracked.length > 0);
    assert.deepEqual(tracked.filter((path) => !files[path] && !NOT_PINNED[path]), []);
    for (const [path, reason] of Object.entries(NOT_PINNED)) {
        assert.ok(reason.trim(), path);
        assert.ok(existsSync(resolve(repo, path)), `없어진 파일이 NOT_PINNED 에 남아 있다: ${path}`);
        assert.equal(files[path], undefined, path);
    }
    assert.equal(files['docs/rsi/protocol.md']?.role, 'protocol');
    assert.equal(files[`${E}/paired-comparison.ts`]?.role, 'statistics');
    assert.equal(files['apps/api/src/utils/bootstrap.ts']?.role, 'statistics');
    for (const mode of ['build', 'plan']) assert.equal(files[`${E}/rsi/code-agent-${mode}.md`]?.role, 'grader');
    assert.equal(files[`${E}/rsi/README.md`], undefined);
});

test('저장소: 프로토콜과 매니페스트는 git 이 추적한다(docs/* 는 기본이 추적 제외)', () => {
    const { status, stdout } = spawnSync('git', ['check-ignore', '--no-index', 'docs/rsi/protocol.md', MANIFEST_PATH], { cwd: repo, encoding: 'utf8' });
    assert.deepEqual([status, stdout], [1, '']);
});

test('갱신한 직후에는 통과하고, 케이스 수를 함께 적는다', (t) => {
    const { root } = fixture(t);
    const manifest = write(root, '최초 고정');
    assert.deepEqual(verify(root), []);
    assert.equal(manifest.files[`${E}/golden-a.json`].cases, 3);
    assert.equal(manifest.files[`${E}/run-something.ts`], undefined);
});

test('제안 모델에게 주는 글을 고쳐도 해시는 그대로이고, 머리말 함수를 고치면 어긋난다', (t) => {
    const { root, put } = fixture(t);
    put('apps/api/src/prompts/rsi-proposal.ts', "export const SYSTEM = '가장 작은 변경을 고릅니다';\n");
    put('apps/api/src/rsi/guidance-heads.ts', "export const BOUNDARY_LABEL = '적용하지 않는 경우:';\n");
    const before = write(root, '최초 고정').ring0Hash;
    put('apps/api/src/prompts/rsi-proposal.ts', "export const SYSTEM = '한 문장으로 씁니다';\n");
    assert.deepEqual(verify(root), []);
    assert.equal(write(root, '다시').ring0Hash, before);
    put('apps/api/src/rsi/guidance-heads.ts', "export const BOUNDARY_LABEL = '예외:';\n");
    assert.deepEqual(verify(root), ['바뀜: apps/api/src/rsi/guidance-heads.ts']);
});

test('바뀜·없어짐·미등록을 각각 짚어 준다', (t) => {
    const { root, put } = fixture(t);
    put(`${E}/golden-b.json`, '{"cases":[]}');
    write(root, '최초 고정');
    put(`${E}/golden-a.json`, '{"cases":[{"id":"a"}]}');
    put('docs/rsi/protocol.md', '# 프로토콜\n기준을 낮춘다\n');
    put(`${E}/redteam/golden-new.json`, '{"cases":[]}');
    rmSync(resolve(root, `${E}/golden-b.json`));
    assert.deepEqual(verify(root).sort(), [`미등록: ${E}/redteam/golden-new.json`, `바뀜: ${E}/golden-a.json`, '바뀜: docs/rsi/protocol.md', `없어짐: ${E}/golden-b.json`].sort());
});

test('매니페스트의 해시만 손으로 고치면 이력이 맞지 않아 실패한다', (t) => {
    const { root, put } = fixture(t);
    write(root, '최초 고정');
    put(`${E}/golden-a.json`, '{"cases":[]}');
    const forged = readManifest(root);
    forged.files = write(root, '임시').files;
    writeFileSync(resolve(root, MANIFEST_PATH), JSON.stringify(forged));
    assert.deepEqual(verify(root), ['ring0Hash 가 파일 목록과 맞지 않음']);
    const { ring0Hash } = write(root, '임시');
    writeFileSync(resolve(root, MANIFEST_PATH), JSON.stringify({ ...forged, ring0Hash }));
    assert.match(verify(root).join(), /마지막 변경 이력/);
});

test('갱신은 사유가 있어야 하고 이력에 쌓이며, 내용이 같으면 이력을 늘리지 않는다', (t) => {
    const { root, put } = fixture(t);
    assert.throws(() => write(root, '  '), /--reason/);
    write(root, '최초 고정', '2026-01-01');
    write(root, '같은 내용', '2026-01-02');
    put(`${E}/golden-a.json`, '{"cases":[]}');
    write(root, '케이스 교체', '2026-01-03');
    assert.deepEqual(readManifest(root).history.map((h) => [h.date, h.reason]), [['2026-01-01', '최초 고정'], ['2026-01-03', '케이스 교체']]);
});

test('명령: 어긋나면 1, 갱신하면 0 으로 끝난다', (t) => {
    const { root, put } = fixture(t);
    const run = (...args) => spawnSync(process.execPath, [script, '--root', root, ...args], { encoding: 'utf8' });
    assert.equal(run().status, 1);
    assert.equal(run('--write').status, 1);
    assert.equal(run('--write', '--reason', '최초 고정').status, 0);
    assert.equal(run().status, 0);
    put(`${E}/paired-comparison.ts`, 'export const x = 2;\n');
    const drifted = run();
    assert.equal(drifted.status, 1);
    assert.match(drifted.stderr, /바뀜: .*paired-comparison\.ts/);
    assert.match(drifted.stderr, /node scripts\/ci\/rsi-ring0\.mjs --write --reason/);
});

test('고정된 파일을 바꾼 PR 은 병합 뒤 검사에서도 이 시험을 돌린다', () => {
    for (const path of [...Object.keys(readManifest(repo).files), `${E}/golden-new.json`]) assert.equal(selectFeatures([path]).pipeline, true, path);
    assert.equal(selectFeatures([`${E}/run-evaluation.ts`]).pipeline, false);
});

test('규칙: 시험 폴더·실행기·기준선은 고정 대상이 아니다', () => {
    assert.equal(roleOf(`${E}/baselines/budget-baseline.json`), undefined);
    assert.equal(roleOf(`${E}/run-evaluation.ts`), undefined);
    assert.equal(roleOf(`${E}/redteam/redteam-evaluator.ts`), 'grader');
    assert.equal(roleOf('docs/rsi/baseline.md'), undefined);
    assert.equal(roleOf(`${E}/golden-compaction.json`), undefined);
    assert.equal(roleOf('apps/api/src/addons/sample/evaluation/golden-a.json'), undefined);
    // 분할·봉인 접근·쌍 평가 실행기·원장 — 하나라도 빠지면 제안기가 자기 시험지를 고칠 수 있다
    assert.equal(roleOf(`${E}/rsi/splits.json`), 'dataset');
    for (const f of ['sealed-cases', 'pilot-cases', 'case-catalog', 'split-manifest', 'settings', 'paired-runner', 'staged-evaluation', 'real-executor', 'run-rsi-evaluation']) {
        assert.equal(roleOf(`${E}/rsi/${f}.ts`), 'grader', f);
    }
    for (const f of ['rsi-holdout-ledger', 'rsi-evaluation', 'rsi-pareto', 'rsi-prediction', 'rsi-editor']) assert.equal(roleOf(`apps/api/src/data/repositories/${f}-repository.ts`), 'grader', f);
    for (const f of ['real-response-generator', 'real-tool-call-observer', 'redteam/real-redteam-runner']) assert.equal(roleOf(`${E}/${f}.ts`), 'grader', f);
    // 게이트에 보일 기록을 고르는 곳과, 봉인을 열지 정하는 판정의 글
    assert.equal(roleOf('apps/api/src/data/repositories/rsi-gate-repository.ts'), 'gate');
    assert.equal(roleOf('apps/api/src/prompts/rsi-outcome.ts'), 'grader');
    assert.equal(roleOf('apps/api/src/data/repositories/rsi-evidence-repository.ts'), undefined);
    // 게이트의 "글이 겹친다" 를 정하는 셈. 제안·비평 모델에 주는 글은 판정에 쓰지 않아 두지 않는다 — 고칠 때마다 탐색이 무효가 되지 않게
    for (const f of ['critic', 'candidate-types', 'guidance-heads', 'manual-critique', 'text-guard']) assert.equal(roleOf(`apps/api/src/rsi/${f}.ts`), 'gate', f);
    // 견줄 지침·거부 원장·비평 결과를 읽는 곳과, 받지 않는 글의 모양. 겹침 문턱은 판정 수치(config/rsi-gate)와 함께 있다
    for (const f of ['candidate', 'rejection', 'manual']) assert.equal(roleOf(`apps/api/src/data/repositories/rsi-${f}-repository.ts`), 'gate', f);
    assert.equal(roleOf('apps/api/src/config/rsi-text-rules.ts'), 'gate');
    const gateConfig = readFileSync(new URL('../../apps/api/src/config/rsi-gate.ts', import.meta.url), 'utf8');
    for (const name of ['NGRAM', 'SIMILARITY', 'CONTAINED', 'MAX_NEARBY']) assert.match(gateConfig, new RegExp(`^    ${name}: [0-9.]+,$`, 'm'), name);
    // 판정에 닿지 않는 것은 고정하지 않는다 — 고쳐도 이미 잰 탐색이 무효가 되지 않는다
    for (const f of ['rsi/proposer', 'rsi/llm-json', 'rsi/role-model', 'config/rsi', 'prompts/rsi-proposal', 'prompts/rsi-critic']) assert.equal(roleOf(`apps/api/src/${f}.ts`), undefined, f);
    for (const f of ['rsi-critic', 'rsi-proposal']) assert.equal(roleOf(`apps/api/src/prompts/${f}.ts`), undefined, f);
});
