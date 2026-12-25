/**
 * 일회성 컨테이너의 신원과 정리 — 시간 초과·서버 비정상 종료 뒤에도 컨테이너가 자원을 물고 남지 않게 한다.
 *
 * `docker run` 의 CLI 프로세스를 SIGKILL 해도 컨테이너는 계속 돈다(`--rm` 은 컨테이너가 끝나야 동작한다). 그래서
 * 실행마다 고유 이름을 붙여 호출부가 이름으로 지우고, 지우기 전에 서버가 죽은 것은 라벨의 기한으로 찾아 지운다.
 *
 * @module services/one-shot-container
 */
import { randomUUID } from 'crypto';
import { ARTIFACT_EXEC } from '../config/artifact-exec';
import { ARTIFACT_EXPORT } from '../config/artifact-export';
import { ONE_SHOT_CONTAINER as C } from '../config/one-shot-container';
import { getTaskSandboxConfig } from '../config/task-sandbox';
import { resolveDocker } from '../utils/docker-path';
import { createLogger } from '../utils/logger';
import { runProcess } from './task-sandbox/sandbox-docker-cli';

const logger = createLogger('OneShotContainer');

export interface OneShotContainer {
    name: string;
    /** `docker run` 옵션 자리에 넣을 이름·라벨 인자 */
    args: string[];
}

/** 실행 한 번의 이름과 라벨 — `kind` 는 이름에 들어가는 용도(exec·export 등), `timeoutMs` 는 그 실행의 시간 제한. */
export function oneShotContainer(kind: string, timeoutMs: number): OneShotContainer {
    const name = `${C.NAME_PREFIX}${kind}-${randomUUID()}`;
    const deadline = Date.now() + timeoutMs + C.DEADLINE_GRACE_MS;
    return { name, args: ['--name', name, '--label', C.ROLE_LABEL, '--label', `${C.DEADLINE_LABEL_KEY}=${deadline}`] };
}

/** 이 이름의 컨테이너가 있는가 — docker 가 답하지 않아 알 수 없으면 있는 것으로 본다. */
export async function mayHaveContainer(dockerPath: string, name: string): Promise<boolean> {
    const r = await runProcess(dockerPath, ['inspect', '-f', '{{.Id}}', name], { timeoutMs: C.DOCKER_TIMEOUT_MS, outputCap: 4096 });
    return r.exitCode === 0 || !/no such (object|container)/i.test(r.stderr);
}

/**
 * 컨테이너를 지우고 결과를 돌려준다. docker 가 이름을 되돌려 주면 지운 것이다. 그 밖의 값은 지우지 못한 까닭.
 * 없는 컨테이너에 `rm -f` 는 판에 따라 아무 말 없이 종료 코드 0 을 낸다 — 그때는 정말 없는지 따로 묻는다.
 */
export async function forceRemoveContainer(dockerPath: string, ref: string): Promise<'removed' | 'missing' | string> {
    const r = await runProcess(dockerPath, ['rm', '-f', ref], { timeoutMs: C.DOCKER_TIMEOUT_MS, outputCap: 4096 });
    if (r.stdout.includes(ref)) return 'removed';
    const why = (r.stderr || r.stdout).trim();
    if (/no such container/i.test(why)) return 'missing';
    if (why) return why;
    return r.exitCode === 0 && !(await mayHaveContainer(dockerPath, ref)) ? 'missing' : `exit ${r.exitCode}`;
}

/**
 * CLI 를 죽인 뒤 남은 컨테이너를 지운다. 던지지 않는다 — 지우지 못하면 경고를 남기고, 기한이 지난 뒤 스윕이 다시 지운다.
 * 동시 실행 자리는 이 함수가 끝난 뒤에 푼다(그 전에 풀면 살아 있는 컨테이너가 상한에 잡히지 않는다).
 */
export async function removeOneShotContainer(dockerPath: string, name: string): Promise<void> {
    let last = '';
    for (let attempt = 1; attempt <= C.REMOVE_ATTEMPTS; attempt++) {
        last = await forceRemoveContainer(dockerPath, name);
        if (last === 'removed') return;
        if (attempt < C.REMOVE_ATTEMPTS) await new Promise((r) => setTimeout(r, C.REMOVE_RETRY_MS));
    }
    if (last !== 'missing') logger.warn(`일회성 컨테이너 제거 실패(${name}): ${last}`);
}

/** 기한이 지난 일회성 컨테이너를 지운다(부팅·주기). 지운 수를 돌려주고, docker 가 없거나 실패해도 던지지 않는다. */
export async function reapExpiredOneShotContainers(dockerPath: string, nowMs: number = Date.now()): Promise<number> {
    const list = await runProcess(dockerPath, [
        'ps', '-a', '--no-trunc', '--filter', `label=${C.ROLE_LABEL}`,
        '--format', `{{.ID}} {{.Label "${C.DEADLINE_LABEL_KEY}"}}`,
    ], { timeoutMs: C.DOCKER_TIMEOUT_MS, outputCap: 65536 });
    if (list.exitCode !== 0) {
        logger.debug(`일회성 컨테이너 목록 조회 실패: ${list.stderr.trim().slice(0, 200)}`);
        return 0;
    }
    let removed = 0;
    for (const line of list.stdout.split('\n')) {
        const [id, deadline] = line.trim().split(' ');
        // 기한을 읽지 못하면 건드리지 않는다
        if (!id || !/^\d+$/.test(deadline ?? '') || Number(deadline) > nowMs) continue;
        const outcome = await forceRemoveContainer(dockerPath, id);
        if (outcome === 'removed') removed++;
        else if (outcome !== 'missing') logger.warn(`기한 지난 일회성 컨테이너 제거 실패(${id.slice(0, 12)}): ${outcome}`);
    }
    if (removed) logger.info(`기한 지난 일회성 컨테이너 ${removed}개 정리`);
    return removed;
}

/** 일회성 컨테이너를 쓰는 기능이 켜져 있으면 그 docker 마다 기한 지난 것을 지운다. 모두 꺼져 있으면 docker 를 부르지 않는다. */
export async function sweepOneShotContainers(): Promise<number> {
    const sandbox = getTaskSandboxConfig();
    const paths = [ARTIFACT_EXEC, ARTIFACT_EXPORT, sandbox].filter((c) => c.enabled).map((c) => resolveDocker(c.dockerPath));
    let removed = 0;
    for (const dockerPath of new Set(paths)) if (dockerPath) removed += await reapExpiredOneShotContainers(dockerPath);
    return removed;
}
