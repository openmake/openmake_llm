/**
 * BridgeCore — 브리지 디바이스의 호스트 비의존 실행 코어.
 *
 * 서버 bridge_exec 요청(고정 kind 화이트리스트)을 처리한다. 데스크톱 bridge.js 와
 * CLI bridge.ts 에 자구 동일하게 이식돼 있던 로직의 단일화 (2026-08-22, 축2 plan 1단계).
 *
 * 보안 불변식 (양쪽 구현에서 그대로 이관 — 변경 금지):
 *  - 고정 kind 화이트리스트만 처리 (임의 RPC 거부)
 *  - 파일 kind 경로는 연결 폴더 realpath 스코프 안에서만 해석 (심링크 탈출 차단, scope.ts), 읽기·쓰기는 연 파일을 다시 대조한 뒤에만(scoped-file.ts)
 *  - exec 3단 방어: ① EXEC_DENYLIST hard-block ② confirmExec(비우회, 호스트 어댑터)
 *    ③ sandbox-exec — 프로파일 준비 실패 시 fail-closed
 *  - 폴더의 코드를 실행할 수 있는 도구 자식(lsp_diagnostics·test_runner)은 도구 프로파일 안에서만 확인 없이 뜬다.
 *    샌드박스가 꺼진 기기에서는 exec 와 같은 ② 를 거친다(tool-gate.ts)
 *  - 일괄 승인('all')은 그 작업 한정, task_end·해제 시 회수. 서버가 켤 수 없다(선택 주체=사용자)
 *  - worktree 는 서버 op 만 받아 git 인자를 디바이스가 고정 조립 (worktree.ts)
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import {
    BRIDGE_KINDS, BROWSER_KIND, BROWSER_UPLOAD_CAPABILITY, WORKTREE_KEEP_IGNORED_CAPABILITY, DIAG_CONFIRM_TITLE, DIAG_MAX_TOTAL, EXEC_TIMEOUT_MS, execStopNotice, FOLDERS_MAX_ENTRIES, FS_OP_TIMEOUT_MS, LIST_ALL_MAX, MAX_BUFFER,
    CLOSED_UNKNOWN_ERROR, EXEC_NO_COMMAND_ERROR, FOLDER_MOVED_ERROR, LINUX_SANDBOX_REQUESTED, SANDBOX_ENABLED, SANDBOX_PROFILE_MISSING_ERROR, TEST_RUNNER_CONFIRM_TITLE, UPLOAD_FILES_CHANGED_ERROR,
} from './constants';
import { collectDiagnostics } from './diagnostics';
import { Closed } from './closed';
import { isReadRestricted, runCodeNav } from './code-nav';
import { detectTestRunner } from './test-runner';
import { matchDenylist } from './denylist';
import { resolveExecPath, unsandboxedExecPath } from './exec-path';
import { buildExecEnv } from './exec-env';
import { detectGitTop, gitConfigReads, protectedGitDirs, type GitGuard, type GitPaths } from './git-trust';
import { execCacheEnv, locateExecCache, pruneExecCaches, readyExecCache } from './exec-cache';
import { bwrapArgs, findLinuxSandbox, recheckLinuxSandbox, type LinuxSandboxSpec } from './linux-sandbox';
import { Seen } from './linux-seen';
import { buildSandboxProfiles, miseEnvDirs, realOrNull, SandboxProfileMissingError, SandboxSpawnError, wrapInSandbox, type ReadScope } from './sandbox';
import { safeFromAsync } from './scope';
import { deleteScoped, readScoped, writeScoped, type FileScope } from './scoped-file';
import { ToolRefusedError, toolConfirmText, uploadConfirmText, type ToolGate } from './tool-gate';
import { handleWorktree } from './worktree';
import { findChrome } from './browser/chrome';
import { bulkApprovalAllowed, shellInvocation } from './platform';
import { abandonedResult, expiredResult } from './request-guard';
import { LocalBrowser } from './browser/local-browser';
import { placeDownload } from './browser/download-place';
import { resolveUploadFiles } from './browser/upload-files';
import { copyUploads } from './browser/upload-staging';
import type { BridgeCoreOptions, BridgeMsg, BridgeResult, ConfirmKind } from './types';

const fsp = fs.promises;

/** 뺀 항목 수 — 없으면 필드를 싣지 않는다. */
const skippedField = (skipped: number): { skipped?: number } => (skipped > 0 ? { skipped } : {});

/** 도착해서 아직 끝나지 않은 요청 — 확인 창이 떠 있는 사이 작업이 끝나거나 연결이 끊기면 cancelled 가 선다. */
interface PendingExec { readonly taskId: string | undefined; cancelled: boolean }

/** 확인 관문의 결과 — allowed: 사용자에게 물어 허용받았다, unasked: 묻지 않고 지나갔다(일괄·자동 승인), denied: 거부. */
type ExecGate = 'allowed' | 'unasked' | 'denied';

/** 명령을 감쌀 때 거절 상태면 던진다 — 허락을 기다리는 사이 다른 명령이 git 자리를 바꿔 거절이 선 경우(Linux). */
class ExecRefusedError extends Error {}

