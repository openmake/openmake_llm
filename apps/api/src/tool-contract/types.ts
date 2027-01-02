/**
 * ============================================================
 * MCP Types - Model Context Protocol 타입 정의
 * ============================================================
 *
 * MCP 모듈 전체에서 사용되는 핵심 타입, 인터페이스, 상수를 정의합니다.
 * JSON-RPC 2.0 프로토콜 기반의 요청/응답, 도구, 서버 설정 타입을 포함합니다.
 *
 * @module mcp/types
 * @description
 * - JSON-RPC 2.0 요청/응답/에러/알림 인터페이스
 * - MCP 도구(Tool) 정의, 핸들러, 결과 타입
 * - 외부 MCP 서버 연결 설정 및 상태 타입
 * - 네임스페이스 기반 외부 도구 엔트리 타입
 */


import type { ToolErrorCategory } from './tool-error-classifier';

/**
 * MCP JSON-RPC 2.0 요청 메시지
 *
 * 클라이언트에서 서버로 전송되는 표준 JSON-RPC 요청입니다.
 * MCP 메서드 호출(initialize, tools/list, tools/call 등)에 사용됩니다.
 *
 * @interface MCPRequest
 */
export interface MCPRequest {
    /** JSON-RPC 프로토콜 버전 (항상 '2.0') */
    jsonrpc: '2.0';
    /** 요청 고유 식별자 (응답 매칭용) */
    id: string | number;
    /** 호출할 MCP 메서드명 (예: 'initialize', 'tools/list', 'tools/call') */
    method: string;
    /** 메서드별 파라미터 (선택적) */
    params?: Record<string, unknown>;
}

/**
 * MCP JSON-RPC 2.0 응답 메시지
 *
 * 서버에서 클라이언트로 반환되는 표준 JSON-RPC 응답입니다.
 * result 또는 error 중 하나만 포함됩니다.
 *
 * @interface MCPResponse
 */
export interface MCPResponse {
    /** JSON-RPC 프로토콜 버전 (항상 '2.0') */
    jsonrpc: '2.0';
    /** 원본 요청의 식별자 */
    id: string | number;
    /** 성공 시 결과 데이터 */
    result?: unknown;
    /** 실패 시 에러 정보 */
    error?: MCPError;
}

/**
 * MCP JSON-RPC 에러 객체
 *
 * JSON-RPC 2.0 표준 에러 코드를 사용합니다:
 * - -32700: JSON 파싱 에러
 * - -32601: 메서드를 찾을 수 없음
 * - -32602: 잘못된 파라미터
 * - -32603: 내부 서버 에러
 *
 * @interface MCPError
 */
export interface MCPError {
    /** JSON-RPC 표준 에러 코드 */
    code: number;
    /** 사람이 읽을 수 있는 에러 메시지 */
    message: string;
    /** 추가 에러 정보 (선택적) */
    data?: unknown;
}

/**
 * MCP 도구 정의
 *
 * AI 모델이 호출할 수 있는 도구의 메타데이터를 정의합니다.
 * JSON Schema 형식의 inputSchema로 입력 파라미터를 명세합니다.
 *
 * @interface MCPTool
 */
export interface MCPTool {
    /** 도구 고유 이름 (예: 'web_search', 'fs_read_file') */
    name: string;
    /** 도구 설명 (AI 모델이 도구 선택 시 참고) */
    description: string;
    /** 입력 파라미터 JSON Schema */
    inputSchema: {
        /** 스키마 타입 (항상 'object') */
        type: 'object';
        /** 파라미터 속성 정의 */
        properties: Record<string, unknown>;
        /** 필수 파라미터 이름 목록 */
        required?: string[];
    };
}

/**
 * 실행하지 않은 호출의 종류 — 정책 거절과 서킷 차단. 거절한 자리가 직접 싣는다(결과 글을 되짚어 정하지 않는다, 2026-12-19).
 * - role: 역할 게이트(tool-dispatch) · hook: pre 훅 deny(fail-closed 훅 예외 포함, tool-dispatch) · egress: 반출 관문 — 내부 전용 문맥(tool-dispatch)
 * - args: 위험 인자·작업 폴더 밖 경로 인자(tool-execution-guard 의 BlockedArgError) · ssrf: SSRF 가드에 막힌 주소(주소를 받는 내장 웹 도구)
 * - circuit: 서킷 차단(tool-dispatch — 같은 도구가 반복 실패해 tool-health 가 잠시 막았다). 정책이 아니라 공급자 상태라 잠시 뒤 풀린다 —
 *   화면은 "거절됨"이 아니라 "일시 차단"으로 보이고, 오류 분류(provider·재시도 가능)·서킷 집계(record:false)·모델에게 가는 글은 종전 그대로다.
 * 이름(ToolPolicyDenialKind)은 서킷을 더한 뒤에도 그대로 둔다 — WS 계약·iOS 생성물의 이름이 흔들리지 않게.
 * (값 이름은 WS 계약·iOS 생성물에 그대로 나간다 — Swift 예약어(guard 등)를 피한다.)
 */
