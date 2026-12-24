/**
 * 서버 샌드박스의 설치 목록을 작업 첫 안내에 싣는다 — 목록은 이미지가 스스로 적은 것이고, 못 읽어도 작업은 종전대로 돈다.
 */
import { sandboxEnvironment } from '../sandbox-environment';
import { getTaskSandboxGuidance } from '../../../prompts/agent-task-prompt';
import { getTaskSandboxConfig } from '../../../config/task-sandbox';
import { buildRunArgs } from '../../task-sandbox/sandbox-docker-cli';
import type { TaskRuntime } from '../../task-sandbox/runtime';

const INVENTORY = '명령: git, soffice\n파이썬: python-pptx 1.0.2, verovio 6.5.0\n없음: lilypond, music21';

function runtime(exec: (cmd: string) => { exitCode: number; stdout: string }, localWorkdir: string | null = '/w'): TaskRuntime {
    return { localWorkdir, execRaw: async (cmd: string) => ({ stderr: '', truncated: false, timedOut: false, durationMs: 1, ...exec(cmd) }) } as unknown as TaskRuntime;
}
const withInventory = (cmd: string): { exitCode: number; stdout: string } => (cmd.startsWith('cat ')
    ? { exitCode: 0, stdout: `${INVENTORY}\n` } : { exitCode: 0, stdout: 'yes\n' });

describe('sandboxEnvironment', () => {
    it('이미지의 설치 목록과 계산 엔진을 함께 돌려준다', async () => {
        expect(await sandboxEnvironment(runtime(withInventory))).toEqual({ spreadsheetEngine: 'soffice', inventory: INVENTORY });
    });

    it('목록이 없는 옛 이미지·로컬 실행기·조회 실패는 목록 없이 지나간다(던지지 않는다)', async () => {
        const none = { spreadsheetEngine: undefined, inventory: undefined };
        expect(await sandboxEnvironment(runtime(() => ({ exitCode: 1, stdout: '' })))).toEqual(none);
        expect(await sandboxEnvironment(runtime(withInventory, null))).toEqual(none);
        expect(await sandboxEnvironment(runtime(() => { throw new Error('docker gone'); }))).toEqual(none);
        expect(await sandboxEnvironment(null)).toEqual(none);
    });
});

describe('작업환경 안내 — 네트워크·설치 목록', () => {
    it('목록의 모든 줄과 "설치를 시도하지 말라" 가 작업 폴더 안내보다 먼저 나온다', () => {
        const text = getTaskSandboxGuidance({ inventory: INVENTORY });
        for (const line of INVENTORY.split('\n')) expect(text).toContain(`  ${line}`);
        expect(text.indexOf('시도하지 마세요')).toBeGreaterThan(-1);
        expect(text.indexOf('없음: lilypond')).toBeLessThan(text.indexOf('/workspace 의 파일은 단계 간 유지됩니다'));
    });

    it('목록이 없으면 목록 머리말도 없다 — 네트워크·쓰기 안내는 남는다', () => {
        const text = getTaskSandboxGuidance();
        expect(text).not.toContain('설치된 도구는 아래와 같습니다');
        expect(text).toContain('네트워크가 없습니다');
    });

    it.each(['none', 'restricted'] as const)('TASK_SANDBOX_NETWORK=%s 여도 컨테이너에는 네트워크가 없고, 안내도 그렇게 말한다', (network) => {
        const args = buildRunArgs('n', '/w', { ...getTaskSandboxConfig(), network });
        expect({ network: args[args.indexOf('--network') + 1], noNetworkNotice: getTaskSandboxGuidance().includes('네트워크가 없습니다') })
            .toEqual({ network: 'none', noNetworkNotice: true });
    });

    it('파일이 목표면 스크립트가 아니라 파일이 산출물이라고 알린다', () => {
        expect(getTaskSandboxGuidance()).toContain('스크립트는 <artifact> 로 싣지 마세요');
    });
});
