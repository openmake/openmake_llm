/**
 * 런타임 부팅이 서버 소개 저장소를 연결 전에 등록하는가 — 소개 기록(연결 때)과 채팅의 연결된 서버 목록이 같은 저장소를 쓴다.
 * 외부 서버 초기화에서 멈춰도(그 앞에서 등록한다) 두 곳이 모두 DB 로 간다.
 */
const query = jest.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [] as unknown[] }));
jest.mock('../../../runtime-ports/db-access', () => ({ ...jest.requireActual('../../../runtime-ports/db-access'), getPool: () => ({ query }) }));
jest.mock('../index', () => ({ getUnifiedMCPClient: () => ({ initializeExternalServers: async () => { throw new Error('stop-after-registration'); } }) }));
jest.mock('../../../runtime-ports/component-insights', () => ({ registerComponentInsightProvider: () => undefined }));

import { startToolRuntime } from '../runtime-boot';
import { connectedServersPrompt, setConnectedServerSource } from '../connected-servers';
import { recordIntroduction, setIntroductionSink } from '../server-introduction';
import { serverGuidesPrompt, setServerGuideSource } from '../server-guides';

afterAll(() => { setConnectedServerSource(null); setIntroductionSink(null); setServerGuideSource(null); });

it('외부 서버 초기화 전에 소개 저장소를 기록처·목록 조회처로 등록한다', async () => {
    await expect(startToolRuntime()).rejects.toThrow('stop-after-registration');
    query.mockClear();

    await recordIntroduction({ id: 's1', name: 'law-mcp' }, { getServerVersion: () => ({ title: '법령' }) }, []);
    expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO mcp_server_introductions'))).toBe(true);

    expect(await connectedServersPrompt('u1')).toBeUndefined(); // 빈 결과 → 목록 없음
    expect(query.mock.calls.some(([sql, params]) => sql.includes('FROM mcp_servers s') && (params ?? [])[0] === 'u1')).toBe(true);

    // 서버별 산출물 안내 판정도 같은 저장소의 이름 조회로 간다
    query.mockClear();
    expect(await serverGuidesPrompt({ userId: 'u2', toolNames: ['mcp_list_tools', 'mcp_call'], artifactGuide: true })).toBeUndefined();
    expect(query.mock.calls.some(([sql, params]) => sql.startsWith('SELECT s.name FROM mcp_servers s') && (params ?? [])[0] === 'u2')).toBe(true);
});
