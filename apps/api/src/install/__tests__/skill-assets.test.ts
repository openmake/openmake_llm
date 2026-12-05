/**
 * 스킬에 딸린 파일 고르기 — 무엇을 어떤 순서로 담고, 담지 않은 것을 어떻게 알리는지.
 */
import { SKILL_ASSET_LIMITS as L, SKILL_ASSET_RULES } from '../../config/skill-compat';
import { assetContentType, assetFiles, assetIndexBlock, assetWarnings, isTextContent, selectAssets, type SkillSource } from '../skill-assets';

type Tree = Record<string, number | 'symlink'>;

const KB = 1024;
const tree = (files: Tree) => assetFiles(Object.entries(files).map(([path, v]) => (v === 'symlink' ? { path, size: 10, symlink: true } : { path, size: v })));
const same = (paths: string[], size = 10): Tree => Object.fromEntries(paths.map((p) => [p, size]));
const PATH = 'skills/design/SKILL.md';

/** 담긴 파일(상대 경로)과 담지 않은 파일(`CODE 상대 경로`) */
function select(files: Tree, body = '', over: Partial<SkillSource> & { root?: string; budget?: number; left?: number } = {}) {
    const { root = '', budget = Number.MAX_SAFE_INTEGER, left = Number.MAX_SAFE_INTEGER, path = PATH, fromCommand = false } = over;
    const { picks, skipped } = selectAssets(tree({ [path]: 100, ...files }), root, { path, fromCommand, body }, { bytes: budget, files: left });
    return { picks: picks.map((p) => p.relPath), skipped: skipped.map((s) => `${s.code} ${s.relPath}`) };
}

