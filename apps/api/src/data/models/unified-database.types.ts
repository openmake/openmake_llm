/**
 * Unified Database - 엔티티 타입 및 인터페이스 정의
 *
 * 모든 도메인 엔티티의 TypeScript 인터페이스를 정의합니다.
 * unified-database.ts에서 re-export됩니다.
 *
 * @module data/models/unified-database.types
 */
import type { AgentTaskStepDenial } from '../../services/agent-task/step-denial';

/**
 * 사용자 엔티티 인터페이스
 * @interface User
 */
export interface User {
    /** 사용자 고유 식별자 (숫자 문자열) */
    id: string;
    /** 로그인 사용자명 (이메일과 동일) */
    username: string;
    /** bcrypt 해시된 비밀번호 */
    password_hash: string;
    /** 이메일 주소 (선택적) */
    email?: string;
    /** 사용자 역할 - admin: 관리자, user: 일반, guest: 게스트 */
    role: 'admin' | 'user' | 'guest';
    /** 계정 생성 일시 (ISO 8601) */
    created_at: string;
    /** 마지막 정보 수정 일시 (ISO 8601) */
    updated_at: string;
    /** 마지막 로그인 일시 (ISO 8601) */
    last_login?: string;
    /** 계정 활성화 상태 */
    is_active: boolean;
    /** 사용자별 영구 system prompt 지시문 (claude.ai Custom Instructions 동등). 매 chat 요청 시 system prompt 앞에 prepend. NULL/빈문자열은 미적용. 최대 길이는 CUSTOM_INSTRUCTIONS_MAX_CHARS env (default 4000) */
    custom_instructions?: string | null;
}

/**
 * 대화 세션 엔티티 인터페이스
 * @interface ConversationSession
 */
export interface ConversationSession {
    /** 세션 고유 식별자 (UUID) */
    id: string;
    /** 소유 사용자 ID (FK → users.id) */
    user_id?: string;
    /** 대화 제목 */
    title: string;
    /** 세션 생성 일시 (ISO 8601) */
    created_at: string;
    /** 마지막 업데이트 일시 (ISO 8601) */
    updated_at: string;
    /** 세션 메타데이터 (모델 정보, 설정 등 JSONB) */
    metadata?: Record<string, unknown> | null;
}

/**
 * 대화 메시지 엔티티 인터페이스
 * @interface ConversationMessage
 */
export interface ConversationMessage {
    /** 메시지 고유 식별자 (SERIAL) */
    id: number;
    /** 소속 세션 ID (FK → conversation_sessions.id) */
    session_id: string;
    /** 메시지 발화자 역할 */
    role: 'user' | 'assistant' | 'system';
    /** 메시지 본문 */
    content: string;
    /** 응답 생성에 사용된 모델명 */
    model?: string;
    /** 응답 생성에 사용된 에이전트 ID */
    agent_id?: string;
    /** AI의 사고 과정 (thinking mode 응답) */
    thinking?: string;
    /** 사용된 토큰 수 */
    tokens?: number;
    /** 응답 생성 시간 (밀리초) */
    response_time_ms?: number;
    /** 메시지 생성 일시 (ISO 8601) */
    created_at: string;
}

// ============================================
// Deep Research 인터페이스
// ============================================

export type ResearchStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
export type ResearchDepth = 'quick' | 'standard' | 'deep';

export interface ResearchSession {
    id: string;
    user_id?: string;
    topic: string;
    status: ResearchStatus;
    depth: ResearchDepth;
    progress: number;
    summary?: string;
    key_findings?: string[];
    sources?: string[];
    created_at: string;
    updated_at: string;
    completed_at?: string;
}

export interface ResearchStep {
    id: number;
    session_id: string;
    step_number: number;
    step_type: string;
    query?: string;
    result?: string;
    sources?: string[];
    status: string;
    created_at: string;
}

// ============================================
// 자율 에이전트 작업 (Agent Task) 인터페이스
// ============================================

export type AgentTaskStatus = 'pending' | 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';