export class BridgeCore {
    readonly folderRoot: string;
    /**
     * exec 프로파일 **텍스트** — 파일로 쓰지 않고 `sandbox-exec -p` 로 넘긴다(리뷰 F1: 파일은 샌드박스 안 자식이 덮어쓸 수 있었다).
     * 코어마다 자기 텍스트를 들고 있어 여러 연결 폴더가 서로의 경계를 바꾸지 않는다.
     */
    private sandboxProfile: string | null = null;
    /** 확인 없이 뜨는 자식(worktree git·tsc·py_compile·pytest 탐지)용 도구 프로파일 텍스트 — exec 프로파일 + 네트워크 차단(설계 D-1). */
    private toolProfile: string | null = null;
    /** 도구 프로파일이 홈에서 읽기를 여는 범위 — 프로파일을 만들 때 쓴 값(진단 실행 전 훑기, 설계 2026-11-16 D-22). */
    private toolReach: ReadScope | null = null;
    /** 연결 때 믿기로 한 git 디렉터리(git-trust.ts) — 없으면 git 없음(쓰기 허용 줄 없음, worktree 거절). */
    private git: GitPaths | null = null;
    /** 금지 줄·파일 kind 가드를 걸 git 디렉터리 — 믿는 git 과 연결 폴더의 `.git`(디렉터리, 또는 폴더 안을 가리키는 gitfile·심링크의 대상)(리뷰 F2·N2). */
    private protect: GitPaths[] = [];
    /** 파일 도구가 다루지 않는 자리(closed.ts) — 정하지 못했으면 까닭이고, 파일을 다루지 않는다. */
    private closed: Closed | { why: string };
    private execPathCache: string | null = null;
    /** 허용한 명령의 전용 도구 캐시(exec-cache.ts) — 샌드박스가 꺼졌으면 없다(홈 캐시를 그대로 쓴다). */
    private cacheDir: string | null = null;
    /** Linux 에서 exec 를 가두는 bwrap(linux-sandbox.ts) — 연결할 때 실제로 띄워 본 것. 없으면 확인 창이 그렇게 알리고 가두지 않은 채 돈다. */
    private bwrap: string | null = null;
    /** 연결할 때 본 것(Linux) — 명령마다 덮을 자리를 정하고, 지키지 못하는 자리가 바뀌었는지 견준다. */
    private seen: Seen = Seen.none();
    /** exec 를 묻지 않고 거절하는 까닭(Linux) — 가둘 수 있는 PC 인데 이 폴더에서만 샌드박스가 뜨지 않거나, 지키던 자리가 연결한 뒤 바뀌었다. */
    private execBlocked: string | null = null;
    /** 시간이 모자라 아직 모르는 것(Linux) — 다음 exec 앞에서 다시 본다. */
    private execLate = false;
    /** 이 PC 에 깔린 bwrap(Linux) — late 를 다시 볼 때 쓴다. */
    private linuxFound: string | null = null;
    /** 처음 정할 때의 연결 폴더·git 자리·전용 캐시(Linux) — seen 과 짝이다. 다시 붙을 때 새로 재면 앞 명령이 바꾼 것이 들어온다. */
    private linuxSpec: LinuxSandboxSpec | null = null;
    /** 오래된 전용 캐시를 이번 연결에서 치웠는가 — 첫 exec 때 한 번 뒤에서 치운다. */
    private cachePruned = false;
    /** Linux 샌드박스 기준을 코어가 사는 동안 한 번 정했는가 — 소켓이 저절로 다시 붙어 prepare 가 다시 불려도 거절·seen 을 잇는다(KeptSandbox). 새 코어면 다시 잡는다. */
    private settled = false;
    /** 명령을 한 번이라도 돌렸는가(Linux) — 그 뒤의 늦음은 정한 것으로 친다. */
    private ran = false;
    private readonly autoApproveTasks = new Set<string>();
    private readonly pendingExecs = new Set<PendingExec>();

    /** 로컬 브라우저 — 호스트가 전용 프로필을 줬을 때만. 여러 연결 폴더가 같은 프로필이면 같은 브라우저를 공유한다. */
    private readonly browser: LocalBrowser | null;

    constructor(private readonly opts: BridgeCoreOptions) {
        // 디스크의 실제 표기로 — 대소문자가 다른 연결 경로도 git 이 답한 경로와 맞는다(리뷰 F6).
        this.folderRoot = fs.realpathSync.native(opts.folder);
        this.closed = this.findClosed();
        this.browser = opts.browserProfileDir && findChrome() ? LocalBrowser.forProfile(opts.browserProfileDir) : null;
    }

    /** 서버에 알리는 능력 목록 — 브라우저는 전용 프로필과 Chrome 이 있을 때만 넣는다. */
    capabilities(): string[] {
        const base = [...BRIDGE_KINDS, WORKTREE_KEEP_IGNORED_CAPABILITY];
        return this.browser ? [...base, BROWSER_KIND, BROWSER_UPLOAD_CAPABILITY] : base;
    }

    /** 브라우저 제어권 — 사용자가 넘겨받은 동안 에이전트의 브라우저 요청은 실행하지 않는다. */
    setBrowserUserControl(on: boolean): void { this.browser?.setUserControl(on); }
    get browserUserControl(): boolean { return this.browser?.isUserControl ?? false; }
    /** 실행 중인 브라우저 요청을 멈춘다(즉시 중지). */
    stopBrowser(): void { this.browser?.requestStop(); }

