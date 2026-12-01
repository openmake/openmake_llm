/**
 * 확장 MCP 서버 정책 포트 — 승인 대기 서버를 켜는 add-on 이 쓰는 차단 코드와 정적 위험 판정(Base 내부 직접 import 금지).
 *
 * @module runtime-ports/extension-mcp-server-policy
 */
export { EXTENSION_MCP_SERVER_BLOCKED_CODE } from '../config/extension-mcp-server-policy';
/** 실행 명령의 정적 위험 판정 — 승인 대기 서버를 켜기 전에 본다 */
export { isBlockedByConvention, type ConventionFinding } from '../install/command-rules';
