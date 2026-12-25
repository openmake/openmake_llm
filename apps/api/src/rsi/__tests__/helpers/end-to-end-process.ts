/**
 * 같은 DB 에 붙는 서버를 다른 프로세스로 하나 더 — 캐시와 설정은 프로세스마다 따로 갖기 때문에, 한쪽에서 바꾼 것이 다른 쪽에 닿는지는 이렇게만 볼 수 있다.
 * 부모(시험)는 HTTP·WebSocket 으로 몰고, 진입점이 없는 주기 작업만 IPC 로 부른다. 이 파일을 직접 실행한 것이 자식이다.
 */
import { fork } from 'node:child_process';
import { resolve as resolvePath } from 'node:path';
import { bootStage, bootTimeline, relayBootStages } from './end-to-end-boot';
import { bootServer, clientOf, JOBS, type E2eClient } from './end-to-end-server';

type Job = keyof typeof JOBS;
/** 자식은 뜨면 host 를, 일을 마치면 id 와 결과를 보낸다 */
type FromChild = { host: string } | { stage: string } | { id: number; result?: unknown; error?: string };
type ToChild = { id: number; job: Job };

const API_ROOT = resolvePath(__dirname, '../../../..');
const BOOT_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 10_000;
const STDERR_TAIL_CHARS = 2_000;

export interface OtherProcess extends E2eClient {
    /** 그 프로세스에서 주기 작업을 부른다 */
    run(job: Job): Promise<unknown>;
    stop(): Promise<void>;
}

/** startE2eServer 다음에 부른다 — DB 주소와 설정을 env 로 물려받는다 */
export async function startOtherProcess(): Promise<OtherProcess> {
    bootStage('다른 프로세스 띄우기');
    const child = fork(__filename, [], { cwd: API_ROOT, env: { ...process.env }, execArgv: ['-r', 'ts-node/register/transpile-only'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    let stderr = '';
    child.stderr?.on('data', (chunk) => { stderr = (stderr + String(chunk)).slice(-STDERR_TAIL_CHARS); });
    const gone = new Promise<void>((resolve) => { child.once('exit', () => resolve()); });
    const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (e: Error) => void }>();
    void gone.then(() => waiting.forEach((w) => w.reject(new Error(`다른 프로세스가 끝났다: ${stderr}`))));

    const host = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => child.kill('SIGKILL'), BOOT_TIMEOUT_MS);
        void gone.then(() => { clearTimeout(timer); reject(new Error(`다른 프로세스가 뜨지 못했다 — ${bootTimeline()}: ${stderr}`)); });
        child.on('message', (m: FromChild) => {
            if ('host' in m) { clearTimeout(timer); resolve(m.host); return; }
            if ('stage' in m) { bootStage(`다른 프로세스의 ${m.stage}`); return; }
            const asked = waiting.get(m.id);
            waiting.delete(m.id);
            if (m.error === undefined) asked?.resolve(m.result);
            else asked?.reject(new Error(m.error));
        });
    });
    let asked = 0;
    return {
        ...clientOf(host),
        run: (job) => new Promise((resolve, reject) => {
            const id = ++asked;
            waiting.set(id, { resolve, reject });
            child.send({ id, job } satisfies ToChild);
        }),
        async stop() {
            const timer = setTimeout(() => child.kill('SIGKILL'), STOP_TIMEOUT_MS);
            if (child.connected) child.disconnect();
            await gone;
            clearTimeout(timer);
        },
    };
}

async function runAsChild(send: (m: FromChild) => void): Promise<void> {
    relayBootStages((stage) => send({ stage }));
    const { host, stop } = await bootServer();
    process.on('message', ({ id, job }: ToChild) => {
        JOBS[job]().then((result) => send({ id, result }), (e: unknown) => send({ id, error: e instanceof Error ? e.message : String(e) }));
    });
    // 시험이 끝났거나 죽었다 — 남아 있지 않는다
    process.on('disconnect', () => { void stop().finally(() => process.exit(0)); });
    send({ host });
}

if (require.main === module && process.send) {
    const send = process.send.bind(process);
    runAsChild((m) => { send(m); }).catch((e: unknown) => {
        console.error(e);
        process.exit(1);
    });
}