    /**
     * 연결(폴더 확정) 시 1회 준비 — git 디렉터리 신뢰 판정 + 샌드박스 프로파일 텍스트 두 개(exec·도구) + PATH 캐시 리셋.
     * 폴더가 바뀌면 mise 프로젝트 버전·샌드박스 스코프도 바뀐다. git 판정은 샌드박스가 꺼져도 한다(worktree 대조·파일 kind 가드).
     * `sandboxProfileDir` 옵션은 더 쓰지 않는다(호스트 호출부를 깨지 않게 남겨 둔다).
     */
    prepare(): void {
        this.execPathCache = null;
        this.closed = this.findClosed();
        const found = detectGitTop(this.folderRoot);
        this.git = found?.git ?? null;
        this.protect = protectedGitDirs(this.git, this.folderRoot);
        // 이미 정했어도 부른다 — 모으는 폴더를 지웠으면 다시 만든다.
        this.cacheDir = SANDBOX_ENABLED || LINUX_SANDBOX_REQUESTED ? locateExecCache(os.homedir(), this.folderRoot) : null;
        this.cachePruned = false;
        if (LINUX_SANDBOX_REQUESTED && this.cacheDir) this.lookLinux(this.cacheDir);
        // 도구 프로파일 홈 읽기 입력(설계 2026-11-16 D-18·D-19·§8 M2) — git 설정 탐지는 믿는 git 이 있을 때만.
        const built = SANDBOX_ENABLED ? buildSandboxProfiles(this.folderRoot, this.git, this.protect, {
            top: found?.top ?? null,
            envDirs: miseEnvDirs(process.env),
            gitConfig: this.git ? gitConfigReads(this.folderRoot, os.homedir()) : [],
        }, os.homedir(), this.cacheDir ?? undefined) : null;
        this.sandboxProfile = built?.exec ?? null;
        this.toolProfile = built?.tool ?? null;
        this.toolReach = built?.scope ?? null;
    }

    private findClosed(): Closed | { why: string } {
        try { return Closed.find(os.homedir(), this.folderRoot); } catch (e) { return { why: e instanceof Error ? e.message : String(e) }; }
    }

    /** 닫힌 자리 — 정하지 못했으면 던진다(명령처럼 거절한다). */
    private get places(): Closed {
        if (this.closed instanceof Closed) return this.closed;
        throw new Error(`${CLOSED_UNKNOWN_ERROR}${this.closed.why}`);
    }

    /** 파일 kind 가드 — 연결 폴더 루트의 `.git` 은 준비 전에도·없어도 이름으로 지킨다(리뷰 N1). */
    private get gitGuard(): GitGuard {
        return { root: this.folderRoot, dirs: this.protect };
    }

    private fileScope(base: string): FileScope { return { root: this.folderRoot, base, closed: this.places }; }

    /** 폴더 안이고 닫힌 자리가 아닌 경로 — abs 는 심링크를 풀지 않은 채, real 은 푼 것(풀지 못하면 abs). */
    private async openFrom(base: string, rel: string | undefined): Promise<{ abs: string; real: string }> {
        const abs = await safeFromAsync(base, rel);
        const real = await fsp.realpath(abs).catch(() => abs);
        this.places.check(real, rel);
        return { abs, real };
    }

    /** 확인 없이 뜨는 자식을 감쌀 도구 프로파일 — 샌드박스 꺼짐이면 undefined, 켜졌는데 없으면 null(fail-closed). */
    private toolSandbox(): string | null | undefined {
        return SANDBOX_ENABLED ? this.toolProfile : undefined;
    }

    /** exec·도구 자식의 PATH — 연결마다 한 번 계산한다. */
    private execPath(): string {
        return this.execPathCache ??= SANDBOX_ENABLED ? resolveExecPath(this.folderRoot, this.toolProfile) : unsandboxedExecPath();
    }

    /** 샌드박스 없이 띄우는 도구 자식의 확인 관문 — exec 와 같은 확인·거부·만료 규칙(tool-gate.ts). */
    private toolGate(title: string, m: BridgeMsg, pending: PendingExec, base: string): ToolGate {
        return async (commands) => {
            const refused = await this.approve(toolConfirmText(title, commands), m, pending, base, 'tool');
            if (refused) throw new ToolRefusedError(refused);
        };
    }

    /**
     * 도구 실행 — 프로파일이 없어 자식을 띄우지 않았거나 감싼 실행 파일을 띄우지 못했으면(71, 설계 D-8) 126 으로, 사용자가
     * 거부했거나 그 사이 만료·취소됐으면 그 응답으로 답하고 null.
     */
    private async toolSandboxed<T>(done: (r: BridgeResult) => void, fn: () => Promise<T>): Promise<T | null> {
        try {
            return await fn();
        } catch (e) {
            if (e instanceof ToolRefusedError) { done(e.result); return null; }
            if (!(e instanceof SandboxProfileMissingError || e instanceof SandboxSpawnError)) throw e;
            done({ ok: false, error: e.message, exitCode: 126 });
            return null;
        }
    }

