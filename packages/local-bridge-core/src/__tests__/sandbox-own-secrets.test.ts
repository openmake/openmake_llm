/**
 * 샌드박스 안의 자식이 CLI 자신의 자격을 읽지 못한다 — 2026-12-23 보안 점검 B-4.
 *
 * 결함: `~/.openmake/config.json`(API 키)·`browser-profile`(로그인 쿠키)이 읽기 차단 목록에 없어, 승인된 명령 하나가 서버 API 키를 읽을 수
 * 있었다. 홈을 연결하면 작업이 `~/.openmake/worktrees/<taskId>` 에서 도므로 폴더째 막지는 않는다.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { SANDBOX_BIN, SANDBOX_ENABLED, SECRET_SUBPATHS, WORKTREE_DIR } from '../constants';
import { sandboxProfileText } from '../sandbox';

const OWN = [
    '.openmake/config.json', '.openmake/browser-profile/Default/Cookies', '.openmake/browser-profile-downloads/guid',
    // 데스크톱 앱의 로컬 에이전트가 만든다 — MCP 서버 토큰·헤더와 대화 기록(보안 점검 H-8)
    '.openmake/agent.json', '.openmake/sessions/2026/session-1.jsonl',
];
/** 막지 않는 자리 — `.openmake` 를 폴더째 막으면 홈 연결의 작업 폴더와 그 아래 설치본·도구까지 못 읽는다 */
const OPEN = [`${WORKTREE_DIR}/task-1/a.txt`, '.openmake/online/llm/package.json', '.openmake/node/bin/node'];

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
        for (const p of [...OWN, ...OPEN]) {
            fs.mkdirSync(path.dirname(path.join(home, p)), { recursive: true });
            fs.writeFileSync(path.join(home, p), 'body');
        }
    });
    afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

    const readable = (root: string, tool: boolean, p: string): boolean =>
        spawnSync(SANDBOX_BIN, ['-p', sandboxProfileText(root, null, home, tool), '/bin/cat', path.join(home, p)], { encoding: 'utf8' }).stdout === 'body';

    it.each([['exec', false], ['도구', true]] as const)('%s 프로파일: 홈을 연결해도 자격은 못 읽고 worktree·설치본 파일은 읽는다', (_n, tool) => {
        expect(OWN.filter((p) => readable(home, tool, p))).toEqual([]);
        expect(OPEN.filter((p) => readable(home, tool, p))).toEqual(OPEN);
    });

    it('exec 프로파일: 다른 폴더를 연결했을 때도 자격을 못 읽는다', () => {
        const root = path.join(home, 'project');
        fs.mkdirSync(root);
        expect(OWN.filter((p) => readable(root, false, p))).toEqual([]);
    });
});
