/**
 * ============================================================
 * Task Sandbox — Manus형 영속 가상 컴퓨터 (Phase 1 / C1)
 * ============================================================
 *
 * task별 영속 Docker 컨테이너(`tail -f /dev/null`)를 생성하고, 에이전트가
 * bash/python/파일 도구를 `docker exec` 로 반복 실행한다. workspace 볼륨이
 * 단계 간 파일을 누적해 "가상 컴퓨터" 속성을 제공한다. (mcp/sandbox-docker.ts 의
 * 일회성 격리와 별개 — 이쪽은 장수 컨테이너.)
 *
 * 보안: --cap-drop ALL · no-new-privileges · non-root · --read-only(루트) +
 *   /workspace 볼륨만 rw · network none(기본) · mem/cpu/pids 한도 · exec timeout.
 *   C0 PoC(9/9) 로 검증된 플래그 세트.
 *
 * @module services/task-sandbox/sandbox
 */
import { randomUUID } from 'crypto';
import { mkdir, rm, readdir, stat, realpath } from 'fs/promises';
import { basename, resolve, sep, join, dirname, relative } from 'path';
import { isBesideServer } from '../../config/beside-server';
import { getTaskSandboxConfig, type TaskSandboxConfig } from '../../config/task-sandbox';
import type { TaskExecutor, ExecResult } from './executor';
import { wrapPipeline, readPipeStatus, PIPE_STATUS_TAG_PREFIX } from './pipe-status';
import { SANDBOX_WORKSPACE_DIR } from './workspace-path';
import { createLogger } from '../../utils/logger';
import { withLiveTerminal } from './live-terminal';
import { sanitizeId, buildRunArgs, buildWriteArgs, EXEC_ID_ENV, buildKillExecArgs, runProcess } from './sandbox-docker-cli';
import { withHeldDir } from './held-dir';
import { forceRemoveContainer, mayHaveContainer } from '../one-shot-container';
import { safeRealWorkspacePath, dirSizeBytes, listWorkspaceDir, listWorkspaceFilesAt, readWorkspaceFileBounded, removeWorkspaceEntry } from './sandbox-workspace-fs';
import { writeFileAtomicNoFollow, copyFileNoFollow, ensurePrivateRoot } from './sandbox-host-write';
import { clearLegacyBrowser } from './browser-legacy-cleanup';
import { reapStaleLoginStates, removeLoginState } from './browser-login-state';

// 기존 소비처(runtime/tools 등)가 './sandbox' 에서 ExecResult 를 import 하므로 재노출 유지.
export type { ExecResult } from './executor';
// docker 인자 조립·runProcess 와 workspace 경로 가드·나열은 max-lines 가드로 분리 — 기존 import 경로 유지용 재노출.
export { sanitizeId, buildRunArgs, buildWriteArgs, buildKillExecArgs, runProcess } from './sandbox-docker-cli';
export { safeResolveWorkspacePath, safeRealWorkspacePath, dirSizeBytes, listWorkspaceFilesAt } from './sandbox-workspace-fs';

const logger = createLogger('TaskSandbox');

const SERVER_CONTAINER_PREFIX = 'omk-task-';
/** 서버 옆에서 도는 평가의 것 — 서버의 부팅 청소와 동시 실행 상한이 보는 이름에 걸리지 않아야 한다 */
const BESIDE_SERVER_CONTAINER_PREFIX = 'omk-eval-';
const containerPrefix = (): string => (isBesideServer() ? BESIDE_SERVER_CONTAINER_PREFIX : SERVER_CONTAINER_PREFIX);
const WORKSPACE = SANDBOX_WORKSPACE_DIR;

/**
 * 단일 task 의 영속 샌드박스. create() → exec()/파일 I/O 반복 → cleanup().
 * 파일 I/O 는 bind-mount 된 호스트 workdir 에 직접 수행(빠르고 docker cp 불요).
 * TaskExecutor 의 Docker 구현체 (D0 — 원격 실행기는 D1 에서 같은 계약으로 추가).
 */