    /** 다 지키지 못하는 것이 있으면 사용자에게 알릴 글 — 연결할 때 본 것이고, 새로 살피지는 않는다. */
    notice(): string | null { return this.closed instanceof Closed ? this.closed.missed : null; }

    /** 일괄 승인 중인 작업 수 — 호스트 UI(메뉴 등) 표시용. */
    /** 이 PC 에서 exec 를 bubblewrap 으로 가두는가(Linux, 연결 뒤에 안다). */
    usesBwrap(): boolean { return this.bwrap !== null; }
    autoApprovedCount(): number { return this.autoApproveTasks.size; }

    /** 일괄 승인 전체 회수 — 연결 해제·사용자 명시 해제 시 호출. */
    clearAutoApprove(): void {
        this.autoApproveTasks.clear();
        this.opts.onAutoApproveChange?.();
    }

    /**
     * 아직 실행하지 않은 요청을 모두 취소한다 — 연결이 끊기면 서버는 기다리던 요청을 전부 포기한다(connection.ts 가 부른다).
     * 떠 있는 확인 창은 닫지 않는다. 나중에 허용해도 실행하지 않는다.
     */
    cancelPendingExecs(): void {
        for (const p of this.pendingExecs) p.cancelled = true;
    }

    /** exec 실행 전 사용자 확인(비우회). 'all' 선택은 그 작업 동안만 유효. */
    private async confirmExec(command: string, pending: PendingExec, base: string, kind: ConfirmKind): Promise<ExecGate> {
        // 업로드는 언제나 따로 묻는다 — 셸 명령에 준 일괄 승인이 파일을 웹사이트에 올리는 허락은 아니다.
        const taskId = kind === 'upload' ? undefined : pending.taskId;
        // 테스트 훅(개발/E2E 전용): 확인 없이 자동 승인 (다른 OMK_BRIDGE_* 훅과 동일 계열).
        if (this.opts.autoApproveAll || process.env.OMK_BRIDGE_AUTO_APPROVE === '1') return 'unasked';
        if (taskId && this.autoApproveTasks.has(taskId)) return 'unasked';
        // 확인 창엔 유효 실행 폴더(base)를 보여준다 — 어느 폴더에서 도는지 투명하게.
        const ans = await this.opts.confirm(command, taskId, base, kind, kind === 'upload' || SANDBOX_ENABLED || (kind === 'exec' && this.bwrap !== null));
        // 일괄 승인은 exec 샌드박스가 실제로 켜져 있을 때만 받는다(아래 ③ 과 같은 SANDBOX_ENABLED) — 꺼져 있으면(Linux·Windows,
        // OMK_BRIDGE_SANDBOX=0 인 macOS) 이번 명령만 허용으로 낮춘다. 다음 명령은 다시 묻는다.
        if (ans === 'all' && !bulkApprovalAllowed(process.platform, SANDBOX_ENABLED)) return 'allowed';
        if (ans === 'all' && taskId) {
            // 기다리는 동안 작업이 끝났거나 연결이 끊겼으면 등록하지 않는다 — 회수(task_end·해제)가 이미 지나가, 같은 작업이 재개되면 묻지 않고 실행된다.
            if (pending.cancelled) return 'allowed';
            this.autoApproveTasks.add(taskId);
            this.opts.onAutoApproveChange?.();
            return 'allowed';
        }
        return ans === 'yes' ? 'allowed' : 'denied';
    }

    /**
     * 띄우기 직전의 확인 — 허용이면 null, 아니면 서버로 돌려줄 응답. 확인 창이 떠 있는 동안 서버가 이 요청을 포기했을 수 있다: 작업이
     * 끝났거나 연결이 끊겼는지, 도착 때와 같은 만료 조건에 걸리는지 보고 그렇다면 허용해도 실행하지 않는다. 만료만 됐으면 'all' 의
     * 일괄 승인은 남는다(이 명령이 아니라 그 작업에 준 허락이다).
     */
    private async approve(command: string, m: BridgeMsg, pending: PendingExec, base: string, kind: ConfirmKind): Promise<BridgeResult | null> {
        const gate = await this.confirmExec(command, pending, base, kind);
        if (gate === 'denied') return { ok: false, error: kind === 'upload' ? '사용자가 파일 업로드를 거부했습니다' : '사용자가 명령 실행을 거부했습니다', exitCode: 126 };
        const abandoned = pending.cancelled ? abandonedResult() : expiredResult(m);
        if (abandoned && gate === 'allowed') this.opts.onExecAbandoned?.(abandoned.error); // 방금 허용한 사람은 실행된 줄 안다
        return abandoned;
    }

    /**
     * 브라우저가 올릴 파일 — 폴더 안의 올릴 수 있는 파일인지 검사하고, 사이트와 파일을 보이며 사용자에게 묻는다(보안 점검 B-6). 서버가 보낸
     * `approvedUploads` 만 믿으면 서버가 장악됐을 때 폴더의 파일이 아무 사이트로나 나간다. 묻는 동안 파일이 바뀌었으면 올리지 않는다.
     * 돌려주는 것은 `stage` 폴더에 뜬 사본이다 — Chrome 은 나중에 경로로 다시 열기 때문이다(F-5).
     */
    private async approvedUploadFiles(files: unknown, host: string | null, stage: () => Promise<string>, m: BridgeMsg, pending: PendingExec, base: string): Promise<string[]> {
        const paths = await resolveUploadFiles(base, files, this.places);
        const refused = await this.approve(uploadConfirmText(host, paths), m, pending, base, 'upload');
        if (refused) throw new Error(refused.error);
        const now = await resolveUploadFiles(base, files, this.places);
        if (now.some((p, i) => p !== paths[i])) throw new Error(UPLOAD_FILES_CHANGED_ERROR);
        return copyUploads(await stage(), paths);
    }

