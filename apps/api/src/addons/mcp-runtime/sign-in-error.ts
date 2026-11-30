/**
 * 로그인 시작 실패 — 상대가 준 본문(HTML 등)은 사용자에게 보내지 않고 사유 코드와 할 일만 알린다(원문은 로그).
 *
 * @module addons/mcp-runtime/sign-in-error
 */
import { RegistrationRejectedError } from '@modelcontextprotocol/client';
import { UPSTREAM_FAILED_STATUS } from '../../config/constants';
import { MCP_SIGN_IN_UNSUPPORTED_RE } from '../../config/mcp-connect-errors';
import { AppError } from '../../utils/error-handler';
import { classifyConnectError } from './connect-error';

const SIGN_IN_MESSAGES = {
    MCP_SIGN_IN_UNSUPPORTED: '이 서버는 브라우저 로그인을 받지 않습니다. 접속 키가 필요한 서버이거나 관리자가 먼저 등록해야 하는 서버일 수 있습니다.',
    MCP_SIGN_IN_UNREACHABLE: '로그인 서버에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
    MCP_SIGN_IN_FAILED: '로그인 서버가 요청을 받아들이지 않았습니다. 잠시 뒤 다시 시도해 주세요.',
} as const;

export class McpSignInError extends AppError {
    constructor(code: keyof typeof SIGN_IN_MESSAGES) {
        super(SIGN_IN_MESSAGES[code], UPSTREAM_FAILED_STATUS, true, code);
        this.name = 'McpSignInError';
    }
}

/** 클라이언트 등록 요청이 거절됐다 — 5xx 는 등록을 안 받는 것이 아니라 잠깐의 장애다 */
const registrationRefused = (e: unknown): boolean => e instanceof RegistrationRejectedError && e.status < 500;

export function signInError(e: unknown): McpSignInError {
    if (registrationRefused(e) || (e instanceof Error && MCP_SIGN_IN_UNSUPPORTED_RE.test(e.message))) return new McpSignInError('MCP_SIGN_IN_UNSUPPORTED');
    const { code } = classifyConnectError(e);
    return new McpSignInError(code === 'unreachable' || code === 'timeout' ? 'MCP_SIGN_IN_UNREACHABLE' : 'MCP_SIGN_IN_FAILED');
}