/** 동시 샌드박스 상한에 걸려 만들지 못했다 — 일시적이라 호출부가 기다렸다 다시 시도한다. */
export class TaskSandboxCapacityError extends Error {
    constructor(readonly active: number, readonly max: number) {
        super(`동시 task 샌드박스 상한 도달 (${active}/${max})`);
        this.name = 'TaskSandboxCapacityError';
    }
}

export class TaskSandbox implements TaskExecutor {
    readonly taskId: string;
    readonly containerName: string;
    readonly hostWorkdir: string;
    private readonly cfg: TaskSandboxConfig;
    private created = false;
    /** 실행 중인 exec — abortRunning 이 중단시킨다. */
    private readonly running = new Set<AbortController>();
    /** 이 실행의 공유 브라우저 세션(처음 쓸 때 소유 번호를 올린다) */
    private sharedBrowser?: import('./browser-session-service').SharedBrowserSession;

    constructor(taskId: string, cfg: TaskSandboxConfig = getTaskSandboxConfig()) {
        this.taskId = taskId;
        this.cfg = cfg;
        const safe = sanitizeId(taskId);
        this.containerName = `${containerPrefix()}${safe}`;
        this.hostWorkdir = join(cfg.workspaceRoot, safe);
    }

    /** 영속 컨테이너 생성. workspace 디렉토리 준비 + docker run -d. */
    async create(): Promise<void> {
        if (this.created) return;
        if (this.cfg.network === 'restricted') {
            logger.warn(`[${this.taskId}] network=restricted 는 메인 샌드박스 enforcement 미구현 → fail-safe none 으로 실행`);
        }
        // 동시 실행 상한 — 실행 중인 omk-task-* 컨테이너 수가 ground truth (재시작에도 정확).
        // 초과 시 throw → AgentTaskService 가 자리를 기다리고, 끝내 없으면 정책대로 처리(agent-task/sandbox-unavailable).
        const ps = await runProcess(this.cfg.dockerPath,
            ['ps', '-q', '--filter', `name=${containerPrefix()}`], { timeoutMs: 10_000, outputCap: 65536 });
        const active = ps.stdout.split('\n').filter(Boolean).length;
        if (active >= this.cfg.maxConcurrent) {
            throw new TaskSandboxCapacityError(active, this.cfg.maxConcurrent);
        }
        // 루트는 0o700(다른 계정 차단). task 폴더는 컨테이너 uid 가 호스트와 달라 0o777 로 둔다.
        await ensurePrivateRoot(this.cfg.workspaceRoot);
        await mkdir(this.hostWorkdir, { recursive: true, mode: 0o777 });
        // 동명 잔존 컨테이너 제거(이전 비정상 종료 대비).
        await runProcess(this.cfg.dockerPath, ['rm', '-f', this.containerName],
            { timeoutMs: 10_000, outputCap: 4096 });
        // 배포 전에 시작한 작업 — 셸이 옛 로그인 상태를 읽지 못하게 먼저 치운다(못 치우면 컨테이너를 만들지 않는다)
        await clearLegacyBrowser(this.taskId, this.hostWorkdir, this.cfg);
        const args = buildRunArgs(this.containerName, this.hostWorkdir, this.cfg);
        const r = await runProcess(this.cfg.dockerPath, args, { timeoutMs: 30_000, outputCap: 8192 });
        if (r.exitCode !== 0) {
            throw new Error(`task 샌드박스 생성 실패 (${this.taskId}): ${r.stderr || r.stdout}`);
        }
        this.created = true;
        logger.info(`[${this.taskId}] 샌드박스 생성 (${this.containerName}, ${r.durationMs}ms)`);
    }