    /**
     * 파일 kind FS 처리 타임아웃 가드 — OS 가 FS 호출을 무기한 블록하면(외장 볼륨 TCC
     * 권한 미결 실사례: readdir 가 open 에서 영구 대기 → sync 시절엔 이벤트 루프가 굶어
     * pong 이 끊기고 이 헬퍼의 **모든 루트 연결**이 하트비트로 강제 종료됐다) 요청을
     * 오류로 해소한다. FS 호출은 전부 async(fsp)라 블록돼도 threadpool 에서 대기할 뿐
     * 이벤트 루프·다른 루트는 살아 있다. 블록된 호출 자체는 취소 불가(스레드 점유 잔존).
     */
    private async timedFs<T>(label: string, fn: () => Promise<T>): Promise<T> {
        let timer: NodeJS.Timeout | undefined;
        try {
            return await Promise.race([
                fn(),
                new Promise<never>((_, reject) => {
                    timer = setTimeout(() => reject(new Error(
                        `${label} 시간 초과 (${Math.round(FS_OP_TIMEOUT_MS / 1000)}s) — 폴더 접근이 차단됐을 수 있습니다(디스크 접근 권한 확인)`,
                    )), FS_OP_TIMEOUT_MS);
                }),
            ]);
        } finally { clearTimeout(timer); }
    }

    /**
     * 폴더 선택(folder 필드) base 해석 — 루트 기준 상대경로를 스코프 재검증 후 실행 base 로 쓴다.
     * 서버는 디바이스가 folders 로 보고한 값만 에코하지만, 여기서 다시 스코프를 강제한다(2중 방어).
     */
    private async resolveBase(m: BridgeMsg): Promise<string> {
        // 연결 폴더 자신이 심링크로 바뀌었으면 어느 kind 도 처리하지 않는다. 없어졌거나 읽지 못하면 그 요청의 오류로 드러난다.
        // task_end 는 폴더를 쓰지 않는다 — 일괄 승인 회수가 막히지 않게 지나간다.
        const now = await fsp.realpath(this.folderRoot).catch(() => this.folderRoot);
        if (now !== this.folderRoot && m.kind !== 'task_end') throw new Error(FOLDER_MOVED_ERROR);
        if (!m.folder) return this.folderRoot;
        const base = await safeFromAsync(this.folderRoot, m.folder);
        const st = await fsp.stat(base).catch(() => null);
        if (!st || !st.isDirectory()) throw new Error(`실행 폴더가 존재하지 않습니다: ${m.folder}`);
        return base;
    }

