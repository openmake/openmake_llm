import { mkdtemp, mkdir, writeFile, readFile, symlink, rm, chmod, stat } from 'fs/promises';
import { tmpdir } from 'os';
import { join, sep } from 'path';
import { buildRunArgs, buildBrowserRunArgs, buildWriteArgs, buildKillExecArgs, safeResolveWorkspacePath, safeRealWorkspacePath, sanitizeId, dirSizeBytes, listWorkspaceFilesAt, runProcess, TaskSandbox } from './sandbox';
import { getTaskSandboxConfig, resolveWriteViaContainer, browserDestGuardEnv } from '../../config/task-sandbox';
import { PIPE_STATUS_TAG_PREFIX } from './pipe-status';

describe('task-sandbox pure functions', () => {
    const cfg = getTaskSandboxConfig();

    describe('sanitizeId', () => {
        it('영숫자/._- 외 문자를 _ 로 치환', () => {
            expect(sanitizeId('task/../evil; rm -rf')).toBe('task_.._evil__rm_-rf');
        });
        it('빈 입력은 unknown', () => {
            expect(sanitizeId('!!!')).toBe('___'); // 비지 않으면 그대로 치환
            expect(sanitizeId('')).toBe('unknown');
        });
        it('64자 상한', () => {
            expect(sanitizeId('a'.repeat(100)).length).toBe(64);
        });
    });

    describe('safeResolveWorkspacePath', () => {
        const root = '/tmp/ws/task1';
        it('내부 경로 허용', () => {
            expect(safeResolveWorkspacePath(root, 'sub/file.txt')).toBe('/tmp/ws/task1/sub/file.txt');
            expect(safeResolveWorkspacePath(root, '.')).toBe('/tmp/ws/task1');
        });
        it('../ 탈출 차단', () => {
            expect(() => safeResolveWorkspacePath(root, '../etc/passwd')).toThrow('탈출 차단');
            expect(() => safeResolveWorkspacePath(root, '../../root/.ssh/id_rsa')).toThrow('탈출 차단');
        });
        it('절대경로 탈출 차단', () => {
            expect(() => safeResolveWorkspacePath(root, '/etc/passwd')).toThrow('탈출 차단');
        });
        it('prefix 유사 디렉토리 탈출 차단 (task1-evil)', () => {
            expect(() => safeResolveWorkspacePath(root, '../task1-evil/x')).toThrow('탈출 차단');
        });
        // 컨테이너 마운트 지점 표기 — 에이전트가 컨테이너 안에서 보는 실제 경로다(2026-08-03).
        // 종전에는 탈출로 차단돼 예약 리포트가 /workspace/data.json 쓰기에 반복 실패했다.
        it('컨테이너 절대경로(/workspace/...)는 같은 대상으로 해석', () => {
            expect(safeResolveWorkspacePath(root, '/workspace/data.json')).toBe('/tmp/ws/task1/data.json');
            expect(safeResolveWorkspacePath(root, '/workspace/sub/report.html')).toBe('/tmp/ws/task1/sub/report.html');
            expect(safeResolveWorkspacePath(root, '/workspace')).toBe('/tmp/ws/task1');
            expect(safeResolveWorkspacePath(root, '/workspace/')).toBe('/tmp/ws/task1');
        });
        it('정규화 후에도 탈출은 차단 — /workspace/../ 와 prefix 유사 경로', () => {
            expect(() => safeResolveWorkspacePath(root, '/workspace/../etc/passwd')).toThrow('탈출 차단');
            expect(() => safeResolveWorkspacePath(root, '/workspace-evil/x')).toThrow('탈출 차단');
        });
    });

    describe('safeRealWorkspacePath (심링크 탈출 차단 — 실제 FS)', () => {
        let base: string;   // 임시 루트
        let ws: string;     // workspace
        let outside: string; // workspace 밖 디렉토리 (탈출 대상)

        beforeAll(async () => {
            base = await mkdtemp(join(tmpdir(), 'omk-sbx-test-'));
            ws = join(base, 'ws');
            outside = join(base, 'outside');
            await mkdir(ws, { recursive: true });
            await mkdir(outside, { recursive: true });
            await writeFile(join(outside, 'secret.txt'), 'host-secret', 'utf8');
            await writeFile(join(ws, 'ok.txt'), 'inside', 'utf8');
            await mkdir(join(ws, 'inner'), { recursive: true });
            // 탈출 심링크: ws/leak → outside/secret.txt, ws/leakdir → outside
            await symlink(join(outside, 'secret.txt'), join(ws, 'leak'));
            await symlink(outside, join(ws, 'leakdir'));
            // 내부 심링크: ws/alias → ws/inner (workspace 안에서 안으로 — 허용)
            await symlink(join(ws, 'inner'), join(ws, 'alias'));
            // 대상이 없는(dangling) 심링크: realpath ENOENT 를 "미실존" 으로 넘기면 통과하던 갭
            await symlink(join(outside, 'not-yet.txt'), join(ws, 'dangling'));
        });
        afterAll(async () => {
            await rm(base, { recursive: true, force: true });
        });

        it('workspace 밖을 가리키는 파일 심링크 차단', async () => {
            await expect(safeRealWorkspacePath(ws, 'leak')).rejects.toThrow('symlink');
        });
        it('workspace 밖을 가리키는 디렉토리 심링크 경유 차단 (실존/미실존 꼬리 모두)', async () => {
            await expect(safeRealWorkspacePath(ws, 'leakdir/secret.txt')).rejects.toThrow('symlink');
            await expect(safeRealWorkspacePath(ws, 'leakdir/newfile.txt')).rejects.toThrow('symlink');
        });
        it('대상이 없는 심링크(dangling)는 차단 — 쓰기가 링크를 따라 밖에 파일을 만드는 경로', async () => {
            await expect(safeRealWorkspacePath(ws, 'dangling')).rejects.toThrow('symlink');
        });
        it('내부 → 내부 심링크는 허용 (대상 실경로 반환)', async () => {
            const p = await safeRealWorkspacePath(ws, 'alias/x.txt');
            expect(p.includes(`${sep}inner${sep}`)).toBe(true);
        });
        it('실존 내부 파일·미실존 내부 경로 허용', async () => {
            await expect(safeRealWorkspacePath(ws, 'ok.txt')).resolves.toBeTruthy();
            await expect(safeRealWorkspacePath(ws, 'newdir/new.txt')).resolves.toBeTruthy();
        });
        it('어휘적 탈출도 여전히 차단 (1차 가드 유지)', async () => {
            await expect(safeRealWorkspacePath(ws, '../outside/secret.txt')).rejects.toThrow('탈출 차단');
        });
    });

    describe('workspace 디스크 쿼터 (dirSizeBytes + writeFile 거절)', () => {
        let base: string;

        beforeAll(async () => {
            base = await mkdtemp(join(tmpdir(), 'omk-quota-test-'));
            await mkdir(join(base, 'sub'), { recursive: true });
            await writeFile(join(base, 'a.bin'), 'x'.repeat(100), 'utf8');
            await writeFile(join(base, 'sub', 'b.bin'), 'y'.repeat(50), 'utf8');
        });
        afterAll(async () => {
            await rm(base, { recursive: true, force: true });
        });

        it('dirSizeBytes 는 재귀 합산', async () => {
            expect(await dirSizeBytes(base)).toBe(150);
        });
        it('cap 도달 시 조기 중단 (cap 이상 판정용)', async () => {
            expect(await dirSizeBytes(base, 10)).toBeGreaterThanOrEqual(10);
        });
        it('writeFile 은 쿼터 초과 시 거절, 이내면 허용', async () => {
            // workspaceRoot=base 의 부모, taskId=base 의 디렉토리명 → hostWorkdir === base
            const parent = join(base, '..');
            const id = base.split(sep).pop() as string;
            const sb = new TaskSandbox(id, { ...cfg, workspaceRoot: parent, workspaceQuota: 200 });
            await expect(sb.writeFile('big.bin', 'z'.repeat(100))).rejects.toThrow('쿼터 초과'); // 150+100 > 200
            await expect(sb.writeFile('ok.bin', 'z'.repeat(10))).resolves.toBeUndefined();       // 150+10 ≤ 200
        });
    });

    describe('listWorkspaceFilesAt (숨김 파일/디렉토리 제외)', () => {
        let base: string;

        beforeAll(async () => {
            base = await mkdtemp(join(tmpdir(), 'omk-list-test-'));
            await mkdir(join(base, 'src'), { recursive: true });
            await mkdir(join(base, '.git', 'objects'), { recursive: true });
            await writeFile(join(base, 'src', 'a.ts'), 'x', 'utf8');
            await writeFile(join(base, 'report.md'), 'y', 'utf8');
            await writeFile(join(base, '.git', 'HEAD'), 'ref', 'utf8');
            await writeFile(join(base, '.git', 'objects', 'ab'), 'z', 'utf8');
            await writeFile(join(base, '.verify_0.py'), 'compile check', 'utf8'); // 코드검증 임시
            await writeFile(join(base, '.env'), 'SECRET=1', 'utf8'); // 기타 dotfile
        });
        afterAll(async () => {
            await rm(base, { recursive: true, force: true });
        });

        it('.git·.verify_*·기타 dotfile 은 산출물 목록에서 제외', async () => {
            const files = await listWorkspaceFilesAt(base);
            expect(files).toEqual(['report.md', join('src', 'a.ts')]);
        });

        it('판정용 strict 조회는 없는 루트를 빈 목록으로 취급하지 않는다', async () => {
            await expect(listWorkspaceFilesAt(join(base, 'missing'), 1000, true)).rejects.toThrow();
            await expect(listWorkspaceFilesAt(join(base, 'missing'))).resolves.toEqual([]);
        });

        it('판정용 strict 조회는 하위 폴더 읽기 실패도 부분 성공으로 취급하지 않는다', async () => {
            const denied = join(base, 'denied');
            await mkdir(denied);
            await writeFile(join(denied, 'result.txt'), 'exists');
            await chmod(denied, 0);
            try { await expect(listWorkspaceFilesAt(base, 1000, true)).rejects.toThrow(); }
            finally { await chmod(denied, 0o700); await rm(denied, { recursive: true }); }
        });
    });

    // workspace 는 호스트 디렉터리를 bind mount 한 것이다. macOS 의 Colima(virtiofs)는 컨테이너가 방금 본 파일을
    // 호스트가 덮어쓰면 약 1초 동안 예전 크기로 읽는다(2026-09-29 실측: 연속 20회 중 18회 오독). 컨테이너 안에서
    // 쓰면 컨테이너도 호스트도 곧바로 정확히 읽는다(같은 실측 20회 중 0회).
    describe('컨테이너 안에서 쓰기 (writeViaContainer)', () => {
        it('buildWriteArgs: 경로는 셸 문자열에 넣지 않고 위치 인자로 넘긴다', () => {
            const a = buildWriteArgs('omk-task-abc', '/workspace/src/a b;rm -rf $HOME.py');
            expect(a).toEqual(['exec', '-i', 'omk-task-abc', 'sh', '-c', 'mkdir -p "$(dirname "$1")" && cat > "$1"', 'sh', '/workspace/src/a b;rm -rf $HOME.py']);
        });

        it('resolveWriteViaContainer: 전용 Colima 를 쓰는 호스트에서만 켜진다', () => {
            expect(resolveWriteViaContainer({ DOCKER_HOST: 'unix:///Users/u/.colima/openmake/docker.sock' })).toBe(true);
            expect(resolveWriteViaContainer({})).toBe(false);                                            // Linux·기존 설치본
            expect(resolveWriteViaContainer({ DOCKER_HOST: 'unix:///var/run/docker.sock' })).toBe(false);
            expect(resolveWriteViaContainer({ DOCKER_HOST: 'tcp://10.0.0.1:2375' })).toBe(false);
        });
        it('resolveWriteViaContainer: 환경변수로 직접 정하면 그 값이 이긴다', () => {
            expect(resolveWriteViaContainer({ TASK_SANDBOX_WRITE_VIA_CONTAINER: 'true' })).toBe(true);
            expect(resolveWriteViaContainer({ TASK_SANDBOX_WRITE_VIA_CONTAINER: 'false', DOCKER_HOST: 'unix:///Users/u/.colima/openmake/docker.sock' })).toBe(false);
        });
        it('resolveWriteViaContainer: 외장 COLIMA_HOME 의 전용 소켓도 인식한다', () => {
            expect(resolveWriteViaContainer({ COLIMA_HOME: '/Volumes/App Data/Colima', DOCKER_HOST: 'unix:///Volumes/App Data/Colima/openmake/docker.sock' })).toBe(true);
            expect(resolveWriteViaContainer({ COLIMA_HOME: '/Volumes/App Data/Colima', DOCKER_HOST: 'unix:///var/run/docker.sock' })).toBe(false);
        });

        /**
         * docker 대역 — 받은 인자를 기록하고, `exec -i … sh <경로>` 는 stdin 을 workspace 의 그 경로에 쓴다.
         * `runScript` 면 받은 `sh -c <스크립트> sh <컨테이너 경로>` 를 그대로 돌린다(경로만 workspace 로 바꿔서).
         */
        async function fakeDocker(dir: string, opts: { execFails?: boolean; runScript?: boolean } = {}): Promise<{ bin: string; log: string }> {
            const bin = join(dir, 'docker'); const log = join(dir, 'docker.log');
            await writeFile(bin, [
                '#!/bin/sh',
                `printf '%s\\n' "$*" >> '${log}'`,
                'case "$1" in',
                '  exec)',
                opts.execFails ? '    echo "container is not running" >&2; exit 1 ;;'
                : opts.runScript ? '    shift 3; exec "$1" "$2" "$3" "$4" "$FAKE_WS/${5#/workspace/}" ;;' : [
                    '    for last; do :; done',                       // 마지막 인자 = 컨테이너 경로
                    '    rel="${last#/workspace/}"',
                    '    mkdir -p "$(dirname "$FAKE_WS/$rel")" && cat > "$FAKE_WS/$rel" ;;',
                ].join('\n'),
                '  *) exit 0 ;;',
                'esac',
                '',
            ].join('\n'), 'utf8');
            await chmod(bin, 0o755);
            return { bin, log };
        }
        const readLog = (p: string) => readFile(p, 'utf8').catch(() => '');

        it('켜져 있으면 docker exec 로 쓴다 — 하위 디렉터리·바이너리 포함', async () => {
            const base = await mkdtemp(join(tmpdir(), 'omk-wvc-'));
            try {
                const { bin, log } = await fakeDocker(base);
                const sb = new TaskSandbox('t1', { ...getTaskSandboxConfig(), workspaceRoot: join(base, 'ws'), dockerPath: bin, writeViaContainer: true });
                process.env.FAKE_WS = sb.hostWorkdir;
                await sb.create();
                await sb.writeFile('src/a.py', 'print(1)\n');
                await sb.writeFile('/workspace/b.bin', Buffer.from([0, 255, 10, 13, 0]));   // 컨테이너 절대경로 표기도 같은 파일
                expect(await readFile(join(sb.hostWorkdir, 'src/a.py'), 'utf8')).toBe('print(1)\n');
                expect([...await readFile(join(sb.hostWorkdir, 'b.bin'))]).toEqual([0, 255, 10, 13, 0]);
                const l = await readLog(log);
                expect(l).toContain('exec -i omk-task-t1 sh -c');
                expect(l).toContain('/workspace/src/a.py');
                expect(l).toContain('/workspace/b.bin');
            } finally { delete process.env.FAKE_WS; await rm(base, { recursive: true, force: true }); }
        });

        it('꺼져 있으면(기본) 호스트에서 직접 쓴다 — docker exec 를 부르지 않는다', async () => {
            const base = await mkdtemp(join(tmpdir(), 'omk-wvc-'));
            try {
                const { bin, log } = await fakeDocker(base);
                const sb = new TaskSandbox('t2', { ...getTaskSandboxConfig(), workspaceRoot: join(base, 'ws'), dockerPath: bin, writeViaContainer: false });
                await sb.create();
                await sb.writeFile('a.txt', 'host');
                expect(await readFile(join(sb.hostWorkdir, 'a.txt'), 'utf8')).toBe('host');
                expect(await readLog(log)).not.toContain('exec -i');
            } finally { await rm(base, { recursive: true, force: true }); }
        });

        it('컨테이너를 만들기 전의 쓰기(입력 첨부)는 호스트에서 쓴다', async () => {
            const base = await mkdtemp(join(tmpdir(), 'omk-wvc-'));
            try {
                const { bin, log } = await fakeDocker(base);
                const sb = new TaskSandbox('t3', { ...getTaskSandboxConfig(), workspaceRoot: join(base, 'ws'), dockerPath: bin, writeViaContainer: true });
                await mkdir(sb.hostWorkdir, { recursive: true });
                await sb.writeFile('uploads/in.txt', 'attached');
                expect(await readFile(join(sb.hostWorkdir, 'uploads/in.txt'), 'utf8')).toBe('attached');
                expect(await readLog(log)).not.toContain('exec -i');
            } finally { await rm(base, { recursive: true, force: true }); }
        });

        it('docker exec 가 실패하면 호스트 쓰기로 넘어간다 — 도구 호출을 실패시키지 않는다', async () => {
            const base = await mkdtemp(join(tmpdir(), 'omk-wvc-'));
            try {
                const { bin } = await fakeDocker(base, { execFails: true });
                const sb = new TaskSandbox('t4', { ...getTaskSandboxConfig(), workspaceRoot: join(base, 'ws'), dockerPath: bin, writeViaContainer: true });
                await sb.create();
                await sb.writeFile('a.txt', 'fallback');
                expect(await readFile(join(sb.hostWorkdir, 'a.txt'), 'utf8')).toBe('fallback');
            } finally { await rm(base, { recursive: true, force: true }); }
        });

        it('큰 내용을 쓰는 중에 docker 가 먼저 끝나도(EPIPE) 프로세스가 죽지 않고 호스트 쓰기로 넘어간다', async () => {
            const base = await mkdtemp(join(tmpdir(), 'omk-wvc-'));
            try {
                const { bin } = await fakeDocker(base, { execFails: true });   // stdin 을 읽지 않고 끝난다
                const sb = new TaskSandbox('t6', { ...getTaskSandboxConfig(), workspaceRoot: join(base, 'ws'), dockerPath: bin, writeViaContainer: true });
                await sb.create();
                const big = 'x'.repeat(8 * 1024 * 1024);
                await sb.writeFile('big.txt', big);
                expect((await readFile(join(sb.hostWorkdir, 'big.txt'), 'utf8')).length).toBe(big.length);
            } finally { await rm(base, { recursive: true, force: true }); }
        });

        it('실행 권한을 주라는 쓰기는 컨테이너 안에서 chmod 한다 — 일반·원자적 쓰기 모두', async () => {
            for (const atomicWrite of [false, true]) {
                const base = await mkdtemp(join(tmpdir(), 'omk-wvc-'));
                try {
                    const { bin, log } = await fakeDocker(base, { runScript: true });
                    const sb = new TaskSandbox('t7', { ...getTaskSandboxConfig(), workspaceRoot: join(base, 'ws'), dockerPath: bin, writeViaContainer: true, atomicWrite });
                    process.env.FAKE_WS = sb.hostWorkdir;
                    await sb.create();
                    await sb.writeFile('scripts/task-start', '#!/bin/sh\necho ok\n', { executable: true });
                    await sb.writeFile('scripts/notes.md', '# 메모\n');
                    expect(await readFile(join(sb.hostWorkdir, 'scripts/task-start'), 'utf8')).toBe('#!/bin/sh\necho ok\n');
                    expect((await stat(join(sb.hostWorkdir, 'scripts/task-start'))).mode & 0o777).toBe(0o755);
                    expect((await stat(join(sb.hostWorkdir, 'scripts/notes.md'))).mode & 0o111).toBe(0);
                    const l = await readLog(log);
                    expect(l).toContain('/workspace/scripts/task-start');
                    expect(l.split('\n').filter((line) => line.includes('chmod 755'))).toHaveLength(1);   // 실행 권한은 그 파일에만
                } finally { delete process.env.FAKE_WS; await rm(base, { recursive: true, force: true }); }
            }
        });

        it('경로 탈출과 쿼터 검사는 그대로 먼저 한다', async () => {
            const base = await mkdtemp(join(tmpdir(), 'omk-wvc-'));
            try {
                const { bin, log } = await fakeDocker(base);
                const sb = new TaskSandbox('t5', { ...getTaskSandboxConfig(), workspaceRoot: join(base, 'ws'), dockerPath: bin, writeViaContainer: true, workspaceQuota: 10 });
                process.env.FAKE_WS = sb.hostWorkdir;
                await sb.create();
                await expect(sb.writeFile('../escape.txt', 'x')).rejects.toThrow('탈출');
                await expect(sb.writeFile('big.txt', 'x'.repeat(50))).rejects.toThrow('쿼터 초과');
                expect(await readLog(log)).not.toContain('exec -i');
            } finally { delete process.env.FAKE_WS; await rm(base, { recursive: true, force: true }); }
        });
    });

    describe('buildRunArgs', () => {
        const args = buildRunArgs('omk-task-abc', '/tmp/ws/abc', cfg);
        const joined = args.join(' ');

        it('영속(-d) + tail -f /dev/null', () => {
            expect(args.slice(0, 5)).toEqual(['run', '-d', '--init', '--name', 'omk-task-abc']);
            expect(args.slice(-4)).toEqual([cfg.image, 'tail', '-f', '/dev/null']);
        });
        it('보안 플래그 전부 포함', () => {
            expect(joined).toContain('--cap-drop ALL');
            expect(joined).toContain('--security-opt no-new-privileges');
            expect(joined).toContain('--read-only');
            expect(joined).toContain('--user 1000:1000');
            expect(joined).toContain('--pids-limit');
            expect(joined).toContain('--memory');
            expect(joined).toContain('--cpus');
        });
        it('컨테이너 안의 모든 git 이 소유자 검사를 건너뛴다 — 이미지 이름 앞의 환경변수로', () => {
            expect(args.slice(0, args.indexOf(cfg.image)).join(' '))
                .toContain('-e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory -e GIT_CONFIG_VALUE_0=*');
        });
        it('git 설정을 넣어도 격리 옵션은 그대로다 — network none·memory 와 같은 memory-swap', () => {
            expect(args.slice(5, 7)).toEqual(['--network', 'none']);
            expect(joined).toContain(`--memory ${cfg.memory} --memory-swap ${cfg.memory}`);
            expect(joined).toContain(`--user ${cfg.user}`);
            expect(joined).toContain('--read-only --tmpfs /tmp:rw,exec --tmpfs /run:rw');
            expect(joined).toContain('--cap-drop ALL --security-opt no-new-privileges');
        });
        it('network none 매핑', () => {
            expect(buildRunArgs('n', '/w', { ...cfg, network: 'none' }).join(' ')).toContain('--network none');
        });
        it('workspace 볼륨만 rw 마운트', () => {
            expect(joined).toContain('-v /tmp/ws/abc:/workspace:rw');
            expect(joined).toContain('-w /workspace');
        });
        it('restricted 도 none 으로 fail-safe 매핑(메인 샌드박스 allowlist enforcement 미구현)', () => {
            const r = buildRunArgs('n', '/w', { ...cfg, network: 'restricted' });
            expect(r.join(' ')).toContain('--network none');
            expect(r.join(' ')).not.toContain('--network bridge');
        });
    });

    describe('buildBrowserRunArgs', () => {
        it('별도 일회성(--rm) 컨테이너 + browserNetwork + 러너 실행', () => {
            const r = buildBrowserRunArgs('/tmp/ws/abc', '.browser-actions.json', { ...cfg, browserNetwork: 'bridge' });
            const j = r.join(' ');
            expect(r.slice(0, 3)).toEqual(['run', '--rm', '--init']);
            expect(j).toContain('--network bridge'); // browser 만 인터넷
            expect(j).toContain('--cap-drop ALL');
            expect(j).toContain('--user 1000:1000');
            expect(j).toContain('-v /tmp/ws/abc:/workspace:rw');
            expect(r.slice(-4)).toEqual([cfg.image, 'node', '/opt/browser/browser-runner.mjs', '.browser-actions.json']);
        });
        it('egress 프록시 URL 주입 시 internal 망 + BROWSER_PROXY env', () => {
            const r = buildBrowserRunArgs('/tmp/ws/abc', '.browser-actions.json',
                { ...cfg, egressNetwork: 'omk-egress-internal' }, 'http://omk-egress-proxy:8888');
            const j = r.join(' ');
            expect(j).toContain('--network omk-egress-internal'); // bridge 아님(직접 인터넷 차단)
            expect(j).toContain('-e BROWSER_PROXY=http://omk-egress-proxy:8888');
        });
        it('목적지 검사 설정을 컨테이너 env 로 넘긴다', () => {
            const r = buildBrowserRunArgs('/tmp/ws/abc', '.browser-actions.json', cfg, undefined, undefined,
                ['BROWSER_GUARD_ALLOWED_HOSTS=rag.internal,127.0.0.1:9100']);
            expect(r.join(' ')).toContain('-e BROWSER_GUARD_ALLOWED_HOSTS=rag.internal,127.0.0.1:9100');
            expect(r.slice(-4)).toEqual([cfg.image, 'node', '/opt/browser/browser-runner.mjs', '.browser-actions.json']);
        });
        it('작업 컨테이너의 git 설정은 브라우저 일회성 컨테이너에 붙지 않는다', () => {
            expect(buildBrowserRunArgs('/tmp/ws/abc', '.browser-actions.json', cfg).join(' ')).not.toContain('GIT_CONFIG');
        });
    });

    describe('browserDestGuardEnv', () => {
        it('기본은 넘길 것이 없다(러너의 검사는 켜져 있고 예외는 없다)', () => {
            expect(browserDestGuardEnv({})).toEqual([]);
        });
        it('호스트의 허용 예외(SSRF_ALLOWED_HOSTS)를 러너에 넘긴다', () => {
            expect(browserDestGuardEnv({ SSRF_ALLOWED_HOSTS: ' rag.internal,10.1.0.0/16 ' }))
                .toEqual(['BROWSER_GUARD_ALLOWED_HOSTS=rag.internal,10.1.0.0/16']);
        });
        it('실행 전 검사를 끄면 러너의 검사도 끈다', () => {
            expect(browserDestGuardEnv({ TASK_SANDBOX_BROWSER_URL_GUARD: 'false', SSRF_ALLOWED_HOSTS: 'a.internal' }))
                .toEqual(['BROWSER_DEST_GUARD=off']);
        });
    });
});