describe('담는 순서와 범위', () => {
    it('본문이 가리키는 파일 → scripts → references → assets → 스킬 폴더의 나머지. 폴더 안은 얕은 것부터', () => {
        const files = same([
            'assets/a.svg', 'references/deep/a.md', 'references/b.md', 'references/n.md', 'references/m.md', 'scripts/z.py', 'themes/dark.css', 'notes.md', 'other.md',
        ].map((p) => `skills/design/${p}`));
        expect(select(files, '먼저 `references/b.md` 와 notes.md 를 읽고 themes/ 에서 고른다.').picks).toEqual([
            'references/b.md', 'notes.md', 'scripts/z.py', 'references/m.md', 'references/n.md', 'references/deep/a.md', 'assets/a.svg', 'other.md', 'themes/dark.css',
        ]);
    });

    it('스킬 폴더 밖은 본문이 가리키는 파일만, 안에 있는 다른 스킬은 따로 설치된다', () => {
        const files = same(['skills/design/a.md', 'skills/design/web/SKILL.md', 'skills/design/web/b.md', 'skills/design/references/old/SKILL.md', 'skills/other/SKILL.md', 'shared/c.md']);
        expect(select(files, '../../shared/ 를 본다').picks).toEqual(['references/old/SKILL.md', 'a.md']);
        expect(select(files, 'web/SKILL.md 와 ../../shared/c.md 를 본다').picks).toEqual(['web/SKILL.md', '../../shared/c.md', 'references/old/SKILL.md', 'a.md']);
    });

    it('본문이 가리키는 스크립트 옆의 파일도 담는다 — 스크립트는 옆의 파일을 불러온다', () => {
        const files = same(['plug/bin/run.py', 'plug/bin/lib.py', 'plug/bin/data/x.json', 'plug/docs/a.md', 'plug/docs/b.md', 'plug/top.sh', 'plug/README.md', 'plug/commands/b.md', 'plug/commands/c.sh']);
        const at = { path: 'plug/skills/design/SKILL.md', root: 'plug/' };
        expect(select(files, 'python "${CLAUDE_PLUGIN_ROOT}/bin/run.py" 을 실행하고 ../../docs/a.md 를 읽는다.', at).picks).toEqual(['../../bin/run.py', '../../docs/a.md', '../../bin/lib.py']);
        // 스킬을 담은 폴더는 다른 것과 함께 쓴다
        expect(select(files, 'bash ../../top.sh', at).picks).toEqual(['../../top.sh']);
        expect(select(files, '../bin/run.py 와 c.sh 를 실행한다.', { path: 'plug/commands/a.md', root: 'plug/', fromCommand: true }).picks).toEqual(['../bin/run.py', 'c.sh', '../bin/lib.py']);
    });

    it('확장자 없는 스크립트 옆의 파일도 담는다 — 스크립트 폴더에 있을 때만', () => {
        const files = same(['skills/other/SKILL.md', 'skills/other/scripts/sdd-workspace', 'skills/other/scripts/sdd-repo', 'skills/other/scripts/task-brief', 'docs/LICENSE', 'docs/a.md']);
        expect(select(files, '`../other/scripts/sdd-workspace` 를 실행하고 ../../docs/LICENSE 를 따른다.').picks)
            .toEqual(['../other/scripts/sdd-workspace', '../../docs/LICENSE', '../other/scripts/sdd-repo', '../other/scripts/task-brief']);
    });

    it('저장소 루트의 스킬은 폴더를 저장소와 함께 쓴다 — 본문이 말하는 것만', () => {
        const files = same(['SKILL.md', 'scripts/release.sh', 'references/a.md', 'assets/b.md', 'src/c.ts']);
        const root = { path: 'SKILL.md' };
        expect(select(files, 'references 를 읽는다.', root).picks).toEqual([]);
        expect(select(files, 'references/a.md 를 읽는다.', root).picks).toEqual(['references/a.md']);
        expect(select(files, 'references/ 와 src/ 를 읽는다.', root).picks).toEqual(['references/a.md']);
        expect(select({ ...files, 'scripts/lib.sh': 10 }, 'bash scripts/release.sh', root).picks).toEqual(['scripts/release.sh', 'scripts/lib.sh']);
    });

    it('commands 변환분은 본문이 가리키는 파일만 — 폴더는 여러 명령이 함께 쓴다', () => {
        const files = same(['commands/review.md', 'commands/scripts/a.sh', 'commands/references/b.md', 'shared/style.md']);
        const command = { path: 'commands/review.md', fromCommand: true };
        expect(select(files, '../shared/style.md 를 따르고 references/ 를 본다.', command).picks).toEqual(['../shared/style.md']);
    });

    it('상한은 담을 수 있는 파일만 센다 — 담지 못할 파일이 자리를 차지하지 않는다', () => {
        const n = L.maxAssetsPerSkill;
        const images = Array.from({ length: 30 }, (_, i) => `skills/design/scripts/a${i}.png`);
        const code = Array.from({ length: n + 3 }, (_, i) => `skills/design/scripts/z${String(i).padStart(4, '0')}.py`);
        const r = select(same([...images, ...code, 'skills/design/references/rules.md']), 'references/rules.md 를 먼저 읽는다.');
        expect(r.picks).toHaveLength(n);
        expect(r.picks[0]).toBe('references/rules.md');
        expect(r.skipped.filter((s) => s.startsWith('ASSET_BINARY_SKIPPED'))).toHaveLength(30);
        expect(r.skipped.filter((s) => s.startsWith('ASSETS_TRUNCATED'))).toEqual([n - 1, n, n + 1, n + 2].map((i) => `ASSETS_TRUNCATED scripts/z${String(i).padStart(4, '0')}.py`));
    });

    it('계획에 남은 파일 수를 넘지 않는다', () => {
        const files = same(['a', 'b', 'c'].map((n) => `skills/design/scripts/${n}.py`));
        expect(select(files, '', { left: 2 })).toEqual({ picks: ['scripts/a.py', 'scripts/b.py'], skipped: ['ASSETS_TRUNCATED scripts/c.py'] });
        expect(select(files, '', { left: 0 }).picks).toEqual([]);
    });

    it('아는 바이너리 확장자만 빼고, 확장자가 없거나 낯선 글은 담는다', () => {
        const r = select(same(['scripts/run', 'scripts/office/schema.xsd', 'scripts/flow.dot', 'assets/logo.PNG', 'assets/font.woff2', 'assets/manual.pdf'].map((p) => `skills/design/${p}`)));
        expect(r.picks).toEqual(['scripts/flow.dot', 'scripts/run', 'scripts/office/schema.xsd']);
        expect(r.skipped).toEqual(['assets/font.woff2', 'assets/logo.PNG', 'assets/manual.pdf'].map((p) => `ASSET_BINARY_SKIPPED ${p}`));
    });

    it('사람이 쓰지 않은 파일은 알리지 않고, 심링크는 파일로 보지 않는다', () => {
        expect(select({
            ...same(['scripts/.DS_Store', 'scripts/__pycache__/a.cpython-313.pyc', 'scripts/node_modules/x/index.js', 'scripts/.gitignore'].map((p) => `skills/design/${p}`)),
            'skills/design/scripts/link.py': 'symlink', 'skills/design/references/link.md': 'symlink',
        }, 'references/link.md 와 scripts/.gitignore 를 본다.')).toEqual({ picks: [], skipped: [] });
    });

    it('크기 상한 — 한 파일·스킬 합계·계획에 남은 크기. 넘는 파일만 빼고 나머지는 이어서 담는다', () => {
        const one = L.maxAssetBytes;
        const fill = Math.floor(L.maxAssetTotalBytes / one);
        const files: Tree = {
            'skills/design/scripts/a-huge.py': one + 1,
            ...same(Array.from({ length: fill + 1 }, (_, i) => `skills/design/scripts/b${i}.py`), one),
            'skills/design/scripts/z-small.py': 0,
        };
        expect(select(files)).toEqual({
            picks: [...Array.from({ length: fill }, (_, i) => `scripts/b${i}.py`), 'scripts/z-small.py'],
            skipped: ['ASSET_TOO_LARGE scripts/a-huge.py', `ASSETS_BUDGET_EXCEEDED scripts/b${fill}.py`],
        });
        expect(select({ 'skills/design/scripts/a.py': 3 * KB, 'skills/design/scripts/b.py': 2 * KB, 'skills/design/scripts/c.py': KB }, '', { budget: 4 * KB })).toEqual({
            picks: ['scripts/a.py', 'scripts/c.py'], skipped: ['ASSETS_BUDGET_EXCEEDED scripts/b.py'],
        });
    });
});

