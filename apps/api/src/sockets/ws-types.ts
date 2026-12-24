/**
 * WebSocket 타입 정의
 * @module sockets/ws-types
 */
import { WebSocket } from 'ws';
import type { BridgeAuthFailure } from '../config/local-bridge';

/**
 * WebSocket 수신 메시지 인터페이스
 * 클라이언트에서 서버로 전송되는 모든 메시지 유형의 통합 타입입니다.
 */
export interface WSMessage {
    type: string;
    message?: string;
    model?: string;
    nodeId?: string;
    history?: Array<{ role: string; content: string; images?: string[] }>;
    images?: string[];
    docId?: string;
    sessionId?: string;
    anonSessionId?: string;
    userId?: string;
    /** 켜진 채팅 모드(add-on) — add-on id → true (chat-modes.collectActiveModes) */
    modes?: Record<string, boolean>;
    /** 사용자가 웹 검색을 명시적으로 활성화했는지 여부 */
    webSearch?: boolean;
    /** 이미지 생성 모드 — ON 이면 메시지를 프롬프트로 이미지를 직접 생성 (오케스트레이터 image.generate 직접 실행) */
    imageMode?: boolean;
    /** 아티팩트 모드 — ON 이면 모델이 <artifact> 산출물을 생성하도록 유도 (wantsArtifact 강제) */
    artifactMode?: boolean;
    thinkingMode?: boolean;
    /**
     * 추론 강도 — thinkingMode=true 일 때만 의미. 미지정이면 'high' 로 간주(기존 동작).
     * 모델별 지원값 차이(qwen3.8 은 high 거절)는 서버가 config/reasoning-effort 로 정규화한다.
     */
    thinkingLevel?: 'low' | 'medium' | 'high';
    /**
     * 메시지 본문을 conversation_messages 에 저장할지 여부.
     * 기본 true (생략 시 저장). false 면 본문은 저장하지 않고
     * conversation_audit_log 에 메타만 기록한다.
     * settings.html 의 saveHistoryToggle UI 와 연결.
     */
    saveHistory?: boolean;
    /** Local Bridge (Cowork D1a) — bridge_hello 등록 필드 */
    deviceId?: string;
    label?: string;
    folderName?: string;
    /** bridge_hello — 연결이 속한 PC 식별자(폴더별 연결이 공유) · 지원 요청 종류 목록 */
    hostId?: string;
    capabilities?: unknown;
    /** bridge_hello — 인증 실패 시 사유를 실어 닫아도 되는 새 코어(2026-10-06). 없으면 종전대로 오류만 보낸다 */
    authClose?: boolean;
    /** bridge_hello — 연결한 프로세스의 난수(재연결해도 같다, 2026-11-19). 서버가 64자 이하 문자열만 받는다 */
    instanceId?: unknown;
    /** Local Bridge — bridge_event(기기→서버 단방향 알림) 종류·값. browser_control 의 user=true 는 사용자가 브라우저를 넘겨받음 */
    kind?: string;
    user?: boolean;
    /** Local Bridge — bridge_result 상관관계·결과 */
    reqId?: string;
    result?: Record<string, unknown>;
    /**
     * 장기 메모리 자동 추출 여부.
     * 기본 true (생략 시 추출). false 면 MemoryService 호출 자체 스킵.
     * settings.html 의 memoryLearningToggle UI 와 연결, saveHistory 와 독립.
     */
    memoryLearning?: boolean;
    enabledTools?: Record<string, boolean>;
    /**
     * 첨부 파일 목록 (2026-06-12 전체 파일 타입 허용).
     * 텍스트 파일은 content 에 UTF-8 디코드 내용 포함 (fileContext 주입용),
     * 문서 바이너리(PDF/docx/xlsx/pptx 등)는 data 에 base64 원본 포함 → 백엔드 doc-extractor 가 content 로 추출,
     * 그 외 바이너리는 content/data 없이 name/type/size 메타만 전달.
     * 이미지는 content 없이 images(base64 vision) 경로로 별도 전송.
     * truncated: 클라이언트가 전송 전 캡으로 내용을 절단했음 (절단 안내문 부착용).
     */
    files?: Array<{ id: string; name: string; type: string; content?: string; data?: string; size?: number; truncated?: boolean }>;
    userRole?: string;
    /** 사용자 선호 언어 (설정 페이지에서 선택) — 핸들러가 지원 언어 코드만 받는다(그 밖은 설정 없음, normalizeLanguagePreference) */
    language?: string;
    /** 화면 언어(웹 UI 로케일) — 오류 안내(error 이벤트 message)의 언어만 정한다. 답변 언어에는 쓰지 않는다 (2026-12-05) */
    uiLanguage?: string;
    /** 구조화된 출력 형식 ('json' 또는 JSON Schema 객체) */
    format?: 'json' | Record<string, unknown>;
    /** Phase A (2026-05-26): 응답 스타일 (concise/default/verbose) */
    style?: 'concise' | 'default' | 'verbose';
    /** Phase 2 Custom Agent (2026-05-26): 사용자 정의 agent id */
    userAgentId?: string;
    /** 클라이언트 표면 — 'ios' 면 좁은 화면용 답변 형식 지시를 덧붙인다 (2026-08-18) */
    client?: 'ios';
    /** 채팅 도구 승인 카드를 그리는 클라이언트(W3 S3) — 웹 채팅만 true 를 보낸다 */
    approvalCards?: boolean;
    /** 맡긴 에이전트 작업의 카드를 그리는 클라이언트 — 웹 채팅만 true 를 보낸다(confirmed-delegation) */
    taskCards?: boolean;
    /** 사용자가 작성창에서 고른 에이전트 작업 승인 모드 — 이 턴에 서버가 맡기는 작업에 쓴다. 고른 적 없으면 보내지 않는다 */
    taskApprovalPolicy?: string;
    /** 비교 모드(두 모델 동시 답변) 패널 식별자. 같은 사용자의 스트림 키에 접미사로 붙어 레인별로 독립 스트림을 가진다. 형식 `^[a-z0-9_-]{1,16}$`, 그 외는 무시(레인 없음). (2026-09-09) */
    lane?: string;
    /**
     * resume 커서(F19.11) — 마지막으로 받은 스트림 식별자와 순번. 같은 스트림이면 그 뒤 이벤트만 재생받는다.
     * chat 에서는 새 생성의 식별자를 클라이언트가 정한다(UUID v4, 2026-10-29) — 형식이 틀리면 서버가 발급한다.
     */
    streamId?: string;
    afterSeq?: number;
    /** resume — true 면 streamId 가 등록된 스트림과 정확히 같을 때만 붙는다(아니면 아무것도 바꾸지 않고 resume_none). 2026-10-29 */
    exact?: boolean;
    /** 통합(add-on)별 외부 컨텍스트 참조 — add-on id → 참조. 컴포저의 컨텍스트 선택기가 보낸다 */
    contextRefs?: Record<string, { id: string; title: string }>;
    /** Phase 3.4 (2026-05-26): 메시지 편집 분기 — 새 session 의 부모 추적 */
    branchFromSessionId?: string;
    branchFromMessageId?: string;
    [key: string]: unknown;
}

