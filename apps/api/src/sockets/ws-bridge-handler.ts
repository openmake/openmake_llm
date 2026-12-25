/**
 * Local Bridge WS 핸들러 (Cowork D1a) — 데스크톱 로컬 실행기 등록·도구 결과 수신.
 * handler.ts 의 메시지 스위치에서 위임(파일 크기 가드 분리). 인증 필수(게스트 거부),
 * 등록 상한은 유저당 PC 수(LOCAL_BRIDGE.MAX_DEVICES)와 PC 당 폴더 수.
 * 같은 deviceId 재등록은 기존 연결이 확인 ping 에 응답하면 거절(1008 device_conflict)하고, 응답하지 않으면 대체한다(2026-11-19).
 * 등록되지 않은 소켓(확인 대기 중·거절됨·대체돼 밀려남)의 bridge_event·bridge_result 는 아무것도 하지 않는다 —
 * hello 처리가 확인을 기다리는 동안 같은 소켓의 다음 프레임이 먼저 처리되기 때문이다.
 *
 * @module sockets/ws-bridge-handler
 */
import type { WebSocket } from 'ws';
import type { WSMessage, ExtendedWebSocket } from './ws-types';
import { getLocalBridgeRegistry, normalizeCapabilities, type BridgeResult } from '../services/local-bridge/registry';
import {
    LOCAL_BRIDGE, BRIDGE_AUTH_FAILURE_MESSAGES, BRIDGE_AUTH_RETRYABLE, BRIDGE_CLOSE_CODES, BRIDGE_DEVICE_CONFLICT_MESSAGE, BRIDGE_DEVICE_CONFLICT_REASON,
} from '../config/local-bridge';
import { apiKeyHasScope, API_KEY_SCOPES } from '../config/api-key-scopes';

/** hello 처리(생존 확인)가 진행 중인 소켓 — 같은 소켓의 hello 가 또 오면 무시한다(진행 중인 확인 하나만). */
const helloInFlight = new WeakSet<WebSocket>();

/** bridge_hello.instanceId — 64자 이하 문자열만(앞뒤 공백 제거). 그 밖에는 없는 것으로 본다(옛 기기와 같다). */
function sanitizeInstanceId(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const v = raw.trim();
    return v && v.length <= 64 ? v : undefined;
}

/** 오류 프레임 — code 로 앱이 제 언어의 글을 고른다. 연결을 닫을 때는 닫는 사유와 같은 값이다. 옛 앱은 message 만 읽는다. */
function sendBridgeError(ws: WebSocket, code: string, message: string): void {
    ws.send(JSON.stringify({ type: 'error', code, message }));
}