describe('본문이 가리키는 파일', () => {
    const ROOT = 'plug/';
    const FILES = same([
        'plug/CONNECTORS.md', 'plug/shared/style.md', 'plug/shared/plant setup.md', 'plug/hooks/run.sh', 'plug/README.md', 'plug/package.json',
        'plug/skills/design/guide.md', 'plug/skills/design/run', 'plug/skills/design/tools/make.py', 'plug/skills/other/SKILL.md',
        'secret.env', 'other/README.md', 'etc/passwd',
    ]);
    // 명령은 본문이 가리키는 것만 담는다 — 가리키는 방식만 본다
    const at = { path: 'plug/skills/design/SKILL.md', root: ROOT, fromCommand: true };
    const picked = (body: string) => select(FILES, body, at).picks;

    it.each([
        ['마크다운 링크', '[연결](../../CONNECTORS.md#setup) 을 본다', ['../../CONNECTORS.md']],
        ['코드 표기·문장 끝 마침표', '`./guide.md` 다음 tools/make.py.', ['guide.md', 'tools/make.py']],
        ['확장자 없는 파일', './run 을 실행한다', ['run']],
        ['줄 번호', 'guide.md:12 를 고친다', ['guide.md']],
        ['퍼센트 표기', '[설정](../../shared/plant%20setup.md)', ['../../shared/plant setup.md']],
        ['번들 루트 자리', 'bash "${CLAUDE_PLUGIN_ROOT}"/hooks/run.sh', ['../../hooks/run.sh']],
        ['번들 루트 자리(중괄호 없음)', 'bash $CLAUDE_PLUGIN_ROOT/hooks/run.sh --x', ['../../hooks/run.sh']],
        ['스킬 폴더 자리', "python3 <this skill's folder>/../../shared/style.md", ['../../shared/style.md']],
        ['스킬 폴더 자리(중괄호)', 'python3 {baseDir}/tools/make.py', ['tools/make.py']],
        ['다른 스킬', '../other/SKILL.md 의 절차를 따른다', ['../other/SKILL.md']],
        ['나온 순서, 한 번씩', 'tools/make.py, guide.md, ./tools/make.py', ['tools/make.py', 'guide.md']],
    ])('%s', (_name, body, expected) => {
        expect(picked(body)).toEqual(expected);
    });

    it.each([
        ['번들 루트 밖', '[x](../../../secret.env) ../../../other/README.md ..%2F..%2F..%2Fsecret.env'],
        ['자리 뒤에서 번들 밖으로', '${CLAUDE_PLUGIN_ROOT}/../secret.env'],
        ['주소·절대 경로', 'https://example.com/guide.md [u](https://example.com/guide.md) [v](/guide.md) [w](/etc/passwd) /guide.md ~/guide.md'],
        ['번들 루트의 같은 이름', 'README.md 와 package.json 을 고치고 shared/style.md 를 쓴다'],
        ['자기 자신', 'SKILL.md 와 ./SKILL.md'],
        ['흔한 낱말·없는 파일', 'run 하고 guide 를 본 뒤 nope.md 와 tools/nope.py 를 찾는다'],
    ])('%s 은(는) 담지 않는다', (_name, body) => {
        expect(picked(body)).toEqual([]);
    });

    it('아주 긴 본문도 금방 읽는다', () => {
        const body = ['a', 'a/', '../', '<', '${', '$a', ']('].map((s) => s.repeat(300_000)).join('\n');
        const started = Date.now();
        expect(picked(body)).toEqual([]);
        expect(Date.now() - started).toBeLessThan(2000);
    });
});

