/** 실제 모델로 재는 명령은 무엇보다 먼저 자신을 서버 옆의 프로세스로 표시한다 — 빠지면 DB 에 붙는 순간 서버가 돌리고 있는 작업이 실패로 바뀐다. */
const { argv } = process;
beforeEach(() => { jest.resetModules(); process.argv = ['node', 'cmd', '--real']; });
afterEach(() => { process.argv = argv; });

test.each(['run-rsi-evaluation', 'run-rsi-editor'])('%s', async (command) => {
    const { isBesideServer } = await import('../../../config/beside-server');
    const { runReal } = await import(`../${command}`) as { runReal: () => Promise<boolean> };
    expect(isBesideServer()).toBe(false);
    // 인자가 없어 곧바로 끝난다 — 표시는 그보다 앞이다
    await expect(runReal()).rejects.toThrow();
    expect(isBesideServer()).toBe(true);
});
