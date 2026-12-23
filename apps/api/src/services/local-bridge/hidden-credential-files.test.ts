/**
 * 기기가 자격증명 이름이라 목록에서 뺀 파일 수(skipped) — 도구 결과에 한 줄로 알려, 모델이 없는 파일로 알고 새로 써서 덮지 않게 한다.
 * 필드가 없는 옛 기기의 결과는 종전과 글자까지 같아야 한다.
 */
import { getLocalBridgeRegistry, type BridgeResult } from './registry';
import { RemoteExecutor } from './remote-executor';
import { createTaskTools } from '../task-sandbox/tools';
import { getHiddenCredentialFilesNote } from '../../prompts/agent-task-tools';

const run = async (op: 'list' | 'tree', result: Partial<BridgeResult>) => {
    jest.spyOn(getLocalBridgeRegistry(), 'request').mockResolvedValue({ ok: true, ...result });
    const tool = createTaskTools(new RemoteExecutor('task-1', 'user-1')).find((t) => t.tool.name === 'file_ops')!;
    return ((await tool.handler({ op })).content?.[0] as { text?: string }).text;
};

afterEach(() => jest.restoreAllMocks());

describe.each(['list', 'tree'] as const)('file_ops %s', (op) => {
    it('뺀 파일이 있으면 목록 뒤에 수를 알린다', async () => {
        expect(await run(op, { entries: ['a.txt', 'b.txt'], skipped: 2 })).toBe(`a.txt\nb.txt\n${getHiddenCredentialFilesNote(2)}`);
        expect(getHiddenCredentialFilesNote(2)).toContain('자격증명 파일 2개는 표시하지 않음');
    });

    it('남은 파일이 없어도 비었다고 하지 않는다', async () => {
        expect(await run(op, { entries: [], skipped: 1 })).toBe(getHiddenCredentialFilesNote(1));
    });

    it.each([[undefined], [0], [-1], [1.5], ['3' as unknown as number]])('수가 없거나 셀 수 없는 값(%p)이면 종전 그대로다', async (skipped) => {
        expect(await run(op, { entries: ['a.txt'], skipped })).toBe('a.txt');
        expect(await run(op, { entries: [], skipped })).toBe(op === 'list' ? '(빈 디렉토리)' : '(빈 workspace)');
    });
});
