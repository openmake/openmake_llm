/**
 * 작업이 끝나 정리된 공유 브라우저 — 실시간 화면은 세션이 남아 있다는 것(browserControl 이 none 이 아님)으로
 * "끝나 닫았다"와 "쓰지 않았다"를 가른다(웹 lib/live-view liveNoFrameKey). 정리된 데몬에는 화면을 찍으러 가지 않는다.
 */
import { STOPPED_BROWSER_INSTANCE, type BrowserSessionRow } from '../../data/repositories/agent-task-browser-repository';
import { readLiveBrowserFrame, resetLiveFramesForTest, type LiveFramePorts } from './live-browser-frame';

const row = (over: Partial<BrowserSessionRow> = {}) =>
    ({ task_id: 't1', control: 'agent', epoch: 1, owner_generation: '1', instance_id: 'i1', ...over }) as BrowserSessionRow;
function portsOf(session: BrowserSessionRow | undefined) {
    const send = jest.fn();
    return { ports: { repo: { getSession: jest.fn(async () => session) }, send, now: () => 0 } as unknown as LiveFramePorts, send };
}

beforeEach(() => resetLiveFramesForTest());

describe('정리된 공유 브라우저의 실시간 화면', () => {
    it('브라우저를 쓴 뒤 정리됐으면 세션의 제어(agent)는 그대로 주고 화면은 없다 — 데몬에 묻지 않는다', async () => {
        const { ports, send } = portsOf(row({ instance_id: STOPPED_BROWSER_INSTANCE }));
        expect(await readLiveBrowserFrame('t1', ports)).toEqual({ browserControl: 'agent', frame: null });
        expect(send).not.toHaveBeenCalled();
    });
    it('브라우저를 연 적이 없으면(세션 없음) none', async () => {
        const { ports, send } = portsOf(undefined);
        expect(await readLiveBrowserFrame('t1', ports)).toEqual({ browserControl: 'none', frame: null });
        expect(send).not.toHaveBeenCalled();
    });
});