    /** 컨테이너 내부에서 셸 명령 실행 (bash 도구의 실행 백엔드). */
    async exec(command: string, opts?: { pipeStatus?: boolean }): Promise<ExecResult> {
        this.assertCreated();
        // 디스크 쿼터 — 컨테이너 내부 쓰기(bash 등)는 가로챌 수 없으므로 각 실행 직전 검사하는
        // best-effort: 초과 상태면 새 명령을 거부해 LLM 이 파일 정리 후 계속하도록 유도한다.
        if (await this.isOverQuota()) {
            return {
                stdout: '',
                stderr: `workspace 디스크 쿼터 초과(상한 ${Math.round(this.cfg.workspaceQuota / 1024 / 1024)}MB) — 불필요한 파일을 삭제(file_ops delete)한 후 다시 시도하세요.`,
                exitCode: -1, truncated: false, timedOut: false, durationMs: 0,
            };
        }
        const execId = randomUUID();
        // 파이프에 가려진 실패 — 감쌀 수 있는 파이프라인이면 앞 단계가 종료 코드를 적게 감싼다(아니면 null, 종전대로).
        const wrapped = opts?.pipeStatus ? wrapPipeline(command, `${PIPE_STATUS_TAG_PREFIX}${execId.slice(0, 8)}`) : null;
        const ac = new AbortController();
        this.running.add(ac);
        try {
            // 실행 중 출력 끝부분을 작업 폴더 숨김 파일로 남긴다(실시간 작업 화면, fail-open). bash 도구 경로(pipeStatus)만 —
            // 내부 도구 실행(검색·문법 검사)은 덮어쓰지 않는다. 쿼터 초과 분기는 기록하지 않는다.
            const r = await withLiveTerminal(this.hostWorkdir, opts?.pipeStatus ? { command, hideTag: wrapped?.tag } : null, (onOutput) => runProcess(
                this.cfg.dockerPath,
                ['exec', '-e', `${EXEC_ID_ENV}=${execId}`, this.containerName, 'sh', '-c', wrapped?.command ?? command],
                {
                    timeoutMs: this.cfg.execTimeoutMs, outputCap: this.cfg.outputCap, signal: ac.signal, onOutput,
                    onStop: () => runProcess(this.cfg.dockerPath, buildKillExecArgs(this.containerName, execId), { timeoutMs: 10_000, outputCap: 4096 }),
                },
            ));
            return wrapped ? readPipeStatus(r, wrapped) : r;
        } finally { this.running.delete(ac); }
    }

    /** TaskExecutor.abortRunning — 실행 중인 명령을 타임아웃을 기다리지 않고 끝낸다(작업 취소). */
    abortRunning(): void {
        for (const ac of this.running) ac.abort();
    }

    /** workspace 사용량이 쿼터를 넘었는지 (쿼터+1 에서 조기 중단하는 walk). */
    private async isOverQuota(): Promise<boolean> {
        const size = await dirSizeBytes(this.hostWorkdir, this.cfg.workspaceQuota + 1);
        return size > this.cfg.workspaceQuota;
    }

    /** TaskExecutor.label — 관측/영속용 식별 라벨 = 컨테이너명. */
    get label(): string { return this.containerName; }

    /** TaskExecutor.localWorkdir — docker 는 bind-mount 라 호스트 workspace 가 항상 존재. */
    get localWorkdir(): string { return this.hostWorkdir; }

    /** 브라우저 도구 활성 여부. */
    get isBrowserEnabled(): boolean { return this.cfg.browserEnabled; }

    /**
     * 공유 샌드박스 브라우저 실행 — 작업마다 하나인 데몬(omk-browser-*, 작업 폴더 미마운트)에서 돈다. 메인 컨테이너(network none)와
     * 분리돼 bash/python 은 인터넷·로그인 상태·화면에 닿지 않는다. 스크린샷은 데몬이 돌려준 것을 여기서 작업 폴더에 쓴다.
     */
    async runBrowserActions(spec: { actions: unknown[]; allowlist?: string[] }, opts: { signal?: AbortSignal }): Promise<ExecResult> {
        this.assertCreated();
        const [{ runBrowserActions }, { SharedBrowserSession }, { createUnresolvedWriteGate }] = await Promise.all([
            import('./browser-call-runner'), import('./browser-session-service'), import('./browser-unresolved-gate'),
        ]);
        this.sharedBrowser ??= new SharedBrowserSession(this.taskId);
        return runBrowserActions(spec, opts, {
            session: this.sharedBrowser,
            gate: createUnresolvedWriteGate(this.taskId, this.cfg.approvalTimeoutMs),
            writeShot: (name, data) => this.writeFile(name, data),
        });
    }