export async function handleBridgeMessage(ws: WebSocket, msg: WSMessage): Promise<void> {
    const extWs = ws as ExtendedWebSocket;
    const userId = extWs._authenticatedUserId;
    if (!userId) {
        // 인증 실패(키 폐기·만료·비활성, 계정 비활성)로 게스트가 된 연결 — 사유를 알아듣는 새 코어(hello.authClose)는
        // 사유를 실어 닫는다. 구버전 앱은 닫으면 짧은 간격으로 계속 다시 연결하므로 종전대로 오류만 보내고 열어 둔다.
        const reason = extWs._authFailure ?? 'api_key_invalid';
        if (msg.type === 'bridge_hello' && msg.authClose === true) {
            sendBridgeError(ws, reason, BRIDGE_AUTH_FAILURE_MESSAGES[reason]);
            const code = BRIDGE_AUTH_RETRYABLE.has(reason) ? BRIDGE_CLOSE_CODES.TRY_AGAIN_LATER : BRIDGE_CLOSE_CODES.POLICY;
            try { ws.close(code, reason); } catch { /* already closing */ }
            return;
        }
        sendBridgeError(ws, reason, '로컬 브리지는 로그인이 필요합니다');
        return;
    }
    if (!LOCAL_BRIDGE.ENABLED) {
        sendBridgeError(ws, 'local_executor_disabled', '로컬 실행 기능이 비활성화되어 있습니다 (LOCAL_EXECUTOR_ENABLED)');
        return;
    }
    // 브리지는 API key 연결만 받는다 — Companion·CLI 가 이 경로다(ws-auth 는 API key 연결에 항상
    // 스코프 배열을 싣는다: 빈 키는 []). JWT/쿠키 연결(_apiKeyScopes=undefined)로 등록하던 것은
    // 구 Electron 데스크톱 앱뿐이었고, macOS 는 네이티브 컴패니언만 지원하므로(2026-09-11) 거부한다.
    if (extWs._apiKeyScopes === undefined) {
        sendBridgeError(ws, 'bridge_api_key_required', '로컬 실행은 OpenMake 데스크톱 앱 또는 CLI 로만 연결할 수 있습니다 — bridge 스코프 API key 로 접속하세요');
        try { ws.close(1008, 'bridge_api_key_required'); } catch { /* already closing */ }
        return;
    }
    // API key 연결이면 bridge 스코프 필수 — 스코프 없는(예: chat 전용) 키의 브리지 등록 차단.
    if (!apiKeyHasScope(extWs._apiKeyScopes, API_KEY_SCOPES.BRIDGE)) {
        sendBridgeError(ws, 'bridge_scope_required', `이 API key 는 '${API_KEY_SCOPES.BRIDGE}' 스코프가 없습니다 — bridge 스코프 키를 발급하세요`);
        try { ws.close(1008, 'bridge_scope_required'); } catch { /* already closing */ }
        return;
    }
    const registry = getLocalBridgeRegistry();
    if (msg.type === 'bridge_hello') {
        const deviceId = typeof msg.deviceId === 'string' && msg.deviceId.trim() ? msg.deviceId.trim().slice(0, 64) : 'unknown';
        const label = typeof msg.label === 'string' && msg.label.trim() ? msg.label.trim().slice(0, 120) : deviceId;
        const folderName = typeof msg.folderName === 'string' ? msg.folderName.trim().slice(0, 200) : '';
        // hostId·capabilities 는 2026-10-04 추가 필드 — 보내지 않는 구버전은 레지스트리가 현행대로 처리한다.
        const hostId = typeof msg.hostId === 'string' && msg.hostId.trim() ? msg.hostId.trim().slice(0, 64) : undefined;
        const capabilities = normalizeCapabilities(msg.capabilities);
        const instanceId = sanitizeInstanceId(msg.instanceId);
        if (helloInFlight.has(ws)) return;
        helloInFlight.add(ws);
        let outcome;
        try {
            outcome = await registry.registerChecked({ userId, deviceId, label, folderName, hostId, instanceId, capabilities, ws, connectedAt: Date.now(), apiKeyId: extWs._apiKeyId });
        } finally {
            helloInFlight.delete(ws);
        }
        if (outcome === 'closed') return;
        if (outcome === 'conflict') {
            sendBridgeError(ws, BRIDGE_DEVICE_CONFLICT_REASON, BRIDGE_DEVICE_CONFLICT_MESSAGE);
            try { ws.close(BRIDGE_CLOSE_CODES.POLICY, BRIDGE_DEVICE_CONFLICT_REASON); } catch { /* already closing */ }
            return;
        }
        if (outcome === 'limit') {
            sendBridgeError(ws, 'bridge_device_limit', `브리지 디바이스 상한(${LOCAL_BRIDGE.MAX_DEVICES}대)을 초과했습니다 — 다른 디바이스 연결을 해제하세요`);
            // 미등록 소켓을 열어두면 좀비로 남아 MAX_CONNECTIONS_PER_USER 만 갉아먹는다 — 명시 종료.
            try { ws.close(1008, 'bridge_device_limit'); } catch { /* already closing */ }
            return;
        }
        ws.send(JSON.stringify({ type: 'bridge_ready', deviceId }));
        // 이 기기를 기다리던 작업을 이어서 실행한다 — 등록 응답을 막지 않는다(실패는 주차 스윕이 다시 시도).
        void import('../services/agent-task/device-wait').then((m) => m.resumeDeviceWaitingTasks(userId)).catch(() => undefined);
        return;
    }
    // bridge_event — 기기→서버 단방향 알림(2026-10-05 추가 프레임). 지금은 브라우저 제어권(browser_control)뿐이고 응답하지 않는다.
    // 돌려받으면(user=false) 넘겨받기로 멈춘 그 사용자의 작업을 재개한다(실패는 주차 스윕이 다시 시도).
    // 등록되지 않은 소켓의 프레임은 버린다(머리 주석). 등록된 소켓의 deviceId 를 결과 발신자 검증에 쓴다.
    const senderDeviceId = registry.getDeviceIdByWs(userId, ws);
    if (senderDeviceId === null) return;
    if (msg.type === 'bridge_event') {
        if (msg.kind !== 'browser_control' || typeof msg.user !== 'boolean') return;
        registry.setBrowserUserControl(userId, ws, msg.user);
        if (!msg.user) void import('../services/agent-task/browser-takeover').then((m) => m.resumeBrowserTakeoverTasks(userId)).catch(() => undefined);
        return;
    }
    // bridge_result — reqId 상관관계 해소 (소유 검증은 레지스트리가 수행). 발신 소켓의
    // deviceId 를 함께 넘겨 요청을 라우팅한 디바이스와 일치하는지 검증(교차 디바이스 주입 차단).
    if (typeof msg.reqId === 'string' && msg.result && typeof msg.result === 'object') {
        registry.handleResult(userId, msg.reqId, msg.result as unknown as BridgeResult, senderDeviceId);
    }
}

/**
 * 하트비트가 키 만료로 끊는 연결이 등록된 브리지면 사유(api_key_expired)를 실어 닫고 true — 앱이 만료를 알 수 있다.
 * 브리지가 아니면 아무것도 하지 않고 false(호출부가 종전대로 terminate 한다).
 */
export function closeExpiredBridge(ws: WebSocket): boolean {
    const userId = (ws as ExtendedWebSocket)._authenticatedUserId;
    if (!userId || getLocalBridgeRegistry().getDeviceIdByWs(userId, ws) === null) return false;
    try { ws.close(BRIDGE_CLOSE_CODES.POLICY, 'api_key_expired'); } catch { /* already closing */ }
    return true;
}