export interface AgentTask {
    /** fork 출처(141) — 다른 작업의 체크포인트에서 갈라져 나온 작업만 채워진다 */
    forked_from_task_id?: string | null;
    forked_from_turn?: number | null;
    /** 장기 실행 체인(188) — 체인이 아니면 모두 NULL */
    chain_root_task_id?: string | null;
    continued_from_task_id?: string | null;
    continued_by_task_id?: string | null;
    long_running?: import('../../services/agent-task/types').LongRunningBudget | null;
    continuation?: import('../../services/agent-task/types').ContinuationInfo | null;
    /** 실행 소유권(176) — 지금 이 작업을 실행 중인 프로세스와 소유권 만료 시각 */
    lease_owner?: string | null;
    lease_until?: string | Date | null;
    /** 마지막 진행 시각(191, R8) — 진행 추적기가 주기적으로 쓴다. 191 미적용이면 없음 */
    last_progress_at?: string | null;
    id: string;
    user_id?: string;
    goal: string;
    status: AgentTaskStatus;
    progress: number;
    current_turn: number;
    max_turns: number;
    model?: string;
    result?: string;
    error?: string;
    checkpoint?: unknown;
    /** 실행 계획 스냅샷(050) — end-of-turn checkpoint 와 함께 저장, 재개 시 런타임에 복원(124) */
    plan?: unknown;
    /** 입력 첨부 파일(추출 텍스트+원본 base64) — [{name,type,content,data,size,truncated,extracted}] */
    input_files?: unknown;
    /** 입력 첨부 이미지(dataURL 배열) — vision 주입 + 샌드박스 기록용 */
    input_images?: unknown;
    /** Cowork D1a: 실행 백엔드(081) — 'sandbox'(기본) | 'local'(로컬 브리지) */
    executor?: 'sandbox' | 'local';
    /** 로컬 실행의 worktree 격리 상태(200) — NULL 은 해당 없음(샌드박스·옛 행) */
    isolation?: import('@openmake/shared-types').AgentTaskIsolation | null;
    /** 로컬 실행 대상 브리지 디바이스(101) — NULL 은 최근 접속 디바이스 폴백 */
    device_id?: string;
    /** 로컬 실행 대상 폴더(102) — 연결 루트 기준 상대경로. NULL 은 루트 */
    folder_rel?: string;
    /** 누적 LLM 토큰(prompt+completion) — terminal 전이 시 기록(066), resume 은 통산 */
    total_tokens?: number;
    /** 캐시 적중 입력 토큰 누적(182) — NULL 은 모델 서버가 값을 주지 않음(적중 0 과 구분) */
    cached_prompt_tokens?: number | null;
    /** 캐시 값을 돌려준 호출의 입력 토큰 누적(182) — 적중률의 분모 */
    cache_reported_prompt_tokens?: number | null;
    /** 시작 요청의 승인 정책(183) — 주차 재개 때 복원. NULL 은 지정 없음 */
    approval_policy?: string | null;
    /** 시작 요청의 추론 수준(184) — 재개·분기 때 복원. NULL 은 지정 없음(off) */
    thinking_level?: string | null;
    /** 무인 출처(233) — 'schedule' | 'trigger'. 재개 때 무인 판단(역할 모델 전환 auto)에 쓴다. NULL 은 사람이 만든 작업 */
    unattended_origin?: string | null;
    /** 이 작업을 만든 예약(235, FK 없음) — 다시 도는 실행이 예약 전용 입력을 되살린다(schedule-run-inputs). 이어가기 후속은 부모 값. NULL 은 예약 작업이 아님. 응답에는 싣지 않는다 */
    schedule_id?: string | null;
    /** "나머지 모두 승인" 플래그 영속(124) — 재개 시 승인 레지스트리에 복원 */
    auto_approve?: boolean;
    /** 완료 출구 구분(091) — 'final_answer' | 'terminate'. 미완료/기존 행은 NULL */
    completion_path?: string;
    /** goal judge 결과(091) — 'achieved' | 'not_achieved' | 'unknown' | 'skipped' */
    judge_verdict?: string;
    /** 완료 관문 검증 결과(204, 하네스 V1 노출) — 'passed' | 'not_run' | 'inconclusive' | 'failed'. NULL 은 미종료·204 이전 기록 */
    verification_status?: string | null;
    /** 큐 우선순위(131) — 높을수록 먼저, 예약 -1, 기본 0 */
    priority?: number;
    /** failed 전이 시 분류(131, config/agent-task-failure-class) */
    failure_class?: string | null;
    created_at: string;
    updated_at: string;
    completed_at?: string;
}

