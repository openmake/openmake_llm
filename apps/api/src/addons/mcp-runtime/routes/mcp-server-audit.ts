/**
 * MCP 서버 등록·삭제·거부 감사 (S10, 2026-10-22).
 *
 * mcp.routes / mcp-server-drafts.routes 의 각 지점이 1줄로 부르는 래퍼 — 본문은 runtime-ports/audit-port 의
 * recordSecurityAudit(= security/security-audit 의 auditSecurityEvent, 절대 throw 안 함)이고 여기서는 await 하지 않는다(응답에 영향 없음).
 * env·url·command 는 details 에 싣지 않는다 — 서버 id·이름·출처만.
 *
 * @module addons/mcp-runtime/routes/mcp-server-audit
 */
import type { Request } from 'express';
import { recordSecurityAudit } from '../../../runtime-ports/audit-port';

function actor(req: Request) {
    return { userId: req.user?.id, ipAddress: req.ip, userAgent: req.get('user-agent') };
}

/** 등록 성공 — git_ingest 는 draft 승인으로 서버가 활성화된 경우(#1475). */
export function auditMcpServerCreated(req: Request, server: { id: string; name: string; source?: 'git_ingest' }): void {
    void recordSecurityAudit({
        action: 'mcp_server.create', ...actor(req), resourceType: 'mcp_server', resourceId: server.id,
        details: { name: server.name, source: server.source },
    }).catch(() => undefined);
}

export function auditMcpServerDeleted(req: Request, server: { id: string; name?: string }): void {
    void recordSecurityAudit({
        action: 'mcp_server.delete', ...actor(req), resourceType: 'mcp_server', resourceId: server.id,
        details: { name: server.name },
    });
}

/** 삭제 권한 없음(403) — 인가 실패로 남긴다(db-retention 이 AUDIT_AUTHZ_DENIED_RETENTION_DAYS 뒤 지운다). */
export function auditMcpDeleteDenied(req: Request, serverId: string): void {
    void recordSecurityAudit({
        action: 'security.authz_denied', ...actor(req), resourceType: 'mcp_server', resourceId: serverId,
    });
}

/** git ingest draft 승인·거절 권한 없음(403, #1475) — 인가 실패로 남긴다. */
export function auditMcpIngestDenied(req: Request, draftId: string, op: 'ingest_approve' | 'ingest_reject'): void {
    void recordSecurityAudit({
        action: 'security.authz_denied', ...actor(req), resourceType: 'mcp_server', resourceId: draftId,
        details: { op },
    }).catch(() => undefined);
}

/** 관리자 bridge 허용 옵션 변경(2026-11-08 점검 후속) — 서버 이름·소유자·허용 여부만 남긴다. */
export function auditMcpServerBridgeChanged(req: Request, server: { id: string; name: string; ownerUserId: string; allowed: boolean }): void {
    void recordSecurityAudit({
        action: 'mcp_server.sandbox_bridge_changed', ...actor(req), resourceType: 'mcp_server', resourceId: server.id,
        details: { name: server.name, ownerUserId: server.ownerUserId, allowed: server.allowed },
    }).catch(() => undefined);
}
