/**
 * Task Sandbox docker CLI 조립·실행 — sandbox.ts 에서 분리 (max-lines 가드).
 * 컨테이너 이름 안전화·docker run/exec 인자 조립(PURE)·자식 프로세스 실행(runProcess).
 *
 * @module services/task-sandbox/sandbox-docker-cli
 */
import { spawn } from 'child_process';
import { cappedUtf8Text } from '../../utils/capped-utf8-text';
import { randomUUID } from 'crypto';
import { browserDestGuardEnv, type TaskSandboxConfig } from '../../config/task-sandbox';
import { BROWSER_RUN } from '../../config/agent-task-browser-web';
import type { ExecResult } from './executor';
import { SANDBOX_WORKSPACE_DIR } from './workspace-path';
import { tapOutput } from './live-terminal';
import { ATOMIC_WRITE_TMP_PREFIX } from './sandbox-host-write'; // 셸 문자열에 그대로 들어간다 — 따옴표·$ 없는 리터럴만

const WORKSPACE = SANDBOX_WORKSPACE_DIR;

/** docker 식별자 안전화. */
export function sanitizeId(id: string): string {
    return id.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64) || 'unknown';
}

/**
 * 컨테이너 안의 모든 git(에이전트의 bash·스크립트)이 소유자 검사를 건너뛴다. bind mount 의 소유자는 컨테이너 사용자와
 * 다르게 보일 수 있고, Colima(virtiofs)에서는 같은 폴더가 1000 이었다가 0 으로 바뀌어 커밋이 되던 저장소가
 * `dubious ownership` 으로 거절된다(2026-12-02 실측). 컨테이너에는 작업 하나·사용자 하나뿐이라 지킬 다른 사용자가 없다.
 * 하위 폴더의 복제본·worktree 도 같아 경로를 가리지 않는다. 루트가 읽기 전용이라 설정 파일 대신 환경변수로 준다.
 */
const GIT_SAFE_DIRECTORY_ENV = ['GIT_CONFIG_COUNT=1', 'GIT_CONFIG_KEY_0=safe.directory', 'GIT_CONFIG_VALUE_0=*'] as const;

/**
 * PURE: 영속 컨테이너 `docker run` 인자 조립 (유닛테스트 대상).
 * mcp/sandbox-docker buildDockerArgs 보안 플래그를 영속(-d + tail) 형태로 미러.
 */
export function buildRunArgs(
    containerName: string,
    hostWorkdir: string,
    cfg: TaskSandboxConfig,
): string[] {
    // restricted(allowlist egress)는 메인 샌드박스에 대한 enforcement 가 미구현 —
    // bridge 로 열면 무제한 egress 가 되므로 구현 전까지 none 으로 fail-safe 매핑한다.
    // (browser 도구는 별도 일회성 컨테이너 + egress proxy 로 네트워크를 얻는다.)
    const net = 'none';
    const a: string[] = ['run', '-d', '--init', '--name', containerName];
    a.push('--network', net);
    a.push('--cap-drop', 'ALL', '--security-opt', 'no-new-privileges');
    a.push('--pids-limit', String(cfg.pidsLimit), '--memory', cfg.memory, '--memory-swap', cfg.memory, '--cpus', cfg.cpus);
    a.push('--user', cfg.user);
    a.push('--read-only', '--tmpfs', '/tmp:rw,exec', '--tmpfs', '/run:rw');
    a.push('-v', `${hostWorkdir}:${WORKSPACE}:rw`);
    a.push('-w', WORKSPACE);
    for (const kv of GIT_SAFE_DIRECTORY_ENV) a.push('-e', kv);
    a.push(cfg.image, 'tail', '-f', '/dev/null');
    return a;
}

/**
 * PURE: 브라우저 전용 일회성 컨테이너 `docker run --rm` 인자 (유닛테스트 대상).
 * 메인 샌드박스(network none)와 분리 — browser 만 browserNetwork(기본 bridge)에서 실행해
 * bash/python 의 인터넷 미접근을 보장한다. workspace 는 공유(스크린샷·결과 저장).
 */
