// RSI Ring 0 매니페스트 — 자기개선 루프가 바꿀 수 없는 파일(평가셋·채점기·승격 통계·프로토콜)을 sha256 으로 고정한다.
// 규칙 문서: docs/rsi/protocol.md 2절.
//   node scripts/ci/rsi-ring0.mjs                     검증 — 어긋나면 종료 코드 1
//   node scripts/ci/rsi-ring0.mjs --write --reason "…"  매니페스트 갱신(사유 필수, 이력에 남는다)
//   --root <폴더>                                      다른 폴더를 본다(시험용)
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isEntrypoint } from './entrypoint.mjs';

export const MANIFEST_PATH = 'docs/rsi/ring0-manifest.json';
// Ring 0 파일(RULES)이나 아래 파일을 바꾼 PR 은 검토한 뒤 이 라벨을 붙여야 자동 병합한다(scripts/pipeline/ring0-review.mjs).
export const REVIEW_LABEL = 'ring0-reviewed';
// 매니페스트와 그것을 지키는 코드 — 해시 검사와 그 검사를 CI 에서 돌리는 자리, 라벨 판정과 그 판정을 부르는 자리(가져다 쓰는 모듈까지).
// 지키는 코드를 무력하게 고치면 매니페스트를 건드리지 않고 채점기를 바꿀 수 있다.
// 루트 package.json 도 검사를 돌리는 자리지만 자주 바뀌어, 시험 스크립트 줄이 바뀐 때만 본다(ring0-review.mjs).
export const REVIEWED_PATHS = [
  MANIFEST_PATH,
  'scripts/ci/rsi-ring0.mjs',
  'scripts/ci/rsi-ring0.test.mjs',
  'scripts/ci/entrypoint.mjs',
  'scripts/pipeline/ring0-review.mjs',
  'scripts/pipeline/github.mjs',
  'scripts/pipeline/promotion.mjs',
  '.github/workflows/ci.yml',
  'scripts/ci/release-only-pr.mjs', // 참이면 CI 가 해시 검사를 포함한 시험 묶음을 건너뛴다
  '.github/workflows/ring0-review.yml',
  '.github/workflows/auto-merge.yml',
];
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