    /** workspace 내 파일 쓰기 (호스트 bind-mount 직접). 경로 가드(어휘+실경로) + 디스크 쿼터 적용.
     *  Buffer 입력은 바이너리 그대로 기록(입력 첨부 원본 주입용). `executable` 이면 실행 권한(EXECUTABLE_FILE_MODE)을 준다 — 컨테이너·호스트 쓰기 모두.
     *  쓰기는 원자적 교체다(하네스 검토 P2-6 잔여) — 같은 폴더 임시 파일에 다 쓴 뒤 rename/mv 라 쓰다 실패·중단돼도 원본이 반쯤 잘리지 않는다.
     *  권한 비트는 이어받고 하드링크는 끊긴다(새 inode). */
    async writeFile(relPath: string, content: string | Buffer, opts: { executable?: boolean } = {}): Promise<void> {
        const abs = await safeRealWorkspacePath(this.hostWorkdir, relPath);
        const size = await dirSizeBytes(this.hostWorkdir, this.cfg.workspaceQuota + 1);
        if (size + Buffer.byteLength(content) > this.cfg.workspaceQuota) {
            throw new Error(`workspace 디스크 쿼터 초과(상한 ${Math.round(this.cfg.workspaceQuota / 1024 / 1024)}MB) — 불필요한 파일을 삭제한 후 다시 시도하세요.`);
        }
        if (this.created && this.cfg.writeViaContainer) {
            // 컨테이너 안에서 쓴다 — 호스트가 쓰면 컨테이너가 약 1초 동안 예전 크기로 읽는다(Colima virtiofs).
            // 경로 검사는 위에서 호스트 실경로로 마쳤다. 여기서는 같은 파일의 컨테이너 쪽 경로만 만든다.
            const rel = relative(await realpath(resolve(this.hostWorkdir)), abs).split(sep).join('/');
            const r = await runProcess(this.cfg.dockerPath, buildWriteArgs(this.containerName, `${WORKSPACE}/${rel}`, { executable: opts.executable === true }),
                { timeoutMs: this.cfg.execTimeoutMs, outputCap: 4096, input: content });
            if (r.exitCode === 0) return;
            logger.warn(`[${this.taskId}] 컨테이너 쓰기 실패 → 호스트에서 씁니다 (${relPath}): ${(r.stderr || r.stdout).trim().slice(0, 200)}`);
        }
        await withHeldDir(this.hostWorkdir, dirname(abs), (dir) => writeFileAtomicNoFollow(dir.at(basename(abs)), content, opts), { create: true });
    }

    /** 호스트 파일을 workspace 로 복사 (대용량 입력 첨부 — Buffer 메모리 적재 없이 fs copy).
     *  경로 가드 + 디스크 쿼터는 writeFile 과 동일하게 적용. */
    async importFile(relPath: string, srcAbsPath: string): Promise<void> {
        const abs = await safeRealWorkspacePath(this.hostWorkdir, relPath);
        const st = await stat(srcAbsPath);
        const size = await dirSizeBytes(this.hostWorkdir, this.cfg.workspaceQuota + 1);
        if (size + st.size > this.cfg.workspaceQuota) {
            throw new Error(`workspace 디스크 쿼터 초과(상한 ${Math.round(this.cfg.workspaceQuota / 1024 / 1024)}MB) — 파일이 너무 큽니다.`);
        }
        await withHeldDir(this.hostWorkdir, dirname(abs), (dir) => copyFileNoFollow(srcAbsPath, dir.at(basename(abs))), { create: true });
    }

    /** workspace 내 파일 읽기 — readFileBytes 와 같은 가드. 작업 폴더 쿼터보다 큰 파일은 읽지 않는다. */
    async readFile(relPath: string): Promise<string> {
        return (await this.readFileBytes(relPath, this.cfg.workspaceQuota)).toString('utf8');
    }