describe('exec 타임아웃·취소 — 컨테이너 안 프로세스 정리', () => {
    /** docker 대역 — 인자를 기록한다. 꼬리표(OMK_EXEC_ID)가 붙은 exec 는 오래 도는 명령처럼 멈춰 있는다. */
    async function hangingDocker(dir: string): Promise<{ bin: string; log: string }> {
        const bin = join(dir, 'docker'); const log = join(dir, 'docker.log');
        await writeFile(bin, [
            '#!/bin/sh',
            `printf '%s\\n' "$*" >> '${log}'`,
            'case "$*" in',
            '  *"-e OMK_EXEC_ID="*HANG*) exec sleep 30 ;;',
            '  *) exit 0 ;;',
            'esac',
            '',
        ].join('\n'), 'utf8');
        await chmod(bin, 0o755);
        return { bin, log };
    }
    const lines = async (p: string) => (await readFile(p, 'utf8').catch(() => '')).split('\n').filter(Boolean);
    const execIdOf = (l: string[]) => /-e OMK_EXEC_ID=(\S+)/.exec(l.find((x) => x.includes('HANG')) ?? '')?.[1];
    const killLineOf = (l: string[], id: string | undefined) => l.find((x) => !x.includes('-e OMK_EXEC_ID=') && !!id && x.endsWith(` sh ${id}`));

    it('buildKillExecArgs: 실행 id 는 셸 문자열에 넣지 않고 위치 인자로 넘긴다', () => {
        const a = buildKillExecArgs('omk-task-abc', 'id-1');
        expect(a.slice(0, 4)).toEqual(['exec', 'omk-task-abc', 'sh', '-c']);
        expect(a[4]).toContain('OMK_EXEC_ID=$1');
        expect(a[4]).toContain('kill -9');
        expect(a.slice(5)).toEqual(['sh', 'id-1']);
    });

    it('타임아웃이면 같은 실행 id 의 컨테이너 안 프로세스를 죽인다', async () => {
        const base = await mkdtemp(join(tmpdir(), 'omk-exec-'));
        try {
            const { bin, log } = await hangingDocker(base);
            const sb = new TaskSandbox('k1', { ...getTaskSandboxConfig(), workspaceRoot: join(base, 'ws'), dockerPath: bin, execTimeoutMs: 300 });
            await sb.create();
            const r = await sb.exec('HANG');
            expect(r.timedOut).toBe(true);
            const l = await lines(log);
            expect(execIdOf(l)).toBeTruthy();
            expect(killLineOf(l, execIdOf(l))).toBeTruthy();
        } finally { await rm(base, { recursive: true, force: true }); }
    });

    it('abortRunning 은 실행 중인 명령을 타임아웃을 기다리지 않고 끝내고 컨테이너 안 프로세스를 죽인다', async () => {
        const base = await mkdtemp(join(tmpdir(), 'omk-exec-'));
        try {
            const { bin, log } = await hangingDocker(base);
            const sb = new TaskSandbox('k2', { ...getTaskSandboxConfig(), workspaceRoot: join(base, 'ws'), dockerPath: bin, execTimeoutMs: 20_000 });
            await sb.create();
            const started = Date.now();
            const pending = sb.exec('HANG');
            await new Promise((r) => setTimeout(r, 300));
            sb.abortRunning();
            const r = await pending;
            expect(Date.now() - started).toBeLessThan(5_000);
            expect(r.timedOut).toBe(false);
            expect(r.exitCode).not.toBe(0);
            const l = await lines(log);
            expect(killLineOf(l, execIdOf(l))).toBeTruthy();
        } finally { await rm(base, { recursive: true, force: true }); }
    });

    it('정상 종료한 명령에는 정리 호출을 하지 않는다', async () => {
        const base = await mkdtemp(join(tmpdir(), 'omk-exec-'));
        try {
            const { bin, log } = await hangingDocker(base);
            const sb = new TaskSandbox('k3', { ...getTaskSandboxConfig(), workspaceRoot: join(base, 'ws'), dockerPath: bin });
            await sb.create();
            expect((await sb.exec('echo ok')).exitCode).toBe(0);
            sb.abortRunning(); // 끝난 명령은 대상이 아니다
            expect((await lines(log)).filter((x) => x.includes('kill -9'))).toHaveLength(0);
        } finally { await rm(base, { recursive: true, force: true }); }
    });
});

