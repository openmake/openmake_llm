/**
 * 통합 시험의 준비(서버 띄우기)가 어디서 멈췄는지 남긴다. jest 의 훅 시간 초과는 "180초를 넘겼다" 만 말해 까닭을 알 수 없다.
 *
 * 준비하는 쪽은 단계가 바뀔 때마다 bootStage 를 부르고, 시험은 beforeAll 의 일을 bootOrExplain 으로 감싼다.
 * 훅의 제한보다 먼저 끊어, 멈춘 단계·앞 단계들이 걸린 시간·그때 DB 가 기다리던 것을 오류에 적는다.
 */
import { Client } from 'pg';

/** 준비의 제한 — 훅의 제한은 이보다 넉넉해야 설명을 적을 시간이 남는다 */
const BOOT_LIMIT_MS = 150_000;
export const BOOT_HOOK_TIMEOUT_MS = 180_000;
/** 설명을 모으는 데 쓰는 시간 — DB 가 답하지 않아도 여기서 그친다 */
const EXPLAIN_MS = 5_000;

const stages: Array<{ name: string; at: number }> = [];
let relay: ((name: string) => void) | undefined;

/** 다음 단계로 들어간다 */
export function bootStage(name: string): void {
    stages.push({ name, at: Date.now() });
    relay?.(name);
}

/** 단계를 다른 프로세스에도 알린다 — 따로 띄운 서버가 부모의 기록에 제 단계를 적게 한다 */
export function relayBootStages(to: (name: string) => void): void {
    relay = to;
}

/** 단계마다 걸린 시간 — 마지막 것은 지금까지다 */
export const bootTimeline = (now = Date.now()): string =>
    stages.map((s, i) => `${s.name} ${(((stages[i + 1]?.at ?? now) - s.at) / 1000).toFixed(1)}초`).join(' → ');

/** DB 가 지금 하는 일과 기다리는 것. 계정의 비밀번호 같은 값은 매개변수로 가므로 질의에 나오지 않는다 */
async function databaseActivity(url: string): Promise<string> {
    const client = new Client({ connectionString: url, connectionTimeoutMillis: EXPLAIN_MS, query_timeout: EXPLAIN_MS });
    client.on('error', () => undefined);
    try {
        await client.connect();
        const { rows } = await client.query<{ line: string }>(
            `SELECT format('%s[%s] %s %s/%s 막은 쪽=%s %s초: %s', datname, pid, state, wait_event_type, wait_event, pg_blocking_pids(pid), round(extract(epoch FROM clock_timestamp() - query_start)), left(regexp_replace(query, '\\s+', ' ', 'g'), 160)) AS line
               FROM pg_stat_activity WHERE datname IS NOT NULL AND pid <> pg_backend_pid() ORDER BY query_start`);
        return rows.map((r) => r.line).join('\n  ') || '연결 없음';
    } catch (e) {
        return `읽지 못했다(${e instanceof Error ? e.message : String(e)})`;
    } finally {
        await client.end().catch(() => undefined);
    }
}

/** 준비를 돌린다. 제한 안에 끝나지 않으면 멈춘 자리를 적어 던진다 */
export async function bootOrExplain(testDatabaseUrl: string, work: () => Promise<void>, limitMs = BOOT_LIMIT_MS): Promise<void> {
    stages.length = 0;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), limitMs); });
    try {
        if ((await Promise.race([work(), late])) !== 'late') return;
        throw new Error(`준비가 ${limitMs / 1000}초 안에 끝나지 않았다 — '${stages.at(-1)?.name ?? '시작 전'}' 에서 멈췄다.\n단계: ${bootTimeline()}\nDB:\n  ${await databaseActivity(testDatabaseUrl)}`);
    } finally {
        clearTimeout(timer);
    }
}