export type ToolPolicyDenialKind = 'role' | 'hook' | 'egress' | 'args' | 'ssrf' | 'circuit';

/** 실행하지 않은 호출의 표지(정책 거절·서킷 차단) — 모델에게 가는 글(content)·오류 분류와 따로 간다. 채팅 도구 카드가 "거절됨 · 사유"(서킷은 "일시 차단 · 사유")로 보인다 */
export interface ToolPolicyDenial {
    kind: ToolPolicyDenialKind;
    /**
     * 서킷 차단(circuit)에만 — 막힌 순간 기준 차단이 풀릴 때까지 남은 시간(ms, 0 이상 정수, tool-health 가 계산).
     * 닫힘·반개방·알 수 없음이면 없다. 화면이 "약 N분 뒤 다시"로 보인다(모델에게 가는 글에는 넣지 않는다).
     * 옮겨 실을 때는 tool-denial 의 copyToolPolicyDenial 한 규칙을 거친다(다른 종류·잘못된 값은 버린다).
     */
    retryAfterMs?: number;
}

/**
 * MCP 도구 실행 결과
 *
 * 도구 실행 후 반환되는 콘텐츠 배열입니다.
 * 텍스트, 이미지, 리소스 등 다양한 타입을 포함할 수 있습니다.
 *
 * @interface MCPToolResult
 */
export interface MCPToolResult {
    /** 웹검색류 도구의 구조화 출처(F19.4) — 채팅 경로가 search_sources 이벤트로 내보내고 메시지에 영속한다(모델에는 안 간다) */
    sources?: import('../tools/web-search/types').SearchSourceRef[];
    /** 사용자에게 그대로 보일 답변 조각(모델에는 안 간다) — 최종 답변에 빠져 있으면 끝에 붙이고, 이 호출 하나로 끝나는 턴이면 이것이 답변이다. 실패도 낼 수 있다(이어서 할 일) */
    answer?: string;
    /**
     * 이 호출로 모델이 지침을 불러와 쓰기 시작한 스킬 이름(모델에는 안 간다) — 채팅 경로가 턴 시작에 실린 스킬과 합쳐
     * `skills_activated` 로 다시 보내, 사용 중인 스킬이 화면의 "스킬 활성화" 표시에 바로 보이게 한다.
     */
    activatedSkills?: string[];
    /** 결과 콘텐츠 배열 (하나 이상의 항목 포함) */
    content: Array<{
        /** 콘텐츠 타입: 텍스트, 이미지(base64), 또는 리소스 참조 */
        type: 'text' | 'image' | 'resource';
        /** 텍스트 콘텐츠 (type='text'일 때) */
        text?: string;
        /** Base64 인코딩된 바이너리 데이터 (type='image'일 때) */
        data?: string;
        /** MIME 타입 (type='image' 또는 'resource'일 때) */
        mimeType?: string;
        /** 리소스 참조 (type='resource'일 때) — URI + 직렬화 payload */
        resource?: {
            uri: string;
            mimeType?: string;
            text?: string;
            blob?: string;
        };
    }>;
    /** 에러 발생 여부 (true이면 content에 에러 메시지 포함) */
    isError?: boolean;
    /**
     * 외부 서버와의 연결이 끊긴 실패(내부 전용 — 외부 도구 실행기가 읽는다). `safe` 는 요청을 보내지 못했거나 읽기 전용 도구라
     * 다시 불러도 된다, `unknown` 은 이미 실행됐을 수 있어 다시 보내지 않는다.
     */
    connectionLost?: 'safe' | 'unknown';
    /**
     * 실패 분류 — `ToolRouter.executeTool` 의 fail() 이 `classifyToolError` 결과를 실어 보내는
     * **내부 전용** 필드. 도구 호출 감사(`auditToolCall`)가 읽어 `audit_logs.details` 에 남긴 뒤
     * 응답에서 제거하므로, 도구 소비자(LLM 루프)에게는 노출되지 않는다.
     * 종전에는 이 분류가 OTel span 속성으로만 나가 사후 집계가 불가능했다(문자열 매칭에 의존).
     */
    errorCategory?: ToolErrorCategory;
    /** 실패가 재시도로 해소될 수 있는지 — errorCategory 와 같은 경로·같은 수명. */
    retryable?: boolean;
    /**
     * 정책이 막았거나 서킷이 잠시 막아 실행하지 않은 호출(isError 와 함께만) — 거절한 자리(디스패처·보안 실행기·SSRF 가드를 쓰는 내장 도구)가 싣는다.
     * errorCategory 와 달리 소비자(채팅 실행부)에게 간다 — 도구 카드가 실패와 거절을 가른다. 모델에는 안 간다(글은 content 그대로).
     * 외부 MCP 서버의 결과는 이 필드를 실을 수 없다(디스패처가 받지 않는다) — 외부 API 의 401/403 은 종전대로 실패다.
     */
    denial?: ToolPolicyDenial;
}