describe('exec — 파이프라인 단계별 종료 코드(pipe-status)', () => {
    /** docker 대역 — `exec -e … <이름> sh -c <명령>` 은 호스트의 sh 로 그 명령을 workspace 에서 실제로 돌린다. 나머지는 성공. */
    async function shellDocker(dir: string, cwd: string): Promise<string> {
        const bin = join(dir, 'docker');
        await writeFile(bin, ['#!/bin/sh', 'case "$1 $2" in', `  "exec -e") shift 4; cd '${cwd}' && exec "$@" ;;`, '  *) exit 0 ;;', 'esac', ''].join('\n'), 'utf8');
        await chmod(bin, 0o755);
        return bin;
    }
    async function withSandbox(id: string, fn: (sb: TaskSandbox, ws: string) => Promise<void>): Promise<void> {
        const base = await mkdtemp(join(tmpdir(), 'omk-pipe-'));
        try {
            const sb = new TaskSandbox(id, { ...getTaskSandboxConfig(), workspaceRoot: join(base, 'ws'), dockerPath: await shellDocker(base, join(base, 'ws', id)) });
            await sb.create();
            await fn(sb, join(base, 'ws', id));
        } finally { await rm(base, { recursive: true, force: true }); }
    }

    it('요청하면 앞 단계의 종료 코드를 싣고, 표식은 stderr 에 남기지 않는다', async () => {
        await withSandbox('p1', async (sb) => {
            const r = await sb.exec('sh -c "echo out; echo err >&2; exit 3" | cat', { pipeStatus: true });
            expect(r.exitCode).toBe(0);
            expect(r.stdout).toBe('out\n');
            expect(r.stderr).toBe('err\n');
            expect(r.pipeStages).toEqual([{ index: 1, command: 'sh -c "echo out; echo err >&2; exit 3"', exitCode: 3 }]);
        });
    });

    it('실행한 명령의 원래 문장·출력·종료 코드가 작업 폴더 .live-terminal.json 에 남는다', async () => {
        await withSandbox('p0', async (sb, ws) => {
            const r = await sb.exec('sh -c "echo out; exit 3" | cat', { pipeStatus: true });
            expect(r.pipeStages).toHaveLength(1); // 표식을 실제로 쓴 실행이다
            const s = JSON.parse(await readFile(join(ws, '.live-terminal.json'), 'utf8'));
            expect(s).toMatchObject({ command: 'sh -c "echo out; exit 3" | cat', truncatedHead: false, exitCode: r.exitCode });
            expect(s.output).toContain('out\n');
            expect(s.output).not.toContain(PIPE_STATUS_TAG_PREFIX);
            expect(typeof s.endedAt).toBe('number');
        });
    });

    it('pipeStatus 없는 내부 exec 는 .live-terminal.json 을 만들거나 바꾸지 않는다', async () => {
        await withSandbox('p00', async (sb, ws) => {
            const live = join(ws, '.live-terminal.json');
            await sb.exec('echo internal');
            await expect(readFile(live, 'utf8')).rejects.toThrow();
            await sb.exec('echo bash', { pipeStatus: true });
            const before = await readFile(live, 'utf8');
            await sb.exec('echo internal2');
            expect(await readFile(live, 'utf8')).toBe(before);
        });
    });

    it('요청하지 않으면(다른 도구의 내부 실행) 감싸지 않는다', async () => {
        await withSandbox('p2', async (sb) => {
            const r = await sb.exec('false | true');
            expect(r.pipeStages).toBeUndefined();
        });
    });

    it('감싸도 명령의 출력·종료 코드·부수 효과가 같다', async () => {
        await withSandbox('p3', async (sb, ws) => {
            const commands = [
                'printf "a\\nb\\nc\\n" | grep b | wc -l',
                'mkdir -p sub && cd sub && pwd | sed "s|.*/||"',                 // 작업 디렉터리
                'FOO=bar; export FOO; env | grep "^FOO="',                         // 환경변수 유지
                'X=1 sh -c "echo $X-in" | cat',
                'echo "a | b && c; d" | cat',                                      // 따옴표 안 연산자
                'false | true',
                'true | false',
                'set -e; false | true; echo after',                                // set -e
                'set -e; false | true',
                'set -e; echo one | cat; false; echo never',
                'echo hi | cat > out.txt; cat out.txt',                            // 리다이렉션
                'ls /nonexistent-omk 2>&1 | wc -l',
                'echo a | cat;',
                'true && echo x | tr x y || echo no',
                'printf "l1\\nl2\\n" |\tcat',
                'echo one | cat\necho two | cat',                                  // 여러 줄(감싸지 않음)
                'cat <<EOF | tr a-z A-Z\nhello\nEOF',                              // here-doc(감싸지 않음)
                'sleep 0 | cat & wait; echo bg-done',                              // 백그라운드(감싸지 않음)
                'echo $(echo a | cat) | cat',                                      // 명령 치환(감싸지 않음)
            ];
            for (const c of commands) {
                const plain = await sb.exec(c);
                const wrapped = await sb.exec(c, { pipeStatus: true });
                expect({ c, out: wrapped.stdout, err: wrapped.stderr, code: wrapped.exitCode })
                    .toEqual({ c, out: plain.stdout, err: plain.stderr, code: plain.exitCode });
            }
            expect(await readFile(join(ws, 'out.txt'), 'utf8')).toBe('hi\n');
        });
    });
});