export function buildBrowserRunArgs(
    hostWorkdir: string,
    actionsRelPath: string,
    cfg: TaskSandboxConfig,
    proxyUrl?: string,
    /** 시간 초과 때 지울 수 있게 붙이는 이름(browserRunContainerName). */
    containerName?: string,
    /** 러너의 목적지 검사 설정(`KEY=값`). */
    guardEnv: readonly string[] = browserDestGuardEnv(),
): string[] {
    const a: string[] = ['run', '--rm', '--init', ...(containerName ? ['--name', containerName] : [])];
    // egress 프록시 ON: internal 망(인터넷 직접 차단) + 프록시 env. OFF: browserNetwork(bridge).
    a.push('--network', proxyUrl ? cfg.egressNetwork : (cfg.browserNetwork || 'bridge'));
    a.push('--cap-drop', 'ALL', '--security-opt', 'no-new-privileges');
    a.push('--pids-limit', String(cfg.pidsLimit), '--memory', cfg.memory, '--memory-swap', cfg.memory, '--cpus', cfg.cpus);
    a.push('--user', cfg.user);
    a.push('--read-only', '--tmpfs', '/tmp:rw,exec', '--tmpfs', '/run:rw');
    a.push('-v', `${hostWorkdir}:${WORKSPACE}:rw`);
    a.push('-w', WORKSPACE);
    if (proxyUrl) a.push('-e', `BROWSER_PROXY=${proxyUrl}`);
    for (const kv of guardEnv) a.push('-e', kv);
    a.push(cfg.image, 'node', '/opt/browser/browser-runner.mjs', actionsRelPath);
    return a;
}

/** 일회성 브라우저 컨테이너 이름 — 접두 + 작업 id + 호출마다 다른 꼬리(같은 작업의 호출이 겹쳐도 충돌하지 않는다). */
export function browserRunContainerName(taskId: string): string {
    return `${BROWSER_RUN.CONTAINER_PREFIX}${sanitizeId(taskId)}-${randomUUID().slice(0, 8)}`;
}

/**
 * PURE: 컨테이너 안에서 파일을 쓰는 `docker exec` 인자 (유닛테스트 대상). 내용은 stdin 으로 넘긴다.
 * 경로는 셸 문자열에 넣지 않고 위치 인자($1)로 넘긴다 — 공백·메타문자가 있어도 명령으로 해석되지 않는다.
 */
export function buildWriteArgs(containerName: string, containerPath: string, opts: { atomic?: boolean; executable?: boolean } = {}): string[] {
    const exec = opts.executable ? ' && chmod 755 "$1"' : '';
    if (!opts.atomic) {
        return ['exec', '-i', containerName, 'sh', '-c', 'mkdir -p "$(dirname "$1")" && cat > "$1"' + exec, 'sh', containerPath];
    }
    // 원자적 교체(TASK_SANDBOX_ATOMIC_WRITE) — 같은 폴더 임시 파일에 다 쓴 뒤 mv. 기존 파일이 있으면 그 권한 비트를
    // stat 으로 읽어 임시 파일에 chmod 해 실행 비트를 잃지 않는다. 실패하면 임시 파일을 지우고 실패를 돌려준다(호출부가
    // 호스트 쓰기로 넘어간다). ⚠️ `cp -p` 로 권한을 옮기지 말 것 — Colima virtiofs 바인드 마운트에서 cp -p 는 성공(0)을
    // 돌려주면서 사본을 0600 으로 만든다(2026-11-24 staging 실측: 덮어쓴 파일이 0644 → 0600). stat 은 GNU(-c %a)·BSD(-f %Lp)
    // 둘 다 받고(-L: 심링크면 대상 권한), chmod 는 virtiofs 에서도 지켜진다.
    const script = 'd="$(dirname "$1")"; mkdir -p "$d" || exit 1; t="$d/' + ATOMIC_WRITE_TMP_PREFIX + '$(basename "$1").$$"; '
        + 'cat > "$t" && { [ ! -f "$1" ] || chmod "$(stat -L -c %a "$1" 2>/dev/null || stat -L -f %Lp "$1")" "$t"; } '
        + '&& mv -f "$t" "$1" || { rm -f "$t"; exit 1; }' + exec;
    return ['exec', '-i', containerName, 'sh', '-c', script, 'sh', containerPath];
}