export interface AgentTaskStep {
    id: number;
    task_id: string;
    step_number: number;
    step_type: string;
    tool_name?: string;
    content?: string;
    messages_snapshot?: unknown;
    status: string;
    /** 도구 호출 인자(091) — 민감 키 마스킹·크기 캡 적용. 사후 원인 분석용 */
    tool_args?: unknown;
    /** tool_result 스텝의 원 tool_call id(124 저널) */
    tool_call_id?: string | null;
    /** 실행하지 않은 호출의 거절 표지(234) — 승인 거절·정책 거절. NULL 은 거절이 아닌 스텝(옛 스텝 포함) */
    denial?: AgentTaskStepDenial | null;
    created_at: string;
}

// ============================================
// 외부 서비스 통합 인터페이스
// ============================================

export type ExternalServiceType = 'google_drive' | 'notion' | 'slack' | 'dropbox';

export interface ExternalConnection {
    id: string;
    user_id: string;
    service_type: ExternalServiceType;
    access_token?: string;
    refresh_token?: string;
    token_expires_at?: string;
    account_email?: string;
    account_name?: string;
    metadata?: Record<string, unknown>;
    is_active: boolean;
    created_at: string;
    updated_at: string;
}

export interface ExternalFile {
    id: string;
    connection_id: string;
    external_id: string;
    file_name: string;
    file_type?: string;
    file_size?: number;
    web_url?: string;
    last_synced?: string;
    cached_content?: string;
    created_at: string;
}

// ============================================
// MCP 외부 서버 인터페이스
// ============================================


// ============================================
// API Key 관리 인터페이스
// ============================================

/**
 * 사용자 API Key 엔티티
 * 외부 개발자 API 접근을 위한 키 정보
 * @interface UserApiKey
 */
export interface UserApiKey {
    /** API Key 고유 식별자 (UUID) */
    id: string;
    /** 소유 사용자 ID */
    user_id: string;
    /** HMAC-SHA-256 해시된 키 (DB 저장용, 평문 복원 불가) */
    key_hash: string;
    /** 키 접두사 (omk_live_) */
    key_prefix: string;
    /** 키 마지막 4자리 (표시용) */
    last_4: string;
    /** 키 이름 (사용자 지정) */
    name: string;
    /** 키 설명 */
    description?: string;
    /** 허용된 스코프 목록 (예: ["chat:write", "models:read"]) */
    scopes: string[];
    /** 접근 허용된 모델 목록 */
    allowed_models: string[];
    /** 키 활성화 상태 */
    is_active: boolean;
    /** 마지막 사용 일시 */
    last_used_at?: string;
    /** 키 만료 일시 */
    expires_at?: string;
    /** 생성 일시 */
    created_at: string;
    /** 수정 일시 */
    updated_at: string;
    /** 누적 요청 수 */
    total_requests: number;
    /** 누적 토큰 사용량 */
    total_tokens: number;
    /** 암호화한 원문이 있는가(239) — 암호문 자체는 저장소 밖으로 싣지 않는다. 읽기는 getRevealableApiKeySecret 만 */
    has_encrypted_key?: boolean;
}

/** API Key 생성 시 반환할 공개 정보 (해시 제외) */
export interface UserApiKeyPublic {
    id: string;
    user_id: string;
    key_prefix: string;
    last_4: string;
    name: string;
    description?: string;
    scopes: string[];
    allowed_models: string[];
    is_active: boolean;
    last_used_at?: string;
    expires_at?: string;
    created_at: string;
    updated_at: string;
    total_requests: number;
    total_tokens: number;
    /** 웹에서 값을 다시 볼 수 있는가(활성·만료 전·암호화한 원문 있음) */
    revealable: boolean;
}

/**
 * 모든 API Key 에 공통 적용되는 단일 Rate Limit 한도.
 *
 * tier(free/starter/standard/enterprise) 차등은 제거됐다 — 모든 키가 동일한 한도를 공유한다.
 * 순간 폭주(DoS)·비용 폭주 방지용으로 RPM/TPM 상한만 유지하고,
 * 일·월 누적 요청 수는 무제한(-1)이다.
 */
export const API_KEY_LIMITS: {
    rpm: number;
    tpm: number;
    windowMs: number;
    dailyRequests: number;
    monthlyRequests: number;
} = {
    rpm: 300,
    tpm: 1_000_000,
    windowMs: parseInt(process.env.API_KEY_RATE_WINDOW_MS || '60000', 10), // RPM/TPM 윈도우(기본 1분)
    dailyRequests: -1, // -1 = unlimited
    monthlyRequests: -1, // -1 = unlimited
};
