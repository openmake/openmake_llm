/**
 * CLI 공용 터미널 헬퍼 — 입력 프롬프트·설정 확인·실행 확인 창 선택지.
 * index.ts 에서 분리(파일 크기 가드). 명령 모듈(index·share)이 함께 쓴다.
 */
import * as readline from 'readline';
import { bulkApprovalAllowed } from '@openmake/local-bridge-core';
import { loadConfig } from './config';

export function prompt(q: string): Promise<string> {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    return new Promise((resolve) => rl.question(q, (a) => { rl.close(); resolve(a.trim()); }));
}

export function requireConfig(): { serverUrl: string; apiKey: string } {
    const cfg = loadConfig();
    if (!cfg) { console.error('먼저 `openmake-code login` 을 실행하세요.'); process.exit(1); }
    return cfg;
}

/**
 * 셸 명령 실행 확인 창의 선택지. 일괄 승인(a)은 작업이 있고 코어가 받을 때(`bulkApprovalAllowed()` — exec 샌드박스가 켜진
 * macOS)만 안내한다. 받지 않는 환경(Linux·OMK_BRIDGE_SANDBOX=0 인 macOS)에서 a 를 보이면 코어가 이번 명령만 허용으로 낮춰
 * 안내와 효과가 어긋난다.
 */
export function execConfirmChoices(taskId: string | undefined, cut: boolean, bulkAllowed: boolean = bulkApprovalAllowed()): { line: string; allowAll: boolean } {
    const allowAll = Boolean(taskId) && bulkAllowed;
    return { allowAll, line: `${allowAll ? 'y=실행 / a=이 작업 동안 모두 / n=거부' : 'y=실행 / n=거부'}${cut ? ' / v=전체 보기' : ''}` };
}

/** 실행 확인 창의 답 — y·yes 는 이번 명령만, a 는 안내했을 때(`allowAll`)만 작업 동안 모두, 그 밖은 거부. */
export function execConfirmAnswer(input: string, allowAll: boolean): 'yes' | 'all' | 'no' {
    const ans = input.toLowerCase();
    if (ans === 'a' && allowAll) return 'all';
    return ans === 'y' || ans === 'yes' ? 'yes' : 'no';
}