/**
 * MCP 서버 정보
 *
 * initialize 메서드 응답으로 반환되는 서버 메타데이터입니다.
 * 서버가 지원하는 capabilities(도구, 리소스, 프롬프트)를 포함합니다.
 *
 * @interface MCPServerInfo
 */
export interface MCPServerInfo {
    /** 서버 이름 */
    name: string;
    /** 서버 버전 */
    version: string;
    /** 서버가 지원하는 기능 */
    capabilities: {
        /** 도구(tools) 기능 지원 여부 */
        tools?: boolean;
        /** 리소스(resources) 기능 지원 여부 */
        resources?: boolean;
        /** 프롬프트(prompts) 기능 지원 여부 */
        prompts?: boolean;
    };
}

/**
 * MCP 도구 핸들러 함수 타입
 *
 * 도구 실행 시 호출되는 비동기 핸들러 함수입니다.
 * 제네릭 타입 T로 도구별 인자 타입을 지정할 수 있습니다.
 *
 * @typeParam T - 도구 입력 인자 타입 (기본값: Record<string, unknown>)
 * @param args - 도구 입력 인자
 * @param context - 사용자 컨텍스트 (선택적, Phase 3에서 추가)
 * @returns 도구 실행 결과
 */
/**
 * 도구 핸들러가 받는 사용자 문맥 — 도구 계약의 일부다(누가 부르는지 없이는 권한 판정이 불가능).
 * 종전에는 MCP 런타임의 `user-sandbox.ts` 에 있었고, 그 런타임이 add-on 으로 나가면서 계약으로 올렸다 (2026-09-19).
 */
export interface UserContext {
    /** 사용자 고유 ID */
    userId: string | number;
    /** 사용자 역할 */
    role: 'admin' | 'user' | 'guest';
    /** 조직 ID (선택적, 멀티 테넌트용) */
    orgId?: string;
    /**
     * 이 턴에 이미 붙은 출처 수(사전 주입 웹검색·통합 출처) — 출처를 내는 도구는 번호를 그 뒤(N+1)부터 매긴다.
     * 없으면 0. 본문 [N] 인용이 턴 시작 출처와 겹치지 않게 하는 채팅 전용 값이다.
     * 값이 있으면(채팅 턴은 0 이어도 싣는다) 출처를 낸 도구가 자기 건수만큼 민다 — 같은 턴의 다음 호출이 이어서 매긴다.
     */
    sourceNumberBase?: number;
    /**
     * 반출 관문(config/egress-policy) — true 면 이 호출 문맥은 내부 전용이다. 디스패처가 자료를 밖으로 보내는 도구
     * (위험 등급 network·external·외부 MCP, 허용 목록 제외)를 실행하지 않는다(노출 필터와 별개인 실행 게이트).
     */
    egressInternalOnly?: boolean;
    /**
     * 감사 근거(하네스 P2 감사 무결성) — 이 호출이 속한 에이전트 작업 id. 도구 호출 감사 행(mcp_tool_call)의 details.taskId 로
     * 실려 작업 단위 감사 조회(GET /api/agent-tasks/:taskId/audit)가 묶는다. 채팅 호출엔 없다.
     */
    auditTaskId?: string;
    /** 감사 근거 — 이 호출에 적용된 승인 정책(all·high-risk·none). 판정 자체는 승인 게이트가 하고 여기는 기록용이다. */
    approvalPolicy?: string;
    /** 감사 근거 — 사람에게 묻지 않고 실행한 까닭이 사용자의 앞선 선택일 때(채팅 "이 대화에서 이 서버 계속 허용"). 물어서 승인받은 호출엔 없다. */
    approvalBasis?: 'chat_server_allowed';
    /** 답변 언어(ko·en …) — 사용자에게 보일 문구(`MCPToolResult.answer`)를 만드는 도구가 쓴다. */
    language?: string;
    /** 이 턴에 사용자가 채팅의 `/이름` 으로 직접 부른 것의 id — 사람이 불러야만 여는 것을 여는 도구가 쓴다. 다음 턴에는 없다. */
    userInvokedIds?: readonly string[];
}