    /** workspace 파일을 바이트 그대로 — 경로 가드 + O_NOFOLLOW + 크기 상한(readWorkspaceFileBounded). */
    async readFileBytes(relPath: string, maxBytes: number): Promise<Buffer> {
        return readWorkspaceFileBounded(this.hostWorkdir, relPath, maxBytes);
    }

    /** workspace 내 디렉토리 목록. 경로 가드(어휘+실경로) 적용. */
    async listDir(relPath = '.'): Promise<string[]> {
        // 디렉토리는 이름 뒤에 '/' — 이름만 주면 모델이 폴더를 파일로 오인해 read 하다
        // EISDIR 로 실패하고 하위 파일에 영영 못 닿는다(2026-07-26 보고).
        return listWorkspaceDir(this.hostWorkdir, relPath);
    }

    /** 산출물 회수용 — workspace 전체 파일을 상대경로로 재귀 나열. */
    async listWorkspaceFiles(strict = false): Promise<string[]> {
        return listWorkspaceFilesAt(this.hostWorkdir, undefined, strict);
    }

    /** workspace 내 파일/디렉토리 삭제 — 심링크는 링크만 지운다(removeWorkspaceEntry). */
    async deleteFile(relPath: string): Promise<void> {
        await removeWorkspaceEntry(this.hostWorkdir, relPath);
    }

    /**
     * 컨테이너 정리. 멱등. removeWorkspace=true(기본) 면 workspace 도 삭제,
     * false 면 산출물 회수(다운로드)를 위해 workspace 를 보존하고 컨테이너만 제거한다.
     * stopBrowser — 작업이 끝났을 때만 true. 주차·서버 종료에서는 브라우저를 남긴다(사용자가 넘겨받아 조작하는 때이고, 재개하면 이어 쓴다).
     */
    async cleanup(removeWorkspace = true, opts: { stopBrowser?: boolean } = {}): Promise<void> {
        if (removeWorkspace || opts.stopBrowser) {
            const { stopTaskBrowser, dropBrowserLoginState } = await import('./browser-lifecycle');
            await stopTaskBrowser(this.taskId, { saveState: !removeWorkspace });
            if (removeWorkspace) await dropBrowserLoginState(this.taskId, this.cfg);
        }
        await runProcess(this.cfg.dockerPath, ['stop', '-t', '5', this.containerName],
            { timeoutMs: 15_000, outputCap: 4096 });
        const left = await removeTaskContainer(this.cfg.dockerPath, this.containerName);
        // 컨테이너가 살아 있으면 작업 폴더에 계속 쓸 수 있다 — 지우는 도중에 폴더를 바꿔치기하지 못하게 남긴다.
        // 컨테이너는 다음 부팅의 고아 청소가, 폴더는 그 뒤 TTL 스윕이 지운다.
        if (left) logger.warn(`[${this.taskId}] 컨테이너를 지우지 못했습니다${removeWorkspace ? ' — 작업 폴더를 남깁니다' : ''}: ${left}`);
        else if (removeWorkspace) {
            try { await rm(this.hostWorkdir, { recursive: true, force: true }); } catch { /* best-effort */ }
        }
        this.created = false;
        logger.info(`[${this.taskId}] 샌드박스 정리 (workspace ${removeWorkspace && !left ? '삭제' : '보존'})`);
    }

    private assertCreated(): void {
        if (!this.created) throw new Error(`샌드박스 미생성 (${this.taskId}) — create() 선행 필요`);
    }
}

/** 컨테이너를 지우고, 남아 있으면 그 까닭을 돌려준다. docker 가 잠깐 답하지 않은 것일 수 있어 한 번 더 해 본다. */
async function removeTaskContainer(dockerPath: string, ref: string): Promise<string | null> {
    let outcome = await forceRemoveContainer(dockerPath, ref);
    if (outcome !== 'removed' && outcome !== 'missing') outcome = await forceRemoveContainer(dockerPath, ref);
    return outcome === 'removed' || outcome === 'missing' ? null : outcome;
}