/** exec 한 번을 식별하는 환경변수 — 그 명령이 띄운 프로세스(백그라운드·데몬 포함)가 모두 물려받는다. */
export const EXEC_ID_ENV = 'OMK_EXEC_ID';

/**
 * PURE: 실행 id 꼬리표가 붙은 컨테이너 안 프로세스를 모두 죽이는 `docker exec` 인자 (유닛테스트 대상).
 * `docker exec` CLI 를 죽여도 컨테이너 안 프로세스는 남는다(실측) — 타임아웃·취소 때 이걸로 정리한다.
 * 죽이는 사이 새로 생긴 자식을 잡으려고 남은 것이 없을 때까지 최대 3회 훑는다. 이미지에 ps/pkill 이 없어 /proc 을 읽는다.
 */
export function buildKillExecArgs(containerName: string, execId: string): string[] {
    const script = 'for i in 1 2 3; do n=0; for p in /proc/[0-9]*; do '
        + `if { tr '\\0' '\\n' < "$p/environ"; } 2>/dev/null | grep -qx "${EXEC_ID_ENV}=$1"; then kill -9 "\${p#/proc/}" 2>/dev/null; n=1; fi; `
        + 'done; [ "$n" = 0 ] && break; done; exit 0';
    return ['exec', containerName, 'sh', '-c', script, 'sh', execId];
}

/** 자식 프로세스를 실행하고 출력 캡/timeout 을 적용 (docker CLI 호출 공용). */
export function runProcess(
    dockerPath: string,
    args: string[],
    /** signal·onStop — 타임아웃/중단으로 끝낼 때 CLI 를 죽이기 전에 onStop 으로 컨테이너 안 프로세스를 정리한다.
     *  onOutput — stdout·stderr 조각마다 출력 상한과 무관하게 부른다(실시간 기록용, 예외는 삼킨다 — tapOutput). */
    opts: { timeoutMs: number; outputCap: number; input?: string | Buffer; signal?: AbortSignal; onStop?: () => Promise<unknown>; onOutput?: (chunk: string, stream: 'out' | 'err') => void },
): Promise<ExecResult> {
    return new Promise((resolvePromise) => {
        const started = Date.now();
        const child = tapOutput(spawn(dockerPath, args, { stdio: ['pipe', 'pipe', 'pipe'] }), opts.onOutput);
        let timedOut = false;

        // 스트림마다 이어 디코드하고 글자 수(UTF-16 단위) 상한까지만 모은다(cappedUtf8Text — 대리 쌍 보호, 넘친 뒤 조각 미첨부).
        const out = cappedUtf8Text(opts.outputCap);
        const err = cappedUtf8Text(opts.outputCap);
        child.stdout.on('data', (b: Buffer) => out.write(b));
        child.stderr.on('data', (b: Buffer) => err.write(b));

        const stop = (): void => {
            void Promise.resolve(opts.onStop?.()).catch(() => { /* 정리 실패해도 CLI 는 끝낸다 */ }).finally(() => child.kill('SIGKILL'));
        };
        const timer = setTimeout(() => {
            timedOut = true;
            stop();
        }, opts.timeoutMs);
        opts.signal?.addEventListener('abort', stop, { once: true });

        child.on('close', (code) => {
            clearTimeout(timer);
            opts.signal?.removeEventListener('abort', stop);
            out.end();
            err.end();
            resolvePromise({
                stdout: out.text, stderr: err.text,
                exitCode: code ?? -1,
                truncated: out.truncated || err.truncated, timedOut,
                durationMs: Date.now() - started,
            });
        });
        child.on('error', (e) => {
            clearTimeout(timer);
            resolvePromise({
                stdout: out.text, stderr: err.text + String(e),
                exitCode: -1, truncated: out.truncated || err.truncated, timedOut,
                durationMs: Date.now() - started,
            });
        });

        // 자식이 stdin 을 다 읽기 전에 끝나면 EPIPE 가 난다 — 결과는 종료 코드로 판정하므로 여기서는 삼킨다
        // (처리하지 않으면 'error' 이벤트가 API 프로세스를 죽인다).
        child.stdin.on('error', () => { /* 종료 코드로 판정 */ });
        if (opts.input !== undefined) { child.stdin.write(opts.input); }
        child.stdin.end();
    });
}