/** 승인을 판정할 때 찾은 호출의 대상 — 실행될 이름(별칭·메타 도구를 푼 뒤)과 그 서버. 실행은 이 이름을 다시 풀지 않고, 이 서버가 아니면 부르지 않는다. */
export interface ToolCallTarget {
    serverId: string;
    toolName: string;
}

/**
 * opts.signal — 호출자(채팅 요청·작업)의 중단 신호(#1474). 다른 도구를 부르는 내장 도구(mcp_call 등)가 그 호출로 넘긴다. 쓰지 않는 핸들러는 무시해도 된다.
 * opts.target — 감싼 호출의 대상을 앞에서 이미 정했으면 그것(다른 도구를 부르는 내장 도구만 쓴다).
 * opts.bindServer — 승인을 거쳤지만 대상을 정하지 못한 호출. 감싼 호출을 부를 때 내 서버 하나를 정하고 거기에만 보낸다(없으면 부르지 않는다).
 */
export type MCPToolHandler<T extends Record<string, unknown> = Record<string, unknown>> = (args: T, context?: UserContext, opts?: { signal?: AbortSignal; target?: ToolCallTarget; bindServer?: boolean }) => Promise<MCPToolResult>;

/**
 * MCP 도구 정의 (메타데이터 + 핸들러)
 *
 * 도구의 메타데이터(MCPTool)와 실행 핸들러(MCPToolHandler)를 묶은 타입입니다.
 * builtInTools 배열에 등록하여 ToolRouter에서 사용합니다.
 *
 * @typeParam T - 도구 입력 인자 타입 (기본값: Record<string, unknown>)
 * @interface MCPToolDefinition
 */
export interface MCPToolDefinition<T extends Record<string, unknown> = Record<string, unknown>> {
    /** 도구 메타데이터 (이름, 설명, 입력 스키마) */
    tool: MCPTool;
    /** 도구 실행 핸들러 함수 */
    handler: MCPToolHandler<T>;
    /**
     * 결과가 자료가 아니라 모델이 따를 지침이다(사용자가 설치한 스킬 본문 등) — 길이 상한이 넉넉하고, 에이전트 작업에서
     * 데이터로 감싸거나 오래됐다고 접지 않는다. 내장 도구만 선언할 수 있다(외부 서버의 결과는 늘 자료다).
     */
    returnsInstructions?: boolean;
    /**
     * 부를 때마다 다른 페이지(또는 같은 페이지의 다음 부분)를 읽는다 — 인자를 바꿔 여러 번 부르는 것이 조사의 정상 진행이라
     * 인자 무관 반복 가드(같은 도구 N회 → 마무리 유도)에서 뺀다. 같은 인자 반복은 doom-loop 가드가 그대로 막는다.
     * 내장 도구만 선언할 수 있다.
     */
    readsPages?: boolean;
}

// ===== 외부 MCP 서버 관련 타입 =====

/**
 * MCP 서버 전송 방식
 *
 * 외부 MCP 서버와의 통신 프로토콜을 지정합니다:
 * - 'stdio': 자식 프로세스의 표준 입출력 (로컬 서버용)
 * - 'sse': Server-Sent Events (HTTP 기반 단방향 스트리밍)
 * - 'streamable-http': Streamable HTTP (양방향 HTTP 스트리밍)
 */
export type MCPTransportType = 'stdio' | 'sse' | 'streamable-http';

/**
 * 외부 MCP 서버 설정
 *
 * DB(mcp_servers 테이블)에 저장되는 외부 MCP 서버 연결 설정입니다.
 * transport_type에 따라 stdio 또는 sse/http 관련 필드를 사용합니다.
 *
 * @interface MCPServerConfig
 */
