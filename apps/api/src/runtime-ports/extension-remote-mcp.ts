/**
 * 확장 번들 원격 MCP 관리 등록 포트(P8) — MCP 런타임 add-on 의 승인·연결 경로가 Base 의 같은 검사를 부르는 길.
 *
 * 판정·기록은 Base(services/extensions/remote-mcp-registration)에 있고 add-on 은 이 포트만 안다(Base 내부 직접 import 금지).
 *
 * @module runtime-ports/extension-remote-mcp
 */
export { EXTENSION_REMOTE_MCP_CODES } from '../config/extension-remote-mcp';
export { extensionNetworkOpen } from '../services/extensions/extension-network';
export {
    checkExtensionRemoteMcp,
    readRemoteRegistration,
    verifyRemoteRegistrationUrl,
    type RemoteMcpCheckResult,
    type ExtensionRemoteMcpInput,
} from '../services/extensions/remote-mcp-registration';
