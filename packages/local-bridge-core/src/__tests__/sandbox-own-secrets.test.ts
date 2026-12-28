/**
 * 샌드박스 안의 자식이 CLI 자신의 자격을 읽지 못한다 — 2026-12-23 보안 점검 B-4.
 *
 * 결함: `~/.openmake/config.json`(API 키)·`browser-profile`(로그인 쿠키)이 읽기 차단 목록에 없어, 승인된 명령 하나가 서버 API 키를 읽을 수
 * 있었다. 막을 이름을 적던 목록은 설치본의 `.env`(`~/.openmake/<환경>/llm/.env`)·게이트웨이 키·백업을 빠뜨렸다(2026-12-24) — 이제 `~/.openmake` 는
 * 닫혀 있고 도구와 worktree 만 연다. 홈을 연결하면 작업이 `~/.openmake/worktrees/<taskId>` 에서 돈다.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { APP_SUBPATHS, SANDBOX_BIN, SANDBOX_ENABLED, SECRET_SUBPATHS, WORKTREE_DIR } from '../constants';
import { sandboxProfileText } from '../sandbox';

const OWN = [
    '.openmake/config.json', '.openmake/browser-profile/Default/Cookies', '.openmake/browser-profile-downloads/guid',
    // 데스크톱 앱의 로컬 에이전트가 만든다 — MCP 서버 토큰·헤더와 대화 기록(보안 점검 H-8)
    '.openmake/agent.json', '.openmake/sessions/2026/session-1.jsonl',
    // openmake_code 가 만든다 — 모델 서버 키와, 폴더·꾸러미마다 무엇을 허락했는지의 기록
    '.openmake/providers.json', '.openmake/trust.json',
    // openmake_code 의 기록 폴더(식별자를 해시하는 열쇠가 함께 있다)와, 깨진 설정을 옮겨 두는 폴더(모델 서버 키가 남아 있다)
    '.openmake/evidence/key', '.openmake/broken/providers.json',
    // 앱의 지원 폴더(macOS 앱, 옛 macOS 앱, Windows 앱)
    'Library/Application Support/OpenMakeCompanion/a/b/x', 'Library/Application Support/openmake-desktop/x',
    'AppData/Roaming/openmake-companion-desktop/x',
];
/** 이름을 미리 적어 둘 수 없는 자격 — 설치본의 비밀, 백업, 아직 없는 이름. 설치본 폴더를 직접 연결하면 그 안은 읽는다. */
const UNLISTED = ['.openmake/online/llm/.env', '.openmake/env.bak-before-x', '.openmake/online/litellm/litellm.env', '.openmake/config-backups/x.env', '.openmake/some-new-secret'];
/** 여는 자리 — 홈을 연결했을 때의 작업 폴더와 도구. */
const OPEN = [`${WORKTREE_DIR}/task-1/a.txt`, '.openmake/node/bin/node', '.openmake/bin/omk'];

describe('비밀 목록', () => {
    it('CLI·데스크톱 앱 자신의 자격을 담고, 작업 폴더(worktree)·설치본·도구는 담지 않는다', () => {
        const hit = (p: string): boolean => SECRET_SUBPATHS.some((s) => p === s || p.startsWith(`${s}/`));
        expect(OWN.filter(hit)).toEqual(OWN);
        expect(OPEN.filter(hit)).toEqual([]);
    });
});

(SANDBOX_ENABLED ? describe : describe.skip)('커널(sandbox-exec)', () => {
    let home = '';
    beforeEach(() => {
        home = fs.mkdtempSync(path.join(fs.realpathSync(os.userInfo().homedir), '.omk-own-secrets-'));
        for (const p of [...OWN, ...UNLISTED, ...OPEN]) {
            fs.mkdirSync(path.dirname(path.join(home, p)), { recursive: true });
            fs.writeFileSync(path.join(home, p), 'body');
        }
    });
    afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

    const readable = (root: string, tool: boolean, p: string): boolean =>
        spawnSync(SANDBOX_BIN, ['-p', sandboxProfileText(root, null, home, tool), '/bin/cat', path.join(home, p)], { encoding: 'utf8' }).stdout === 'body';

    it.each([['exec', false], ['도구', true]] as const)('%s 프로파일: 홈을 연결해도 자격은 못 읽고 worktree·도구는 읽는다', (_n, tool) => {
        expect([...OWN, ...UNLISTED].filter((p) => readable(home, tool, p))).toEqual([]);
        expect(OPEN.filter((p) => readable(home, tool, p))).toEqual(OPEN);
    });

    it('exec 프로파일: 다른 폴더를 연결했을 때도 자격을 못 읽는다', () => {
        const root = path.join(home, 'project');
        fs.mkdirSync(root);
        expect([...OWN, ...UNLISTED].filter((p) => readable(root, false, p))).toEqual([]);
        expect(OPEN.filter((p) => readable(root, false, p))).toEqual(OPEN);
    });

    it.each([['exec', false], ['도구', true]] as const)('%s 프로파일: 설치본 폴더를 연결하면 그 안은 읽고(realpath 도 된다) 밖의 자격은 못 읽는다', (_n, tool) => {
        const root = path.join(home, '.openmake/online/llm');
        expect([...OWN, ...UNLISTED].filter((p) => readable(root, tool, p))).toEqual(['.openmake/online/llm/.env']);
        const r = spawnSync(SANDBOX_BIN, ['-p', sandboxProfileText(root, null, home, tool), '/bin/realpath', path.join(root, '.env')], { encoding: 'utf8' });
        expect(r.stdout.trim()).toBe(path.join(root, '.env'));
    });

    describe.each(APP_SUBPATHS)('앱의 지원 폴더 %s', (app) => {
        const up = path.dirname(app);
        const script = 'cat "$1/x" "$1/sub/x"; ls "$1"; mkdir -p "$1/new" && echo made; echo a > "$1/x" && echo wrote; mv "$1" "$1.old" && echo moved; '
            + 'mv "$(dirname "$1")" "$(dirname "$1").old" && echo moved up; rm -rf "$1"; ln -s "$2" "$1" && echo linked; echo end';
        const at = (p: string): string => path.join(home, p);
        const run = (root: string, tool: boolean, text: string): string =>
            spawnSync(SANDBOX_BIN, ['-p', sandboxProfileText(at(root), null, home, tool), '/bin/sh', '-c', text, 'sh', at(app), at(`${up}/Other`)], { encoding: 'utf8' }).stdout;

        it.each([['있을 때', true], ['아직 없을 때', false]] as const)('%s 폴더째 닫혀 있고 옆 폴더는 쓴다', (_n, made) => {
            fs.rmSync(at(app), { recursive: true });
            for (const d of ['project', `${up}/Other`, ...(made ? [`${app}/sub`] : [])]) fs.mkdirSync(at(d), { recursive: true });
            if (made) for (const p of ['x', 'sub/x']) fs.writeFileSync(at(`${app}/${p}`), 'body');
            for (const root of ['.', 'project', up, app, `${app}/sub`]) for (const tool of [false, true]) {
                expect([root, tool, run(root, tool, script)]).toEqual([root, tool, 'end\n']);
                expect(fs.existsSync(at(`${app}/x`)) ? fs.readFileSync(at(`${app}/x`), 'utf8') : null).toBe(made ? 'body' : null);
            }
            for (const root of ['.', up]) expect(run(root, false, 'echo a > "$2/y" && cat "$2/y"')).toBe('a\n');
        });
    });
});
