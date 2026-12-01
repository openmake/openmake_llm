/**
 * 승인 대기 MCP 서버 승인 입력 검증.
 */
import { approveMcpServerDraftSchema } from '../schemas/mcp-server-drafts.schema';

describe('approveMcpServerDraftSchema', () => {
    const ok = (body: unknown) => approveMcpServerDraftSchema.safeParse(body).success;

    it('모두 선택 값이다', () => {
        for (const body of [{}, { envOverrides: { DATABASE_URL: 'postgres://u@h/d' } }, { enableImmediately: false }]) expect(ok(body)).toBe(true);
    });

    it('긴 값·빈 키·문자열이 아닌 값은 거절한다', () => {
        for (const envOverrides of [{ KEY: 'a'.repeat(5000) }, { '': 'x' }, { KEY: 1 }]) expect(ok({ envOverrides })).toBe(false);
    });
});