export interface MCPServerConfig {
    /** 서버 고유 ID (UUID) */
    id: string;
    /** 서버 고유 이름 (ToolRouter에서 네임스페이스로 사용) */
    name: string;
    /** 전송 프로토콜 (stdio, sse, streamable-http) */
    transport_type: MCPTransportType;
    /** stdio 전용: 실행할 명령어 (예: 'node', 'python') */
    command?: string;
    /** stdio 전용: 명령어 인자 (예: ['server.js', '--port', '3000']) */
    args?: string[];
    /** stdio 전용: 자식 프로세스에 전달할 환경 변수 */
    env?: Record<string, string>;
    /** sse/http 전용: 서버 접속 URL */
    url?: string;
    /** 서버 활성화 여부 (false이면 연결하지 않음) */
    enabled: boolean;
    /** 서버 생성 시각 (ISO 8601) */
    created_at: string;
    /** 서버 수정 시각 (ISO 8601) */
    updated_at: string;
    /** 카탈로그 템플릿 ID (mcp_server_catalog.id 참조) */
    catalog_template_id?: string;
    /**
     * stdio docker 샌드박스 정책 ('full'=bridge | 'none'=--network none | 'host'=비격리 호스트 실행). DB sandbox_network 컬럼.
     * 사용자 소유 서버의 full/host 는 런타임이 egress 프록시 경유로 집행한다(MCP_SANDBOX_USER_EGRESS).
     */
    sandbox_network?: 'full' | 'none' | 'host';
    /** 관리자가 bridge 네트워크를 허용한 사용자 소유 서버 — DB sandbox_bridge_allowed, 기본 false */
    sandbox_bridge_allowed?: boolean;
    /** 채팅 자동 노출 도구 화이트리스트(순서=우선순위, 카탈로그 tool_allowlist 유래). 미정의=전체 노출. REST 직접 실행 미적용 */
    tool_allowlist?: string[];
    /** 소유 사용자 — 있으면 원격 transport 에 사용자×서버 단위 OAuth provider 를 붙인다(전역 서버는 없음) */
    user_id?: string;
    /** 확장 매니페스트가 선언한 서버 키(manifest_meta.serverKey) — 도구 이름 별칭 해석용 */
    alias_server_key?: string;
    /** 이 서버를 설치한 확장 이름(manifest_meta.extensionName) — 도구 이름 별칭 해석용 */
    alias_extension_name?: string;
    /** 설치를 마치려고 한 번 띄우는 것(DB 에 없는 값) — 샌드박스의 메모리 상한과 연결 제한만 올린다 */
    installing?: boolean;
    /** 이번 시작의 ID(DB 에 없는 값) — 컨테이너에 라벨로 붙는다 */
    startId?: string;
}

/**
 * 외부 MCP 서버 연결 상태
 *
 * ExternalMCPClient의 현재 연결 상태를 나타냅니다.
 * MCPServerRegistry에서 전체 서버 상태 모니터링에 사용됩니다.
 *
 * @interface MCPConnectionStatus
 */
export interface MCPConnectionStatus {
    /** 서버 고유 ID */
    serverId: string;
    /** 서버 표시 이름 */
    serverName: string;
    /** 연결 상태: 미연결, 연결중, 연결됨, 에러 */
    status: 'disconnected' | 'connecting' | 'connected' | 'error';
    /** 검색된 도구 수 */
    toolCount: number;
    /** 마지막 ping 시각 (ISO 8601) */
    lastPing?: string;
    /** 에러 메시지 (status='error'일 때) */
    error?: string;
    /** 연결은 됐지만 도구 호출이 로그인에서 막혔다 — 연결 실패 원인 코드(`auth_required` 등)와 같은 값 */
    signInCode?: string;
}

/**
 * 네임스페이스가 적용된 외부 도구 엔트리
 *
 * ToolRouter 내부에서 외부 도구를 관리할 때 사용하는 래퍼 타입입니다.
 * namespacedName("서버명::도구명") 형식으로 내장 도구와 구분합니다.
 *
 * @interface ExternalToolEntry
 */
export interface ExternalToolEntry {
    /** 소속 서버 ID */
    serverId: string;
    /** 소속 서버 이름 */
    serverName: string;
    /** 원본 도구 이름 (외부 서버에서의 이름) */
    originalName: string;
    /** 네임스페이스 적용된 이름 ("serverName::originalName" 형식) */
    namespacedName: string;
    /** 원본 도구 메타데이터 */
    tool: MCPTool;
    /** 확장 매니페스트가 선언한 서버 키 — 도구 이름 별칭 해석용 */
    aliasServerKey?: string;
    /** 이 서버를 설치한 확장 이름 — 도구 이름 별칭 해석용 */
    aliasExtensionName?: string;
}

/**
 * 네임스페이스 구분자 상수
 *
 * 외부 도구명에서 서버명과 도구명을 구분하는 구분자입니다.
 * 예: "postgres::query" → 서버명="postgres", 도구명="query"
 *
 * @constant
 */
export const MCP_NAMESPACE_SEPARATOR = '::';
