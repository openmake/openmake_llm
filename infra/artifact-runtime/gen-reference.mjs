#!/usr/bin/env node
/**
 * 모델용 디자인 시스템(Astryx) 컴포넌트 참조를 만든다 — 설치된 @astryxdesign/cli 의 컴포넌트 문서(`astryx --json component <이름>`)
 * 에서 골라 둔 컴포넌트의 props(필수 표시·형식·기본값)를 한 줄씩 뽑아 TS 모듈로 쓴다.
 *
 *   node infra/artifact-runtime/gen-reference.mjs           # apps/api/src/prompts/astryx-reference.generated.ts 를 쓴다
 *   node infra/artifact-runtime/gen-reference.mjs --check   # 지금 파일이 설치된 판의 결과와 같은지만 본다(다르면 exit 1)
 *
 * 디자인 시스템 판을 올리면 다시 돌린다 — API 시험(design-system-guide.test.ts)이 참조의 판과 apps/web 의 판이 다르면 실패한다.
 * 모델이 props 를 지어내지 않게(예: Button 은 children 이 아니라 label) 손으로 옮겨 적지 않고 문서에서 뽑는다.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isEntrypoint } from '../../scripts/ci/entrypoint.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const require = createRequire(import.meta.url);
export const OUTPUT = join(ROOT, 'apps/api/src/prompts/astryx-reference.generated.ts');

/** 참조에 싣는 컴포넌트 — 아티팩트(대시보드·폼·표·카드)에 자주 쓰고 props 문서가 있는 것. 순서가 곧 출력 순서. */
export const COMPONENTS = [
  // 배치
  'VStack', 'HStack', 'Grid', 'GridSpan', 'Center', 'Card', 'Section', 'Divider', 'Layout', 'LayoutHeader', 'LayoutContent',
  // 글
  'Heading', 'Text', 'Badge', 'StatusDot', 'Avatar', 'Banner', 'EmptyState', 'ProgressBar',
  // 데이터
  'Table', 'List', 'ListItem', 'MetadataList', 'MetadataListItem',
  // 입력·동작
  'Button', 'ToggleButton', 'TextInput', 'TextArea', 'NumberInput', 'Selector', 'CheckboxInput', 'Switch', 'Slider',
  'RadioList', 'RadioListItem', 'SegmentedControl', 'SegmentedControlItem', 'TabList', 'Tab', 'Field', 'Dialog',
];

/** 아티팩트에 쓸 일이 거의 없는 공통 props — 참조를 짧게(필수면 그래도 싣는다). */
const NOISE = /^(xstyle|className|style|ref|id|testID|htmlName|as|role|aria[A-Z-].*|data-.*|accessibilityLevel|hasCapsize|wordBreak|textWrap|maxLines|hasTruncateTooltip|labelTooltip|disabledMessage|statusVariant|presentation|placement|isDefaultOpen|changeAction|pressedChangeAction|indicatorPosition|emptySearchText|searchPlaceholder|virtualization|plugins|rowIndexStart|rowCount|height|maxWidth|minHeight|elevation|name|form|interactiveRef|animatedLayout|reorderable|edge|edgeCompensation|panelId|selectedIcon|labelID|descriptionID|isGroupLabel|fallbackSrc|padding(Inline|Block).*|on(Focus|Blur|KeyDown|KeyUp|MouseEnter|MouseLeave|PointerDown))$/;
/** 간격 척도 — 여러 props 가 같은 합집합을 쓴다. 참조에서는 이름 하나로 줄이고 머리에 한 번 적는다. */
export const SPACE_UNION = '0 | 0.5 | 1 | 1.5 | 2 | 3 | 4 | 5 | 6 | 8 | 10';
/** 컴포넌트마다 싣는 선택 props 수 — 문서의 순서(중요한 것이 먼저)대로. */
const MAX_OPTIONAL = 7;
const MAX_TYPE = 72;

/** CLI 실행 파일 — 패키지의 "." 내보내기가 곧 bin(clients/cli/bin/astryx.mjs)이다. */
const cliBin = () => require.resolve('@astryxdesign/cli');