/**
 * 확장 WebSocket 인터페이스
 * 인증 정보, 생성 중단 컨트롤러, 하트비트 상태를 포함합니다.
 */
export interface ExtendedWebSocket extends WebSocket {
    _authenticatedUserId: string | null;
    _authenticatedUserRole: 'admin' | 'user' | 'guest';
    _abortController: AbortController | null;
    /** 🔒 Phase 2: heartbeat alive 플래그 */
    _isAlive: boolean;
    _authTokenExpiresAtMs?: number | null;
    _authTokenIssuedAtMs?: number | null;
    _authTokenJti?: string | null;
    _authTokenFingerprint?: string | null;
    _authMethod?: 'cookie' | 'bearer' | 'none';
    /** API key 인증 시 그 키의 스코프(브리지 등록 게이트) — 빈 키는 []. JWT/쿠키 인증은 undefined. */
    _apiKeyScopes?: string[];
    /** API key 인증 시 그 키의 id — 키를 폐기하면 이 키로 등록한 브리지 연결을 닫는다. */
    _apiKeyId?: string;
    /** API key 인증 실패 사유(ws-auth) — 게스트로 떨어진 브리지 연결을 닫을 때 쓴다. */
    _authFailure?: BridgeAuthFailure;
    _clientIp?: string;
    /** 연결 단계 오류 안내의 언어 — 연결 주소의 화면 언어 쿼리, chat 의 uiLanguage 로 갱신(ws-connection-locales) */
    _noticeLanguage?: string;
    _connectedAtMs?: number;
    _lastActivityAtMs?: number;
    _messageCount?: number;
    _messageTimestamps?: number[];
    _lastExpiryWarningAtMs?: number;
    /** AnalyticsSystem 세션 식별자(WS 연결=세션). 세션 길이·세션당 쿼리 집계용. */
    _analyticsSessionId?: string;
}
