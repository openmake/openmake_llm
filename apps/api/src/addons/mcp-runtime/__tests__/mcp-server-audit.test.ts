/**
 * MCP 서버 감사 헬퍼(routes/mcp-server-audit) — 라우트의 등록·삭제·거부·URL 차단 지점이 부르는 1줄 래퍼.
 * 각 함수는 auditSecurityEvent 를 한 번, 올바른 action·resourceType·userId 로 부르고 await 하지 않는다.
 * env·url 전체는 details 에 싣지 않는다.
 */
const audit = jest.fn(async (_input: Record<string, unknown>) => undefined);
jest.mock('../../../security/security-audit', () => ({
    auditSecurityEvent: (input: Record<string, unknown>) => audit(input),
    isSsrfBlockedError: jest.requireActual('../../../security/security-audit').isSsrfBlockedError,
}));

import type { Request } from 'express';
import {
    auditMcpServerCreated, auditMcpServerDeleted, auditMcpDeleteDenied,
    auditMcpServerBridgeChanged,
} from '../routes/mcp-server-audit';

function req(user?: { id: string | number; role?: string }): Request {
    return {
        user, ip: '10.1.2.3',
        get: (h: string) => (h.toLowerCase() === 'user-agent' ? 'jest-ua' : undefined),
    } as unknown as Request;
}

const only = (): Record<string, unknown> => {
    expect(audit).toHaveBeenCalledTimes(1);
    return audit.mock.calls[0][0];
};

beforeEach(() => audit.mockClear());

describe('mcp-server-audit', () => {
    it('등록 성공 → mcp_server.create, 서버 id·이름·출처만', () => {
        auditMcpServerCreated(req({ id: 'u-1' }), { id: 'mcp_1', name: 'files', source: 'git_ingest' });
        expect(only()).toEqual({
            action: 'mcp_server.create', userId: 'u-1', resourceType: 'mcp_server', resourceId: 'mcp_1',
            details: { name: 'files', source: 'git_ingest' }, ipAddress: '10.1.2.3', userAgent: 'jest-ua',
        });
    });

    it('삭제 성공 → mcp_server.delete', () => {
        auditMcpServerDeleted(req({ id: 7 }), { id: 'mcp_2', name: 'git' });
        expect(only()).toMatchObject({
            action: 'mcp_server.delete', userId: 7, resourceType: 'mcp_server', resourceId: 'mcp_2', details: { name: 'git' },
        });
    });

    it('삭제 403 → security.authz_denied, resourceType mcp_server', () => {
        auditMcpDeleteDenied(req({ id: 'u-2' }), 'mcp_3');
        expect(only()).toMatchObject({
            action: 'security.authz_denied', userId: 'u-2', resourceType: 'mcp_server', resourceId: 'mcp_3',
        });
    });

    it('관리자 bridge 허용 변경 → mcp_server.sandbox_bridge_changed, 이름·소유자·허용 여부만', () => {
        auditMcpServerBridgeChanged(req({ id: 'a-1', role: 'admin' }), { id: 'mcp_9', name: 'docs', ownerUserId: 'u-5', allowed: true });
        expect(only()).toEqual({
            action: 'mcp_server.sandbox_bridge_changed', userId: 'a-1', resourceType: 'mcp_server', resourceId: 'mcp_9',
            details: { name: 'docs', ownerUserId: 'u-5', allowed: true }, ipAddress: '10.1.2.3', userAgent: 'jest-ua',
        });
    });
});
