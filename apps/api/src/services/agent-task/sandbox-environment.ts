/**
 * 서버 샌드박스에 무엇이 있는지 — 작업환경 안내(getTaskSandboxGuidance)에 싣는 값. 절대 던지지 않는다(모르면 뺀다).
 *
 * @module services/agent-task/sandbox-environment
 */
import type { TaskRuntime } from '../task-sandbox/runtime';
import { SPREADSHEET_VERIFY } from '../../config/agent-task-spreadsheet-verify';
import { spreadsheetEngineAvailable } from './spreadsheet-verify';

/** 이미지가 빌드 때 스스로 적은 설치 목록(infra/task-runtime/inventory.py) — 옛 이미지에는 없다 */
const INVENTORY_PATH = '/opt/task-runtime/inventory.txt';
/** 프롬프트에 싣는 상한 — 목록은 1,500자 안팎이다 */
const INVENTORY_MAX_CHARS = 4000;

async function readInventory(runtime: TaskRuntime | null): Promise<string | undefined> {
    try {
        if (!runtime || typeof runtime.localWorkdir !== 'string') return undefined;
        const r = await runtime.execRaw(`cat ${INVENTORY_PATH} 2>/dev/null`);
        return (r.exitCode === 0 && r.stdout.trim().slice(0, INVENTORY_MAX_CHARS)) || undefined;
    } catch {
        return undefined;
    }
}

export async function sandboxEnvironment(runtime: TaskRuntime | null): Promise<{ spreadsheetEngine?: string; inventory?: string }> {
    return {
        spreadsheetEngine: (await spreadsheetEngineAvailable(runtime)) ? SPREADSHEET_VERIFY.ENGINE_COMMAND : undefined,
        inventory: await readInventory(runtime),
    };
}