    /** 하위 파일 전부 — 자격증명 이름과 닫힌 자리는 code_nav 처럼 빼고 `skipped` 에 센다(보안 점검 B-5). */
    private async walk(dir: string, base: string, out: { entries: string[]; skipped: number }): Promise<{ entries: string[]; skipped: number }> {
        for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
            const p = path.join(dir, e.name);
            if (e.isSymbolicLink()) continue; // 심링크는 나열하지 않음
            if (isReadRestricted(e.name) || this.places.has(p)) { out.skipped++; continue; }
            if (e.isDirectory()) await this.walk(p, base, out); else out.entries.push(path.relative(base, p));
            if (out.entries.length >= LIST_ALL_MAX) return out;
        }
        return out;
    }

    async handleExec(m: BridgeMsg, done: (r: BridgeResult) => void): Promise<void> {
        const pending: PendingExec = { taskId: m.taskId, cancelled: false };
        this.pendingExecs.add(pending);
        try { await this.dispatch(m, done, pending); } finally { this.pendingExecs.delete(pending); }
    }

    /**
     * Linux 샌드박스를 정한다 — 코어가 사는 동안 한 번이다(KeptSandbox). 소켓이 저절로 다시 붙어 prepare 가 다시 불려도 거절·seen·spec 을 잇고, 새 코어면
     * 다시 잡는다. 늦었으면 처음에 본 것을 두고 다시 본다. 가두지 못하는 PC(bwrap·거절 모두 없음)는 정하지 않고 연결할 때마다 새로 본다.
     */
    private lookLinux(cache: string): void {
        if (!this.settled) {
            let r: { bin: string | null; blocked: string | null; late: boolean };
            if (this.execLate && this.linuxFound && this.linuxSpec) r = recheckLinuxSandbox(this.linuxFound, this.linuxSpec, this.seen);
            else {
                const home = os.homedir();
                this.linuxSpec = { root: this.folderRoot, protect: this.protect, home: realOrNull(home) ?? home, cache };
                const first = findLinuxSandbox(this.linuxSpec);
                this.linuxFound = first.found;
                this.seen = first.seen;
                r = first;
            }
            this.bwrap = r.bin;
            this.execBlocked = r.blocked;
            this.execLate = r.late && !this.ran; // 명령을 돌린 뒤의 늦음은 정한 것으로 친다
            this.settled = !this.execLate && !(this.bwrap === null && this.execBlocked === null);
        }
        // 가두지 못하면 전용 캐시도 쓰지 않는다(늦음은 다시 보므로 둔다).
        this.cacheDir = this.bwrap || this.execLate ? this.linuxSpec?.cache ?? null : null;
    }

    /** 한 번 바뀌었으면 되돌아와도 다시 연결할 때까지 거절한다. 늦음은 다음 명령 앞에서 다시 본다. */
    private execRefusal(): string | null {
        if (this.execLate && this.cacheDir) this.lookLinux(this.cacheDir);
        return this.execBlocked ??= this.seen.changed();
    }

    /** exec 로 띄울 것 — 이 PC 의 샌드박스로 감싼 채. 샌드박스가 없으면 셸 그대로(Windows 는 cmd.exe, 그 밖은 bash — platform.ts). */
    private execCommand(command: string, base: string): { file: string; args: string[] } {
        if (SANDBOX_ENABLED) return wrapInSandbox('/bin/bash', ['-c', command], this.sandboxProfile);
        const sh = shellInvocation(command);
        if (!this.bwrap || !this.linuxSpec) return sh;
        const blocked = this.execRefusal(); if (blocked) throw new ExecRefusedError(blocked); // 기다리는 사이 바뀌었거나 거절이 섰으면 허락됐어도 실행하지 않는다
        const secret = this.seen.lookAgain(this.linuxSpec); if (secret) throw new ExecRefusedError(secret);
        return { file: this.bwrap, args: [...bwrapArgs(this.linuxSpec, this.seen, base), sh.file, ...sh.args] };
    }

    /** 전용 캐시를 갖추고, 이번 연결의 첫 exec 이면 오래된 것을 뒤에서 치운다(못 치우면 다음 연결이 다시 한다). */
    private async readyCache(dir: string): Promise<void> {
        await readyExecCache(os.homedir(), dir).catch(() => undefined);
        if (this.cachePruned) return;
        this.cachePruned = true;
        void pruneExecCaches(dir).catch(() => undefined);
    }

    private async dispatch(m: BridgeMsg, done: (r: BridgeResult) => void, pending: PendingExec): Promise<void> {
        // 폴더 선택(folder 필드) — 유효 base 를 먼저 확정. 미지정은 연결 루트(현행 동작).
        const base = await this.timedFs('실행 폴더 확인', () => this.resolveBase(m));
        switch (m.kind) {
            case 'exec': {
                // ⓪ 실행할 명령이 없으면(JS 거짓 값) 확인 창 앞에서 거절. 지난 뒤로는 차단·확인·실행이 같은 글자 하나를 쓴다.
                if (!m.command) { done({ ok: false, error: EXEC_NO_COMMAND_ERROR, exitCode: 126 }); return; }
                const command = String(m.command);
                // ① 명백히 위험한 패턴은 확인 없이 즉시 거부 (guardrail).
                const denied = matchDenylist(command);
                if (denied) { done({ ok: false, error: `위험 명령으로 차단됨: ${denied}`, exitCode: 126 }); return; }
                const blocked = this.execRefusal();
                if (blocked) { done({ ok: false, error: blocked, exitCode: 126 }); return; }
                // 전용 캐시는 묻기 전에 갖춘다(허용과 실행 사이에 기다림을 두지 않는다). 못 갖춰도 명령은 돈다 — 그 캐시를 쓰는 도구만 실패한다.
                if (this.cacheDir) await this.readyCache(this.cacheDir);
                // ② 나머지는 실행 전 사용자 확인 (비우회). 같은 작업 안에서는 사용자가 일괄 승인할 수 있다.
                const refused = await this.approve(command, m, pending, base, 'exec');
                if (refused) { done(refused); return; }
                // ③ OS 샌드박스로 감싸 실행 — 폴더 밖 쓰기·비밀 읽기를 커널이 차단한다.
                //    프로파일 준비 실패 시 fail-closed(비격리 실행 거부). 해제는 OMK_BRIDGE_SANDBOX=0.
                if (SANDBOX_ENABLED && !this.sandboxProfile) {
                    done({ ok: false, error: SANDBOX_PROFILE_MISSING_ERROR, exitCode: 126 });
                    return;
                }
                // 시간 초과·출력 상한 때 Node 는 직접 자식만 끝낸다(손자는 남는다). Rust 는 그룹째 끝낸다 — 결과는 같고 부수 효과만 다르다(conformance README).
                const opts = {
                    cwd: base, timeout: EXEC_TIMEOUT_MS, maxBuffer: MAX_BUFFER, encoding: 'utf8' as const,
                    // allowlist(exec-env) — 비밀 상속 차단
                    env: { ...buildExecEnv(process.env, this.execPath()), ...(this.cacheDir ? execCacheEnv(this.cacheDir) : {}) },
                };
                const cb = (err: import('child_process').ExecFileException | null, stdout: string, stderr: string): void => {
                    const exitCode = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
                    // 코어가 끊었으면 사유를 stderr 끝에 붙이고 표식을 싣는다(설계 2026-11-16 D1·§8 F2) — 상한을 먼저 본다(상한도 killed).
                    // 직접 자식이 코드로 끝난 시간 초과는 붙이지 않는다(Rust `TimedOut{exited:Some}` 과 같다). stderr 는 상한 + 문구 길이까지
                    // 커질 수 있다. 서버가 stderr 를 앞에서 자르면 문구는 잘려도 표식(`TIMEOUT`·`TRUNCATED`)은 남는다.
                    const stop = (err?.code as unknown) === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'overflow' as const
                        : err?.killed === true && typeof err.code !== 'number' ? 'timeout' as const : null;
                    let errText = String(stderr);
                    // 이 명령이 git 자리를 바꿨으면 바로 알린다 — 다음 명령이 없을 수도 있다.
                    const changed = this.execRefusal();
                    for (const more of [stop && execStopNotice(stop, EXEC_TIMEOUT_MS), changed && `${changed}\n`]) {
                        if (more) errText += (errText !== '' && !errText.endsWith('\n') ? '\n' : '') + more;
                    }
                    done({
                        ok: true, stdout: String(stdout), stderr: errText, exitCode,
                        ...(stop === 'timeout' ? { timedOut: true } : {}), ...(stop === 'overflow' ? { truncated: true } : {}),
                    });
                };
                let child: { file: string; args: string[] };
                try { child = this.execCommand(command, base); }
                catch (e) { if (e instanceof ExecRefusedError) { done({ ok: false, error: e.message, exitCode: 126 }); return; } throw e; }
                this.ran = true; // 명령을 실제로 띄운다(Linux 의 늦음 판정에 쓴다)
                execFile(child.file, child.args, { ...opts, windowsVerbatimArguments: process.platform === 'win32' }, cb);
                return;
            }
            case 'read': {
                const content = await this.timedFs('read', () => readScoped(this.fileScope(base), m.path));
                done({ ok: true, content }); return;
            }
            case 'write': {
                await this.timedFs('write', () => writeScoped(this.fileScope(base), m.path, Buffer.from(m.contentB64 || '', 'base64'), this.gitGuard, true));
                done({ ok: true }); return;
            }
            case 'list': {
                // 디렉토리는 '/' 접미사 — 모델이 폴더를 파일로 오인해 read 하다 EISDIR 로
                // 실패하고 하위 파일에 못 닿는 문제 방지 (샌드박스 실행기와 동일 규약).
                const { found, real } = await this.timedFs('list', async () => {
                    const at = await this.openFrom(base, m.path);
                    return { real: at.real, found: await fsp.readdir(at.real, { withFileTypes: true }) };
                });
                // 자격증명 이름과 닫힌 자리는 code_nav 처럼 빼고 센다 — 뺀 것이 있으면 수를 알린다(추가 전용 필드).
                const shown = found.filter((e) => !isReadRestricted(e.name) && !this.places.has(path.join(real, e.name)));
                done({ ok: true, entries: shown.map((e) => (e.isDirectory() ? `${e.name}/` : e.name)), ...skippedField(found.length - shown.length) }); return;
            }
            case 'listAll': {
                const { entries, skipped } = await this.timedFs('listAll', async () => {
                    const { real } = await this.openFrom(base, undefined);
                    return this.walk(real, real, { entries: [], skipped: 0 });
                });
                done({ ok: true, entries, ...skippedField(skipped) }); return;
            }
            case 'delete': {
                await this.timedFs('delete', () => deleteScoped(this.fileScope(base), m.path, this.gitGuard));
                done({ ok: true }); return;
            }
            case 'folders': {
                // 하위 폴더 온디맨드 열거(폴더 선택) — path 는 루트 기준, 숨김·심링크 제외,
                // 결과는 루트 기준 상대경로(서버가 세션 캐시에 병합해 folder 검증 근거로 쓴다).
                const r = await this.timedFs('folders', async () => {
                    const { abs: dirAbs, real } = await this.openFrom(this.folderRoot, m.path);
                    const entries: string[] = [];
                    let truncated = false;
                    for (const e of await fsp.readdir(real, { withFileTypes: true })) {
                        if (!e.isDirectory() || e.name.startsWith('.') || this.places.has(path.join(real, e.name))) continue;
                        if (entries.length >= FOLDERS_MAX_ENTRIES) { truncated = true; break; }
                        entries.push(path.relative(this.folderRoot, path.join(dirAbs, e.name)).split(path.sep).join('/'));
                    }
                    return { entries, truncated };
                });
                done({ ok: true, ...r }); return;
            }
            case 'lsp_diagnostics': {
                // 실행 파일·인자는 코어가 고정 조립하고(모델/서버 입력이 명령줄에 들어가지 않음) 경로는 safe() 로 스코프를 확정한 뒤 넘긴다.
                // tsc·python3 는 폴더의 코드를 실행할 수 있어 도구 프로파일(exec 프로파일 + 네트워크 차단) 안에서 돈다(없으면 fail-closed).
                // 샌드박스가 꺼진 기기에서는 가둘 것이 없으므로 띄우기 직전 사용자 확인을 거친다(tool-gate.ts).
                const rel = Array.isArray(m.paths) ? m.paths.slice(0, DIAG_MAX_TOTAL) : [];
                const abs: string[] = [];
                for (const p of rel) abs.push((await this.openFrom(base, p)).abs);
                const r = await this.toolSandboxed(done, () => collectDiagnostics(
                    base, abs, this.execPath(), this.toolSandbox(), SANDBOX_ENABLED ? this.toolReach : null, this.toolGate(DIAG_CONFIRM_TITLE, m, pending, base)));
                if (r) done({ ok: true, ...r });
                return;
            }
            case 'test_runner': {
                // 테스트 러너 탐지 — 서버 문자열을 실행하지 않는다(test-runner.ts).
                // 탐지된 테스트의 실행은 exec 로 따로 오고 사용자 확인을 거친다.
                // pytest 탐지의 python3 도 lsp_diagnostics 와 같은 도구 프로파일 안에서(샌드박스가 꺼졌으면 확인을 거쳐) 돈다.
                const { abs: dirAbs } = await this.openFrom(base, m.path || '.');
                const testRunner = await this.toolSandboxed(done, () => detectTestRunner(
                    dirAbs, this.execPath(), this.toolSandbox(), this.toolGate(TEST_RUNNER_CONFIRM_TITLE, m, pending, base)));
                if (testRunner) done({ ok: true, testRunner });
                return;
            }
            case 'code_nav': {
                // 읽기 전용 코드 탐색(grep_code·repo_map) — lsp_diagnostics 와 같은 이유로
                // confirmExec 대상이 아니다: 셸을 거치지 않고(외부 실행 파일 없음) 경로는
                // safe() 로 스코프를 확정하며, 폭주는 code-nav.ts 의 캡이 막는다.
                const startAbs = await safeFromAsync(base, m.path);
                const codeNav = await this.timedFs('code_nav', () => runCodeNav(base, startAbs, m, this.places));
                done({ ok: true, codeNav }); return;
            }
            case 'browser': {
                // 로컬 브라우저(P2) — 사이트 정책 판정·제어권·중지는 LocalBrowser 가 맡는다. 스크린샷·다운로드는 실행 폴더 안에만 쓴다.
                if (!this.browser) { done({ ok: false, error: '이 디바이스는 브라우저를 쓸 수 없습니다(전용 프로필 미설정 또는 Chrome 없음)' }); return; }
                const closed = this.places;
                const r = await this.browser.run(
                    { actions: m.actions, sitePolicy: m.sitePolicy, approvedHosts: m.approvedHosts, approvedUploads: m.approvedUploads },
                    {
                        ...(m.taskId ? { taskId: m.taskId } : {}),
                        // 폴더 안 심링크로 .git/config 를 가리켜 두면 덮어쓰므로 write 와 같은 git 가드를 지난다(리뷰 F7).
                        saveFile: (name, data) => writeScoped(this.fileScope(base), name, data, this.gitGuard, false),
                        // 다운로드도 같은 가드 — Chrome 은 폴더 밖 대기 폴더에 guid 이름으로 받고, 완료 뒤 이 함수가 이름을 판정해 옮긴다(덮어쓰지 않는다).
                        placeDownload: (name, staged) => placeDownload(base, this.gitGuard, closed, name, staged),
                        // 업로드는 실행 폴더 안의 파일만(폴더 밖·숨김·크기·개수 거절), 그리고 사용자가 이 기기에서 허용한 것만
                        resolveUploadFiles: (files, host, stage) => this.approvedUploadFiles(files, host, stage, m, pending, base),
                    },
                );
                // 결과는 서버 샌드박스 러너와 같은 JSON 을 stdout 에 싣는다 — 서버의 browser 도구가 그대로 읽는다.
                // 넘겨받은 상태라 실행하지 않았으면 결과에 표식을 싣는다 — 서버는 이 호출을 오류로 돌려주지 않고 작업을 주차한다.
                // 정책으로 막았으면 그 표식을 결과 맨 위에도 싣는다 — 서버가 stdout 을 풀지 않고 감사 기록을 남긴다(추가 전용).
                done({
                    ok: true, stdout: JSON.stringify(r), exitCode: r.ok ? 0 : 1,
                    ...(r.userControl ? { userControl: true } : {}), ...(r.policyBlock ? { policyBlock: r.policyBlock } : {}),
                }); return;
            }
            case 'worktree':
                // git 은 도구 프로파일 안에서 돈다 — 프로파일이 없으면 띄우지 않고 도구와 같은 126 으로 거절한다.
                await this.toolSandboxed(done, () => handleWorktree(m, done, base, { root: this.folderRoot, git: this.git, profile: this.toolSandbox() }));
                return;
            case 'task_end':
                this.opts.onTaskEnd?.(m.taskId); // 호스트 정리(데스크톱=브라우저 패널 닫기)
                // 일괄 승인은 그 작업에만 유효 — 종료 즉시 회수한다.
                if (m.taskId && this.autoApproveTasks.delete(m.taskId)) this.opts.onAutoApproveChange?.();
                if (m.taskId) for (const p of this.pendingExecs) if (p.taskId === m.taskId) p.cancelled = true;
                void this.browser?.closeTask(m.taskId); // 이 작업의 브라우저 탭을 닫는다(로그인 정보는 프로필에 남는다)
                done({ ok: true }); return;
            default: done({ ok: false, error: `지원하지 않는 kind: ${m.kind}` });
        }
    }
}
