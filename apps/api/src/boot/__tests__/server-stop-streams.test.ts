/**
 * 서버가 꺼질 때의 순서 — 만들던 채팅 답을 먼저 멈춰 저장을 기다린 뒤에 연결을 닫는다(연결을 먼저 닫으면 답이 유예 상태로 남아 저장되지 않는다).
 */
import { DashboardServer } from '../../server';
import { getInFlightStreamRegistry } from '../../sockets/ws-stream-registry';
import * as shutdown from '../graceful-shutdown';

it('답을 멈추고 저장을 기다린 뒤 연결을 닫는다', async () => {
    const order: string[] = [];
    jest.spyOn(shutdown, 'closeServerConnections').mockImplementation(async () => { order.push('연결 닫기'); });
    const registry = getInFlightStreamRegistry();
    const abort = new AbortController();
    const ws = { OPEN: 1, readyState: 1, bufferedAmount: 0, send: () => undefined };
    const entry = registry.open('u:stop', ws as unknown as Parameters<typeof registry.open>[1], abort);
    abort.signal.addEventListener('abort', () => { setTimeout(() => { order.push('저장'); registry.close(entry); }, 40); });
    const self = { wsHandler: { stopHeartbeat: () => order.push('점검 멈춤') }, cluster: { stop: () => order.push('클러스터') }, server: {}, wss: {} };
    await DashboardServer.prototype.stop.call(self as unknown as DashboardServer);
    expect(order).toEqual(['저장', '연결 닫기', '점검 멈춤', '클러스터']); // 계정 폐기 구독은 점검과 함께 마지막에 푼다
});