function componentDoc(name) {
  const out = execFileSync(process.execPath, [cliBin(), '--json', 'component', name], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const doc = JSON.parse(out);
  if (!doc.data || !Array.isArray(doc.data.props)) throw new Error(`${name}: 컴포넌트 문서에 props 가 없습니다`);
  return doc.data;
}

const oneLine = (s) => String(s).replace(/\s+/g, ' ').trim();
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** props 한 개 → `name*: type = default` (형식이 길면 줄인다). */
function propText(p) {
  const type = clip(oneLine(p.type || 'unknown').split(SPACE_UNION).join('Space'), MAX_TYPE);
  const def = p.default !== undefined && p.default !== '' && !/theme's|with no theme/.test(String(p.default)) ? ` = ${clip(oneLine(p.default), 24)}` : '';
  return `${p.name}${p.required ? '*' : ''}: ${type}${def}`;
}

/** 선택 props 가운데 상한과 무관하게 먼저 싣는 것 — 동작·데이터를 잇는 props(Button 의 onClick 이 상한 밖으로 밀렸다). */
const FIRST = ['onClick', 'onChange', 'onOpenChange', 'data', 'columns', 'idKey', 'value'];

export function referenceLine(doc) {
  const required = doc.props.filter((p) => p.required);
  const rest = doc.props.filter((p) => !p.required && !NOISE.test(p.name));
  const first = rest.filter((p) => FIRST.includes(p.name));
  const optional = [...first, ...rest.filter((p) => !FIRST.includes(p.name)).slice(0, Math.max(0, MAX_OPTIONAL - first.length))];
  const props = [...required, ...optional].map(propText).join(' · ');
  return `- ${doc.name}(${props})`;
}

function coreVersion() {
  for (const dir of require.resolve.paths('@astryxdesign/core') || []) {
    try { return JSON.parse(readFileSync(join(dir, '@astryxdesign/core', 'package.json'), 'utf8')).version; } catch { /* 다음 */ }
  }
  throw new Error('@astryxdesign/core 가 설치돼 있지 않습니다 (npm ci)');
}

export async function generateReference() {
  const core = await import('@astryxdesign/core');
  const missing = COMPONENTS.filter((n) => !(n in core));
  if (missing.length) throw new Error(`@astryxdesign/core 가 내보내지 않는 이름: ${missing.join(', ')}`);
  const lines = COMPONENTS.map((n) => referenceLine(componentDoc(n)));
  const version = coreVersion();
  return `// @generated by infra/artifact-runtime/gen-reference.mjs — @astryxdesign/core ${version} 의 컴포넌트 문서에서 뽑았다. 고치지 말 것.
// 디자인 시스템 판을 올리면 \`node infra/artifact-runtime/gen-reference.mjs\` 로 다시 만든다.

/** 이 참조를 뽑은 @astryxdesign/core 판 — apps/web 의 판과 같아야 한다(design-system-guide.test.ts). */
export const ASTRYX_REFERENCE_VERSION = '${version}';

/** 간격 척도 — 참조의 \`Space\`. */
export const ASTRYX_SPACE_SCALE = '${SPACE_UNION}';

/** 컴포넌트별 props — \`이름*\` 은 필수, 동작·데이터 props 를 먼저, 그 밖의 선택 props 는 문서 순서로 모두 합쳐 ${MAX_OPTIONAL}개까지. */
export const ASTRYX_COMPONENT_REFERENCE = ${JSON.stringify(lines.join('\n'))};
`;
}

if (isEntrypoint(import.meta.url)) {
  const check = process.argv.includes('--check');
  generateReference().then((text) => {
    if (check) {
      const now = readFileSync(OUTPUT, 'utf8');
      if (now !== text) {
        console.error(`✗ ${OUTPUT} 이 설치된 디자인 시스템 판의 결과와 다릅니다 — node infra/artifact-runtime/gen-reference.mjs 로 다시 만드세요`);
        process.exit(1);
      }
      console.log('✓ 디자인 시스템 참조가 설치된 판과 같습니다');
      return;
    }
    const tmp = `${OUTPUT}.tmp-${process.pid}`;
    writeFileSync(tmp, text);
    renameSync(tmp, OUTPUT);
    console.log(`디자인 시스템 참조 → ${OUTPUT} (${text.length}자)`);
  }, (e) => { console.error(`디자인 시스템 참조를 만들지 못했습니다: ${e && e.message ? e.message : e}`); process.exit(1); });
}