describe('알림', () => {
    it('이유마다 한 줄 — 개수와 앞의 몇 개', () => {
        const names = ['a.png', 'b.png', 'c.png', 'd.png', 'e.png'];
        const shown = names.slice(0, SKILL_ASSET_RULES.noticeNames).join(', ');
        expect(assetWarnings('design', [
            ...names.map((relPath) => ({ code: 'ASSET_BINARY_SKIPPED' as const, relPath })),
            { code: 'ASSETS_TRUNCATED', relPath: 'z.md' },
        ])).toEqual([
            `ASSET_BINARY_SKIPPED: design — 텍스트가 아닌 파일 5개는 담지 않습니다 (${shown} 외 ${5 - SKILL_ASSET_RULES.noticeNames}개)`,
            'ASSETS_TRUNCATED: design — 딸린 파일이 많아 1개를 뺐습니다 (z.md)',
        ]);
        expect(assetWarnings('design', [])).toEqual([]);
    });
});

describe('본문 앞의 안내', () => {
    it('앞의 것만 이름을 적고 나머지는 개수로', () => {
        const n = SKILL_ASSET_RULES.indexNames;
        const names = Array.from({ length: n + 2 }, (_, i) => `scripts/f${i}.py`);
        const lines = (list: string[]) => assetIndexBlock(list).split('\n').slice(1, -2);
        expect(lines(names.slice(0, n))).toEqual(names.slice(0, n).map((p) => `> - \`${p}\``));
        expect(lines(names)).toEqual([...names.slice(0, n).map((p) => `> - \`${p}\``), '> - 그 밖에 2개 — 본문에 적힌 경로로 여세요.']);
    });
});

describe('내용', () => {
    it('깨진 글자나 NUL 이 있으면 글이 아니다', () => {
        expect(['', '#!/bin/sh\necho 안녕\t✓\r\n'].map(isTextContent)).toEqual([true, true]);
        expect(['\u0000ELF', 'PNG\uFFFD'].map(isTextContent)).toEqual([false, false]);
    });

    it('저장 메타의 종류 — 모르는 확장자는 text/plain', () => {
        expect(['references/a.MD', 'scripts/a.sh', 'data/a.json', 'notes/a.rst', 'scripts/run', '.hidden'].map(assetContentType))
            .toEqual(['text/markdown', 'text/x-shellscript', 'application/json', 'text/plain', 'text/plain', 'text/plain']);
    });
});