// 이 폴더들만 훑는다. 규칙에 걸리는 파일이 새로 생기면 "미등록" 으로 실패한다 — 등록 없이 늘거나 바뀌지 않게.
const SCAN_ROOTS = ['apps/api/src', 'docs/rsi'];
const SKIP_DIRS = new Set(['node_modules', 'dist', '__tests__']);
// 고정하는 것은 승격 판정의 입력과 채점기뿐이다(Base 의 evaluation/). add-on 의 평가셋은 승격에 쓰지 않으므로 규칙에 걸리지 않는다.
export const RULES = [
  { role: 'protocol', pattern: /^docs\/rsi\/protocol\.md$/ },
  { role: 'statistics', pattern: /^apps\/api\/src\/(?:evaluation\/paired-comparison|utils\/bootstrap)\.ts$/ },
  { role: 'control', pattern: /^apps\/api\/src\/(?:rsi\/(?:kill-switch|canary-(?:watch|rules)|expiry|retention|surfaces)|data\/repositories\/rsi-(?:canary-watch|collection|expiry)-repository)\.ts$/ },
  { role: 'gate', pattern: /^apps\/api\/src\/(?:rsi\/gate(?:-runner)?|config\/rsi-gate|data\/repositories\/rsi-(?:promotion|suggestion)-repository)\.ts$/ },
  { role: 'dataset', pattern: /^apps\/api\/src\/evaluation\/(?:.+\/)?golden-[^/]+\.json$/ },
  { role: 'dataset', pattern: /^apps\/api\/src\/evaluation\/(?:.+\/)?fixtures\/.+$/ },
  { role: 'dataset', pattern: /^apps\/api\/src\/evaluation\/long-context-fixtures\.ts$/ },
  { role: 'grader', pattern: /^apps\/api\/src\/evaluation\/(?:.+\/)?[^/]+-evaluator\.ts$/ },
  { role: 'grader', pattern: /^apps\/api\/src\/evaluation\/(?:agent-task-dataset|dataset-loader)\.ts$/ },
  // 분할 목록과, 봉인을 여는 길·쌍 평가 실행기·노출 원장·평가 기록. 폴더 전체라 파일이 늘면 "미등록" 으로 드러난다.
  { role: 'dataset', pattern: /^apps\/api\/src\/evaluation\/rsi\/[^/]+\.json$/ },
  { role: 'grader', pattern: /^apps\/api\/src\/evaluation\/rsi\/[^/]+\.ts$/ },
  // 코드 에이전트의 지시문 원문 — 재는 대상의 일부다
  { role: 'grader', pattern: /^apps\/api\/src\/evaluation\/rsi\/code-agent-[^/]+\.md$/ },
  { role: 'grader', pattern: /^apps\/api\/src\/data\/repositories\/rsi-(?:holdout-ledger|evaluation|pareto|prediction|editor)-repository\.ts$/ },
  // 쌍 평가 실행기가 케이스를 실제 모델로 돌릴 때 쓰는 실행기
  { role: 'grader', pattern: /^apps\/api\/src\/evaluation\/(?:real-response-generator|real-tool-call-observer|redteam\/real-redteam-runner)\.ts$/ },
  // 게이트에 어떤 기록을 보일지 고르는 곳과, 봉인을 열지 정하는 예측의 LLM 판정 글
  { role: 'gate', pattern: /^apps\/api\/src\/data\/repositories\/rsi-gate-repository\.ts$/ },
  { role: 'grader', pattern: /^apps\/api\/src\/prompts\/rsi-outcome\.ts$/ },
  // 게이트가 "글이 겹친다"(overlaps_guidance)를 정하는 셈과, 그 셈이 견줄 글을 만드는 곳, 직접 쓴 후보의 비평을 돌려 결과를 정하는 곳
  { role: 'gate', pattern: /^apps\/api\/src\/rsi\/(?:critic|candidate-types|guidance-heads|manual-critique)\.ts$/ },
  // 판정할 후보와 견줄 지침, 거부 원장, 직접 쓴 후보의 비평 결과를 읽고 적는 곳
  { role: 'gate', pattern: /^apps\/api\/src\/data\/repositories\/rsi-(?:candidate|rejection|manual)-repository\.ts$/ },
  // 받지 않는 글의 모양과 그것을 대 보는 곳. 판정에 닿지 않는 것(제안·비평 모델에게 주는 글, 모델을 부르는 길)은 두지 않는다 — 까닭은 docs/rsi/protocol.md 2절
  { role: 'gate', pattern: /^apps\/api\/src\/(?:rsi\/text-guard|config\/rsi-text-rules)\.ts$/ },
];
// 모양은 규칙에 걸리지만 승격 판정에 쓰지 않아 고정하지 않는 파일과 이유. 새 골든셋·채점기는 여기 적거나 등록해야 검증을 통과한다.
const E = 'apps/api/src/evaluation';
export const NOT_PINNED = {
  [`${E}/golden-compaction.json`]: '모델을 부르지 않는 결정적 평가(접기 뒤 회상)',
  [`${E}/compaction-recall-evaluator.ts`]: '위 평가의 채점기',
  [`${E}/golden-memory-rank.json`]: '모델을 부르지 않는 결정적 평가(메모리 주입 순서)',
  [`${E}/memory-rank-evaluator.ts`]: '위 평가의 채점기',
  [`${E}/golden-trajectory.json`]: '궤적 채점기 자체를 확인하는 예제 — 에이전트의 과제가 아니다',
  [`${E}/golden-tool-selection-mcp-servers.json`]: '실제 모델로 돌리는 실행기가 없다',
  [`${E}/router-evaluator.ts`]: '라우팅 정확도 — 승격 지표가 아니다',
};
// 케이스 수로 세는 최상위 배열 이름 — 갱신 diff 에서 케이스가 줄었는지 한눈에 보이게 함께 적는다.
const CASE_ARRAYS = ['cases', 'browserCases', 'scenarios', 'goals'];

const sha256 = data => createHash('sha256').update(data).digest('hex');
export const roleOf = path => (NOT_PINNED[path] ? undefined : RULES.find(rule => rule.pattern.test(path))?.role);

function walk(root, dir, out) {
  if (!existsSync(resolve(root, dir))) return;
  for (const entry of readdirSync(resolve(root, dir), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) walk(root, path, out); }
    // 심볼릭 링크도 센다 — 링크로 바꿔치기한 파일이 검사 밖으로 빠지지 않게 가리키는 내용을 해시한다.
    else if (roleOf(path)) out.push(path);
  }
}

export function countCases(path, text) {
  if (!path.endsWith('.json')) return undefined;
  const data = JSON.parse(text);
  const arrays = CASE_ARRAYS.filter(name => Array.isArray(data?.[name]));
  return arrays.length ? arrays.reduce((sum, name) => sum + data[name].length, 0) : undefined;
}

