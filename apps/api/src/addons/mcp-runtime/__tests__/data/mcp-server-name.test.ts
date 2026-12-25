/**
 * 서버 이름의 처지 조회가 실제로 이어져 있는가 — 런타임의 locateServers 가 풀에 사용자와 이름을 파라미터로 묻고, 이름별 답으로 돌려준다.
 */
const query = jest.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [{ name: 'open-design', state: 'elsewhere' }] as unknown[] }));
jest.mock('../../../../runtime-ports/db-access', () => ({ ...jest.requireActual('../../../../runtime-ports/db-access'), getPool: () => ({ query }) }));

import { mcpToolRuntime } from '../../runtime';

beforeEach(() => query.mockClear());

it('사용자와 이름은 파라미터로 가고, 답은 이름별이다', async () => {
    expect(await mcpToolRuntime.locateServers?.('u1', ['open-design'])).toEqual({ 'open-design': 'elsewhere' });
    const [sql, params] = query.mock.calls[0];
    expect(params).toEqual(['u1', ['open-design']]);
    expect(sql).not.toContain('open-design');
});

it('물을 이름이 없으면 조회하지 않는다', async () => {
    expect(await mcpToolRuntime.locateServers?.('u1', [])).toEqual({});
    expect(query).not.toHaveBeenCalled();
});