describe('runProcess — 실행 중 출력 조각(onOutput)', () => {
    it('runProcess 는 출력 상한을 넘어도 onOutput 에 모든 조각을 준다', async () => {
        const chunks: string[] = [];
        const r = await runProcess(process.execPath, ['-e', 'process.stdout.write("x".repeat(5000)); process.stderr.write("e".repeat(300))'],
            { timeoutMs: 10_000, outputCap: 10, onOutput: (c) => chunks.push(c) });
        expect(r.stdout.length).toBe(10);
        expect(r.truncated).toBe(true);
        expect(chunks.join('').length).toBe(5300);
    });

    // 자식이 다바이트 글자를 바이트 중간에서 끊어 따로 쓴다 — 조각마다 문자열로 바꾸면 경계가 U+FFFD 로 깨진다
    const splitWriter = (text: string, at: number, stream: 'stdout' | 'stderr' = 'stdout'): string =>
        `{ const b = Buffer.from(${JSON.stringify(text)}); process.${stream}.write(b.subarray(0, ${at}));`
        + ` setTimeout(() => process.${stream}.write(b.subarray(${at})), 50); }`;

    it('다바이트 글자가 조각 경계에 걸려도 stdout·stderr 가 원문과 같다', async () => {
        const r = await runProcess(process.execPath, ['-e', `${splitWriter('한글 출력', 4)} ${splitWriter('오류 글', 2, 'stderr')}`],
            { timeoutMs: 10_000, outputCap: 1000 });
        expect(r).toMatchObject({ stdout: '한글 출력', stderr: '오류 글', truncated: false, exitCode: 0 });
    });

    it('상한은 디코드된 글자 수(UTF-16 단위)다 — 직전·딱·직후', async () => {
        const run = (cap: number) => runProcess(process.execPath, ['-e', splitWriter('가나다라', 5)], { timeoutMs: 10_000, outputCap: cap });
        expect(await run(5)).toMatchObject({ stdout: '가나다라', truncated: false });
        expect(await run(4)).toMatchObject({ stdout: '가나다라', truncated: false });
        expect(await run(3)).toMatchObject({ stdout: '가나다', truncated: true });
    });

    it('상한이 대리 쌍 한가운데면 그 글자를 통째로 뺀다', async () => {
        const r = await runProcess(process.execPath, ['-e', splitWriter('😀😀', 2)], { timeoutMs: 10_000, outputCap: 3 });
        expect(r).toMatchObject({ stdout: '😀', truncated: true });
    });

    it('한 스트림이 상한에 닿으면 그 뒤 조각은 붙이지 않는다(가운데가 빠진 출력 금지)', async () => {
        const r = await runProcess(process.execPath, ['-e', 'process.stdout.write("가나"); setTimeout(() => process.stdout.write("a"), 50)'],
            { timeoutMs: 10_000, outputCap: 1 });
        expect(r).toMatchObject({ stdout: '가', truncated: true });
    });

    it('onOutput 콜백이 throw 해도 결과는 그대로다', async () => {
        const r = await runProcess(process.execPath, ['-e', 'process.stdout.write("ok")'],
            { timeoutMs: 10_000, outputCap: 100, onOutput: () => { throw new Error('boom'); } });
        expect(r).toMatchObject({ stdout: 'ok', exitCode: 0, truncated: false, timedOut: false });
    });
});