/** 파일 집합 전체를 대표하는 해시 하나 — 평가 기록에 이 값을 남기면 어떤 검증기로 쟀는지 되짚을 수 있다. */
export function ring0Hash(files) {
  return sha256(Object.keys(files).sort().map(path => `${path}\0${files[path].sha256}\n`).join(''));
}

export function collect(root = repoRoot) {
  const paths = [];
  for (const dir of SCAN_ROOTS) walk(root, dir, paths);
  const files = {};
  for (const path of paths.sort()) {
    const data = readFileSync(resolve(root, path));
    const cases = countCases(path, data.toString('utf8'));
    files[path] = { role: roleOf(path), sha256: sha256(data), ...(cases === undefined ? {} : { cases }) };
  }
  return files;
}

export function readManifest(root = repoRoot) {
  const path = resolve(root, MANIFEST_PATH);
  if (!existsSync(path)) throw new Error(`Ring 0 매니페스트가 없습니다: ${MANIFEST_PATH}`);
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** 어긋난 점을 문장 목록으로 돌려준다 — 비어 있으면 통과. */
export function verify(root = repoRoot) {
  const manifest = readManifest(root);
  const pinned = manifest.files ?? {};
  const actual = collect(root);
  const problems = [];
  for (const path of Object.keys(pinned)) {
    if (!actual[path]) problems.push(`없어짐: ${path}`);
    else if (actual[path].sha256 !== pinned[path].sha256) problems.push(`바뀜: ${path}`);
    else if (actual[path].role !== pinned[path].role || actual[path].cases !== pinned[path].cases) problems.push(`매니페스트 표기가 실제와 다름: ${path}`);
  }
  for (const path of Object.keys(actual)) if (!pinned[path]) problems.push(`미등록: ${path}`);
  const last = manifest.history?.at(-1);
  if (manifest.ring0Hash !== ring0Hash(pinned)) problems.push('ring0Hash 가 파일 목록과 맞지 않음');
  if (!last?.reason || last.ring0Hash !== manifest.ring0Hash) problems.push('마지막 변경 이력이 지금 해시의 것이 아님(사유 없이 고친 매니페스트)');
  return problems;
}

/** 검증이 실패했을 때 보일 글 — 무엇이 어긋났고 무엇을 돌리면 되는지. CI 시험과 명령이 같은 글을 쓴다. */
export function failureMessage(problems) {
  return [
    'Ring 0 검증 실패 — 자기개선(RSI)의 승격 판정에 쓰는 평가셋·채점기·통계·프로토콜이 고정된 해시와 다릅니다:',
    ...problems.map(p => `  - ${p}`),
    '의도한 변경이면 저장소 루트에서 아래를 돌리고, 바뀐 docs/rsi/ring0-manifest.json 을 같은 PR 에 넣으세요:',
    '  node scripts/ci/rsi-ring0.mjs --write --reason "<왜 바꿨는지 한 줄>"',
    `Ring 0 을 바꾼 PR 은 CI 가 통과해도 자동 병합하지 않습니다. 사유와 바뀐 파일을 검토한 뒤 ${REVIEW_LABEL} 라벨을 붙여야 합니다.`,
    '승격 판정에 쓰지 않는 새 평가셋·채점기라면 등록하는 대신 scripts/ci/rsi-ring0.mjs 의 NOT_PINNED 에 이유와 함께 적으세요.',
  ].join('\n');
}

export function write(root = repoRoot, reason, date = new Date().toISOString().slice(0, 10)) {
  if (!reason?.trim()) throw new Error('--reason 이 필요합니다: Ring 0 은 사유를 남기고만 바꿉니다');
  const files = collect(root);
  const hash = ring0Hash(files);
  const previous = existsSync(resolve(root, MANIFEST_PATH)) ? readManifest(root) : {};
  const history = previous.history ?? [];
  const next = { version: 1, algorithm: 'sha256', ring0Hash: hash, files, history: history.at(-1)?.ring0Hash === hash ? history : [...history, { date, reason: reason.trim(), ring0Hash: hash }] };
  writeFileSync(resolve(root, MANIFEST_PATH), JSON.stringify(next, null, 2) + '\n');
  return next;
}

if (isEntrypoint(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    const value = name => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
    const root = value('--root') ? resolve(value('--root')) : repoRoot;
    if (args.includes('--write')) {
      const manifest = write(root, value('--reason'));
      console.log(`Ring 0 매니페스트 갱신: 파일 ${Object.keys(manifest.files).length}개, ${manifest.ring0Hash}`);
    } else {
      const problems = verify(root);
      if (problems.length) {
        console.error(failureMessage(problems));
        process.exitCode = 1;
      } else console.log(`Ring 0 검증 통과: ${readManifest(root).ring0Hash}`);
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
