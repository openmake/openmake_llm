/**
 * 플러그인 경로 변수 — 동봉 스크립트 판정·경로 탈출 거절·치환, 동봉 묶음 경로·지문 (순수 함수).
 */
import { bundleDigest, isSafeBundlePath, readBundleMeta, sha256Hex } from '../mcp-bundle';
import {
    bundledScriptOf, expandPluginRootVar, isExpandablePluginVar, unsupportedPluginVars, usesExpandablePluginVar, usesPluginRootVar,
} from '../plugin-path-vars';

const ROOT = '${CLAUDE_PLUGIN_ROOT}';

describe('bundledScriptOf — 이미지의 인터프리터로 플러그인 폴더의 스크립트를 실행하는 서버만', () => {
    it.each<[string, string, string[], { script: string } | { escapes: string } | null]>([
        ['node + 루트 아래 스크립트', 'node', [`${ROOT}/server.mjs`, '--agent', 'x'], { script: 'server.mjs' }],
        ['python3 + 하위 폴더', 'python3', [`${ROOT}/src/main.py`], { script: 'src/main.py' }],
        ['정규화 — ./ 와 중복 슬래시', 'node', [`${ROOT}/./dist//index.js`], { script: 'dist/index.js' }],
        ['.. 로 폴더 밖', 'node', [`${ROOT}/../other/x.js`], { escapes: '../other/x.js' }],
        ['안에서 밖으로 나가는 ..', 'node', [`${ROOT}/a/../../x.js`], { escapes: 'a/../../x.js' }],
        ['루트 자체', 'node', [`${ROOT}/`], { escapes: '' }],
        ['역슬래시', 'node', [`${ROOT}/a\\..\\x.js`], { escapes: 'a\\..\\x.js' }],
        ['변수를 두 번', 'node', [`${ROOT}/${ROOT}/x.js`], { escapes: `${ROOT}/x.js` }],
        ['다른 실행기', 'bash', [`${ROOT}/run.sh`], null],
        ['첫 인자가 아니다', 'node', ['--inspect', `${ROOT}/server.mjs`], null],
        ['변수가 없다', 'node', ['server.mjs'], null],
        ['슬래시 없이 붙었다', 'node', [`${ROOT}server.mjs`], null],
    ])('%s', (_t, command, args, expected) => {
        expect(bundledScriptOf(command, args)).toEqual(expected);
    });
});

describe('unsupportedPluginVars', () => {
    it('기본 — 데이터 폴더만 준다. 플러그인 폴더·프로젝트 폴더는 거절', () => {
        expect(unsupportedPluginVars([`${ROOT}/x`, '${CLAUDE_PLUGIN_DATA}/y'])).toEqual([ROOT]);
        expect(unsupportedPluginVars(['${CLAUDE_PROJECT_DIR}'])).toEqual(['${CLAUDE_PROJECT_DIR}']);
    });
    it('동봉 파일이 있으면 플러그인 폴더도 준다 — 프로젝트 폴더는 여전히 거절', () => {
        expect(unsupportedPluginVars([`${ROOT}/x`], { root: true })).toEqual([]);
        expect(unsupportedPluginVars([`${ROOT}/x`, '${CLAUDE_PROJECT_DIR}/p'], { root: true })).toEqual(['${CLAUDE_PROJECT_DIR}']);
    });
    it('격리하지 않으면 데이터 폴더도 거절', () => {
        expect(unsupportedPluginVars(['${CLAUDE_PLUGIN_DATA}'], { data: false })).toEqual(['${CLAUDE_PLUGIN_DATA}']);
    });
});

describe('치환·판정', () => {
    it('플러그인 폴더 변수를 모든 자리에서 바꾼다', () => {
        expect(expandPluginRootVar(`${ROOT}/a:${ROOT}/b`, '/plugin')).toBe('/plugin/a:/plugin/b');
        expect(usesPluginRootVar(['x', `--cfg=${ROOT}/c.json`])).toBe(true);
        expect(usesExpandablePluginVar([`${ROOT}`])).toBe(true);
        expect(isExpandablePluginVar(ROOT)).toBe(true);
        expect(isExpandablePluginVar(`${ROOT}/x`)).toBe(false);
    });
});

describe('동봉 묶음', () => {
    it.each(['server.mjs', 'a/b/c.js', '.claude-plugin/plugin.json'])('담을 수 있는 경로 %s', (p) => expect(isSafeBundlePath(p)).toBe(true));
    it.each(['', '/abs', '../x', 'a/../x', 'a//b', './a', 'a/.', 'a\\b', 'a\u0000b'])('담을 수 없는 경로 %j', (p) => expect(isSafeBundlePath(p)).toBe(false));
    it('지문은 순서와 무관하고 내용·경로가 바뀌면 바뀐다', () => {
        const a = { path: 'a.js', sha256: sha256Hex(Buffer.from('a')), size: 1 };
        const b = { path: 'b.js', sha256: sha256Hex(Buffer.from('b')), size: 1 };
        expect(bundleDigest([a, b])).toBe(bundleDigest([b, a]));
        expect(bundleDigest([a, b])).not.toBe(bundleDigest([a, { ...b, sha256: sha256Hex(Buffer.from('c')) }]));
        expect(bundleDigest([a, b])).not.toBe(bundleDigest([a, { ...b, path: 'c.js' }]));
    });
    it('manifest_meta 의 요약 — 모양이 틀리면 null', () => {
        const digest = 'f'.repeat(64);
        expect(readBundleMeta({ bundle: { digest, script: 'server.mjs', fileCount: 2, totalBytes: 10 } })).toEqual({ digest, script: 'server.mjs', fileCount: 2, totalBytes: 10 });
        expect(readBundleMeta({ bundle: { digest: 'x', script: 'server.mjs' } })).toBeNull();
        expect(readBundleMeta({ bundle: { digest, script: '../x.js' } })).toBeNull();
        expect(readBundleMeta({})).toBeNull();
    });
});
