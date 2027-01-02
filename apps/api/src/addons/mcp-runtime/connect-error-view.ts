/**
 * 연결 실패를 보는 사람에 맞춘다 — 상대 서버가 남긴 글(오류 본문·stderr)은 관리자와 서버 로그에만 남긴다.
 * 그 밖의 사람에게는 원인 코드와 정해진 글만 나간다. 화면은 코드를 제 언어의 글로 보인다.
 *
 * @module mcp/connect-error-view
 */
import type { McpConnectFailureDetails } from '@openmake/shared-types';
import { UPSTREAM_FAILED_STATUS } from '../../config/constants';
import { AppError } from '../../utils/error-handler';
import { classifyConnectError, parseConnectError, type ClassifiedConnectError } from './connect-error';

export const CONNECT_FAILED_TEXT = 'MCP 서버에 연결하지 못했습니다';
const CONNECT_FAILED_CODE = 'MCP_CONNECT_FAILED';

/** 목록의 connectionError — 코드는 따로 나가므로 관리자가 아니면 비운다 */
export const failureTextFor = (isAdmin: boolean, failure: ClassifiedConnectError | null): string | null => (isAdmin ? failure?.message ?? null : null);

/** 연결 요청이 던진 것. 우리가 거절한 것(권한·정책·꺼 둠)은 그대로 둔다 */
export function connectFailureFor(isAdmin: boolean, error: unknown): unknown {
    if (isAdmin || (error instanceof AppError && error.code !== CONNECT_FAILED_CODE)) return error;
    const details: McpConnectFailureDetails = { connectCode: classifyConnectError(error).code };
    return new AppError(CONNECT_FAILED_TEXT, UPSTREAM_FAILED_STATUS, true, CONNECT_FAILED_CODE, details);
}

/** 연결 상태의 error */
export function connectionStatusFor<T extends { error?: string }>(isAdmin: boolean, status: T, remote: boolean): T & { errorCode?: string } {
    if (isAdmin || !status.error) return status;
    return { ...status, error: CONNECT_FAILED_TEXT, errorCode: classifyConnectError(new Error(status.error), { remote }).code };
}

/** 인스턴스 이력의 사유 글 — 실패(crashed)는 `[코드]`, 나머지는 우리가 적은 머리말만 */
export function instanceNoteFor(isAdmin: boolean, status: string, note: string | null): string | null {
    if (isAdmin || !note) return note;
    return status === 'crashed' ? `[${parseConnectError(note)?.code ?? 'unknown'}]` : note.split(':')[0];
}
