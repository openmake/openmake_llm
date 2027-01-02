/**
 * MCP 서버 visibility / ownership 권한 검사 pure functions.
 *
 * 모든 함수는 외부 의존 없는 순수 함수 — TDD 가능.
 *
 * 시맨틱 (P6-D2~D4):
 *   - global       : 모두 view, owner=admin → admin 만 delete
 *   - user_private : 본인만 view + delete + start/stop, admin 은 모든 작업 가능
 *   - user_shared  : 모두 view, owner + admin 만 delete/start/stop
 *
 */
import type { UserMcpServerRow } from '../data/mcp-catalog-repository';
import { isAdminRole } from '../../../data/user-manager';

export interface Actor {
    id: string;
    role: 'user' | 'admin' | string;
}

export function canViewServer(actor: Actor, server: UserMcpServerRow): boolean {
    if (server.visibility === 'global' || server.visibility === 'user_shared') return true;
    if (isAdminRole(actor.role)) return true;
    return server.user_id === actor.id;
}

/** 연결 실패에 상대 서버가 남긴 글(오류 본문·stderr)을 볼 수 있는가 — 전역 서버는 관리자만, 사용자 서버는 그 소유자와 관리자 */
export function canSeeFailureText(actor: Actor, server: Pick<UserMcpServerRow, 'user_id' | 'visibility'>): boolean {
    if (isAdminRole(actor.role)) return true;
    return server.visibility !== 'global' && !!actor.id && server.user_id === actor.id;
}

export function canDeleteServer(actor: Actor, server: UserMcpServerRow): boolean {
    if (isAdminRole(actor.role)) return true;
    return server.user_id === actor.id;
}

export function canStartStopServer(actor: Actor, server: UserMcpServerRow): boolean {
    if (isAdminRole(actor.role)) return true;
    return server.user_id === actor.id;
}

/**
 * env(자격증명) 교체 권한 — 소유자 + admin.
 * user_shared 서버라도 공유 대상자는 값을 바꿀 수 없다(조회 권한과 분리).
 */
export function canUpdateServerEnv(actor: Actor, server: UserMcpServerRow): boolean {
    if (isAdminRole(actor.role)) return true;
    return server.user_id === actor.id;
}
