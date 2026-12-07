/**
 * MCP-3 전송·엔드포인트 퇴역 안내 — 규칙 표·SSE 관례 후보·해당 없는 서버의 응답 모양 불변.
 */
import { computeTransportNotice, transportNoticeFields, ENDPOINT_NOTICE_RULES } from '../transport-notices';

describe('computeTransportNotice', () => {
    it('Atlassian v1 은 전송과 무관하게 v2 이동 + 재로그인 안내', () => {
        for (const url of ['https://mcp.atlassian.com/v1/mcp', 'https://MCP.atlassian.com/v1/sse/', 'https://mcp.atlassian.com/v1/mcp?x=1']) {
            expect(computeTransportNotice({ transportType: 'streamable-http', url })).toEqual({
                code: 'endpoint-moved', replacementUrl: 'https://mcp.atlassian.com/v2/mcp', replacementVerified: true,
                sunsetDate: '2027-03-01', reauthRequired: true,
            });
        }
        expect(computeTransportNotice({ transportType: 'streamable-http', url: 'https://mcp.atlassian.com/v2/mcp' })).toBeNull();
    });

    it('Notion SSE 는 종료일과 확인된 /mcp 주소', () => {
        expect(computeTransportNotice({ transportType: 'sse', url: 'https://mcp.notion.com/sse' })).toEqual({
            code: 'endpoint-sunset', replacementUrl: 'https://mcp.notion.com/mcp', replacementVerified: true,
            sunsetDate: '2027-02-23', reauthRequired: false,
        });
    });

    it('그 밖의 SSE 는 일반 경고 — /sse 면 /mcp 후보(미확인), 쿼리는 싣지 않는다', () => {
        expect(computeTransportNotice({ transportType: 'sse', url: 'https://mcp.linear.app/sse?token=secret' })).toEqual({
            code: 'deprecated-transport', replacementUrl: 'https://mcp.linear.app/mcp', replacementVerified: false,
            sunsetDate: null, reauthRequired: false,
        });
        expect(computeTransportNotice({ transportType: 'sse', url: 'https://example.com/events' })).toMatchObject({
            code: 'deprecated-transport', replacementUrl: null,
        });
        expect(computeTransportNotice({ transportType: 'sse', url: null })).toMatchObject({ code: 'deprecated-transport', replacementUrl: null });
    });

    it('stdio·Streamable HTTP 일반 서버와 깨진 주소는 안내 없음', () => {
        expect(computeTransportNotice({ transportType: 'stdio', url: null })).toBeNull();
        expect(computeTransportNotice({ transportType: 'streamable-http', url: 'https://mcp.linear.app/mcp' })).toBeNull();
        expect(computeTransportNotice({ transportType: 'streamable-http', url: 'https://{host}/mcp' })).toBeNull();
    });

    it('규칙 표의 대체 주소는 https 이고 날짜 형식이 맞다', () => {
        for (const r of ENDPOINT_NOTICE_RULES) {
            expect(r.replacementUrl.startsWith('https://')).toBe(true);
            expect(r.sunsetDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        }
    });
});

describe('transportNoticeFields', () => {
    it('해당 서버에만 transportNotice — 해당 없으면 빈 객체(응답 모양 불변)', () => {
        expect(transportNoticeFields('sse', 'https://mcp.notion.com/sse').transportNotice?.code).toBe('endpoint-sunset');
        expect(transportNoticeFields('stdio', null)).toEqual({});
    });
});