/**
 * workspace 보존 TTL 스윕 — workspaceRoot 하위에서 mtime 이 TTL 초과한 디렉토리를 삭제.
 * 완료 task 의 산출물 workspace 가 무한 누적되는 것을 막는다(now 는 호출부가 주입 — 결정성).
 * 컨테이너가 아직 있는 작업의 폴더는 지우지 않는다(cleanup 과 같은 이유).
 * 서버의 정리다 — 서버 옆의 프로세스가 부르면 아무것도 하지 않는다. 컨테이너를 제 이름으로만 찾아 서버가 쓰고 있는 폴더를 지울 수 있다.
 */
export async function reapStaleWorkspaces(
    nowMs: number,
    cfg: TaskSandboxConfig = getTaskSandboxConfig(),
): Promise<number> {
    if (isBesideServer()) return 0;
    let removed = 0;
    let entries;
    try { entries = await readdir(cfg.workspaceRoot, { withFileTypes: true }); } catch { return 0; }
    for (const e of entries) {
        if (!e.isDirectory()) continue;
        const dir = join(cfg.workspaceRoot, e.name);
        try {
            const s = await stat(dir);
            if (nowMs - s.mtimeMs > cfg.workspaceTtlMs && !(await mayHaveContainer(cfg.dockerPath, `${containerPrefix()}${e.name}`))) {
                await rm(dir, { recursive: true, force: true });
                removed++;
                await removeLoginState(e.name, cfg);
            }
        } catch { /* best-effort */ }
    }
    await reapStaleLoginStates(nowMs, cfg);
    if (removed) logger.info(`stale workspace ${removed}개 정리(TTL ${cfg.workspaceTtlMs}ms)`);
    return removed;
}

/** 이름이 prefix 로 시작하는 작업 가운데 컨테이너나 작업 폴더가 남아 있는 것 — 평가가 강제로 끝난 뒤 제 것만 찾아 치우는 데 쓴다. docker 가 없으면 폴더만 본다 */
export async function listTaskLeftovers(prefix: string, cfg: TaskSandboxConfig = getTaskSandboxConfig()): Promise<string[]> {
    const list = await runProcess(cfg.dockerPath,
        ['ps', '-a', '--format', '{{.Names}}', '--filter', `name=${containerPrefix()}${prefix}`], { timeoutMs: 10_000, outputCap: 65536 });
    const containers = list.stdout.split('\n').map((name) => name.trim()).filter((name) => name.startsWith(containerPrefix())).map((name) => name.slice(containerPrefix().length));
    const folders = await readdir(cfg.workspaceRoot).catch(() => [] as string[]);
    return [...new Set([...containers, ...folders])].filter((name) => name.startsWith(prefix)).sort();
}

/** 이전 판의 일회성 브라우저 러너 컨테이너 — 배포 직전에 돌던 것이 남을 수 있어 부팅 청소만 남긴다 */
const LEGACY_BROWSER_RUN_PREFIX = 'omk-brun-';

/**
 * 부팅 시 고아 task 컨테이너(omk-task-*)와 이전 판의 일회성 브라우저 컨테이너(omk-brun-*) 청소 — 비정상 종료로 남은 컨테이너 회수. 서버만 한다.
 */
export async function reapOrphanTaskSandboxes(cfg: TaskSandboxConfig = getTaskSandboxConfig()): Promise<number> {
    if (isBesideServer()) return 0;
    const ids: string[] = [];
    for (const prefix of [containerPrefix(), LEGACY_BROWSER_RUN_PREFIX]) {
        const list = await runProcess(cfg.dockerPath,
            ['ps', '-aq', '--filter', `name=${prefix}`], { timeoutMs: 10_000, outputCap: 65536 });
        ids.push(...list.stdout.split('\n').map((s) => s.trim()).filter(Boolean));
    }
    let removed = 0;
    for (const id of ids) {
        const left = await removeTaskContainer(cfg.dockerPath, id);
        if (left) logger.warn(`고아 task 샌드박스 제거 실패(${id}): ${left}`);
        else removed++;
    }
    if (removed) logger.info(`고아 task 샌드박스 ${removed}개 청소`);
    return removed;
}
