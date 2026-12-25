/**
 * 글자색은 놓이는 바탕에서 4.5 이상으로 읽힌다(두 테마).
 * - 토큰: 본문·보조 글은 모든 바탕, 상태색은 카드·배경·옅은 회색과 제 옅은 바탕, `faint` 는 배경·카드에서.
 * - `faint` 는 아이콘에만 쓴다(3 이상이면 된다). 글자는 `muted` 다 — 옅은 바탕에 놓여도 읽히고, 어느 바탕에 놓이는지 따질 일이 없다.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import ts from 'typescript';

const WEB = join(process.cwd(), 'apps/web');
const css = readFileSync(join(WEB, 'app/globals.css'), 'utf8');

/** 색 토큰 — 뒤에 나온 선언이 앞을 덮는다. 다크는 라이트 위에 덮는다 */
function tokens(selector: RegExp): Map<string, string> {
  const found = new Map<string, string>();
  for (const [, body] of css.matchAll(selector)) for (const [, name, value] of body!.matchAll(/^\s*--([\w-]+):\s*(#[0-9a-f]{6}|rgba\([^)]*\)|var\(--[\w-]+\));/gim)) found.set(name!, value!);
  return found;
}
const light = tokens(/^:root\s*\{([\s\S]*?)^\}/gm);
const dark = new Map([...light, ...tokens(/^\[data-theme="dark"\]\s*\{([\s\S]*?)^\}/gm)]);

type Rgb = [number, number, number];
const WHITE: Rgb = [255, 255, 255];
function color(theme: Map<string, string>, name: string, under: Rgb = WHITE): Rgb {
  const value = theme.get(name);
  assert.ok(value, `--${name} 없음`);
  const alias = value.match(/^var\(--([\w-]+)\)$/);
  if (alias) return color(theme, alias[1]!, under);
  if (value.startsWith('#')) return [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16)) as Rgb;
  const [r, g, b, a] = value.match(/[\d.]+/g)!.map(Number) as [number, number, number, number];
  return [r, g, b].map((v, i) => v * a + under[i]! * (1 - a)) as Rgb;
}
function contrast(a: Rgb, b: Rgb): number {
  const luminance = (rgb: Rgb) => {
    const [r, g, bl] = rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as Rgb;
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const PAGE = ['bg', 'canvas', 'surface'], ALL = [...PAGE, 'surface-2', 'surface-3', 'accent-soft'];
const GROUNDS: Record<string, string[]> = {
  fg: ALL, 'fg-2': ALL, muted: ALL, accent: ALL, faint: PAGE,
  ...Object.fromEntries(['success', 'warn', 'danger'].map((tone) => [tone, [...PAGE, 'surface-2', `${tone}-soft`]])),
};

test('글자로 쓰는 토큰은 놓이는 바탕에서 두 테마 모두 4.5 이상이다', () => {
  for (const [name, theme] of [['밝음', light], ['어둠', dark]] as const) {
    for (const [ink, grounds] of Object.entries(GROUNDS)) for (const ground of grounds) {
      // 반투명한 옅은 바탕은 그 밑에 무엇이 있느냐에 따라 달라진다
      for (const under of ground.endsWith('-soft') ? [...PAGE, 'surface-2'] : ['surface']) {
        const seen = contrast(color(theme, ink), color(theme, ground, color(theme, under)));
        assert.ok(seen >= 4.5, `${name} ${ink} — ${ground}(${under}) ${seen.toFixed(2)}`);
      }
    }
    for (const fill of ['accent', 'danger']) assert.ok(contrast(color(theme, `${fill}-fg`), color(theme, fill)) >= 4.5, `${name} ${fill} 단추`);
  }
});

/** `text-faint` 를 뜻해서 남긴 아이콘 — 파일마다 요소 이름. 글자면 `text-muted` 로 쓰고, 아이콘이면 여기에 더한다 */
const FAINT_ICONS: Record<string, string> = {
  'addons/deep-research/pages/research-page.tsx': 'FileText ChevronDown Link',
  'addons/knowledge/components/bind-picker.tsx': 'Link2',
  'addons/knowledge/pages/space-list.tsx': 'Search AlertTriangle Library',
  'addons/mcp-runtime/components/connectors-section.tsx': 'Server',
  'addons/mcp-runtime/components/mcp-oauth-client-modal.tsx': 'Loader2',
  'addons/mcp-runtime/pages/admin-mcp-catalog-page.tsx': 'Boxes',
  'addons/skill-runtime/components/skill-drafts.tsx': 'Loader2 Library',
  'addons/skill-runtime/pages/skill-library-page.tsx': 'Library Library',
  'app/(workspace)/admin/conversations/page.tsx': 'Search',
  'app/(workspace)/admin/users/page.tsx': 'Search',
  'app/(workspace)/artifacts/page.tsx': 'Boxes Boxes',
  'app/(workspace)/custom-agents/page.tsx': 'Bot Bot',
  'app/shared/conversation/[shareId]/viewer.tsx': 'Lock',
  'app/shared/task/[shareId]/viewer.tsx': 'Lock',
  'components/admin-guard.tsx': 'Hourglass ShieldOff',
  'components/admin/debug-queue-panel.tsx': 'Loader2',
  'components/agent-tasks/subagent-panel.tsx': 'ChevronRight',
  'components/approvals/custom-agent-drafts.tsx': 'Bot',
  'components/chat/artifact-detail-modal.tsx': 'Loader2',
  'components/chat/diff-view.tsx': 'Chevron',
  'components/chat/message-list.tsx': 'Circle',
  'components/chat/tool-call-cards.tsx': 'ChevronRight',
  'components/settings/provider-keys-section.tsx': 'KeyRound',
};

/** `text-faint` 를 쓴 곳 — 스스로 닫는 요소(아이콘)의 이름과, 그 밖(글자·이름 붙인 클래스·입력칸)의 줄 번호 */
function faintUses(name: string, text: string): { icons: string[]; words: number[] } {
  const sf = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const icons: string[] = [], words: number[] = [];
  const visit = (n: ts.Node) => {
    if ((ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddleOrTemplateTail(n)) && /text-faint|--(?:color-)?faint/.test(n.text)) {
      let el: ts.Node | undefined = n;
      while (el && !ts.isJsxOpeningElement(el) && !ts.isJsxSelfClosingElement(el)) el = el.parent;
      const tag = el && ts.isJsxSelfClosingElement(el) ? el.tagName.getText(sf) : '';
      if (tag && !/^(?:input|textarea|select)$/i.test(tag)) icons.push(tag);
      else words.push(sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { icons, words };
}

test('찾는 법 — 글자·입력칸·이름 붙인 클래스는 줄로, 스스로 닫는 요소는 이름으로 낸다', () => {
  const at = (code: string) => faintUses('x.tsx', code);
  assert.deepEqual(at('const X = () => <p className="text-xs text-faint">글</p>;'), { icons: [], words: [1] });
  assert.deepEqual(at('const X = () => <p className={cn("p-1", off && "hover:text-faint")}>{n}</p>;'), { icons: [], words: [1] });
  assert.deepEqual(at('const X = () => <input className="placeholder:text-faint" />;'), { icons: [], words: [1] });
  assert.deepEqual(at('const C = { queued: "text-faint" };\nconst X = () => <b className="text-[var(--faint)]">글</b>;'), { icons: [], words: [1, 2] });
  assert.deepEqual(at('const X = () => <p className="text-muted"><Search className={`h-4 ${on} text-faint`} />글</p>;'), { icons: ['Search'], words: [] });
});

test('글자에는 text-faint 를 쓰지 않고, 남긴 아이콘은 목록과 같다', () => {
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
  const uses = ['app', 'components', 'addons', 'lib'].flatMap((d) => files(join(WEB, d))).map((f) => ({ file: relative(WEB, f), ...faintUses(f, readFileSync(f, 'utf8')) }));
  assert.ok(uses.length > 300, '파일을 찾았다');
  assert.deepEqual(uses.flatMap((u) => u.words.map((line) => `${u.file}:${line}`)), []);
  assert.deepEqual(Object.fromEntries(uses.filter((u) => u.icons.length).map((u) => [u.file, u.icons.join(' ')])), FAINT_ICONS);
});
