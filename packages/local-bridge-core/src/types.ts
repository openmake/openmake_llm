/**
 * 로컬 브리지 프로토콜 타입 — 서버 apps/api/src/services/local-bridge/ (D1a) 와 1:1.
 * 데스크톱 컴패니언 헬퍼 · CLI apps/cli 가 공유한다 (2026-08-22 코어 추출 — 축2 plan 1단계).
 */

export interface BridgeMsg {
    type?: string;
    kind?: string;
    reqId?: string;
    command?: string;
    path?: string;
    contentB64?: string;
    op?: string;
    taskId?: string;
    message?: string;
    /** 폴더 선택 — 연결 루트 기준 상대경로. exec cwd·파일 경로·worktree base 재지정. */
    folder?: string;
    /** lsp_diagnostics — 진단할 파일들(base 기준 상대경로). */
    paths?: string[];
    /** code_nav grep — 정규식 소스(디바이스가 길이 검증 후 컴파일). */
    pattern?: string;
    /** code_nav grep — 파일 글롭 필터('*.ts' 처럼 '/' 가 없으면 파일명에만 적용). */
    glob?: string;
    /** code_nav grep — 대소문자 무시. */
    ignoreCase?: boolean;
    /** code_nav grep — 매치 상한(디바이스 캡으로 다시 잘린다). */
    maxResults?: number;
    /** browser — 실행할 액션 배열(서버 browser 도구의 액션 형식 그대로). */
    actions?: unknown;
    /** browser — 사이트 허용 목록(@openmake/config BrowserSitePolicy). 기기가 실제 탭 주소로 다시 판정한다. */
    sitePolicy?: unknown;
    /** browser — 이번 호출에서 사용자가 승인한 호스트. */
    approvedHosts?: unknown;
    /** browser — 이번 호출에서 사용자가 승인한 업로드({host, files}[]) — 호스트·파일 목록이 같을 때만 실행한다(2026-10-06). */
    approvedUploads?: unknown;
    /** bridge_exec — 이 시각(epoch ms)이 지나면 실행하지 않는다. 없으면(구버전 서버) 검사하지 않는다. */
    expiresAt?: number;
    /** bridge_notice — 알림 종류(NOTICE_KINDS 화이트리스트). */
    notice?: string;
    /** bridge_notice approval_pending — 승인을 기다리는 도구 이름(표시 전용, 서버 발 텍스트). */
    toolName?: string;
    /** bridge_notice approval_pending — 질문형이면 질문 종류(NOTICE_QUESTION_KINDS, 2026-12-20 추가 — 구 서버는 보내지 않는다). */
    question?: string;
    /** bridge_notice approval_pending — 질문 앞부분(서버가 접고 가리고 자른 글, 표시 전용). */
    questionExcerpt?: string;
}

/** code_nav 결과 — 읽기 전용 코드 탐색(grep/files)의 공통 표현. */
export interface BridgeCodeNav {
    /** grep — "상대경로:줄번호:내용" 형태의 매치 줄. */
    matches?: string[];
    /** files — 파일별 줄 수(base 기준 상대경로). */
    files?: { path: string; lines: number }[];
    /** 캡·시간 예산에 걸려 결과가 잘렸는지. */
    truncated?: boolean;
    /** 민감 파일 정책으로 건너뛴 파일 수 — 0 이면 생략. 모델이 "없음"으로 오판하지 않게 노출한다. */
    skipped?: number;
}

/** 편집 후 진단 1건 — 컴파일러/언어 서버 출력의 공통 표현. */
export interface BridgeDiagnostic {
    /** base 기준 상대경로(POSIX 구분자). */
    path: string;
    line: number;
    col: number;
    severity: 'error' | 'warning';
    /** 진단 코드(TS2322 등) — 있으면. */
    code?: string;
    message: string;
    /** 어느 도구가 냈는지 — 'tsc' | 'py_compile' … */
    source: string;
}

export interface BridgeResult {
    ok: boolean;
    stdout?: string;
    stderr?: string;
    exitCode?: number;
    content?: string;
    entries?: string[];
    /** list·listAll 에서 자격증명 이름이라 `entries` 에서 뺀 항목 수 — 0 이면 싣지 않는다(code_nav 의 skipped 와 같은 뜻, 2026-12-23 추가). */
    skipped?: number;
    error?: string;
    durationMs?: number;
    worktreeRel?: string;
    branch?: string;
    kept?: boolean;
    /** worktree remove — git 이 무시하는 파일만 남아 보존했다(그 밖에는 키가 없다, 설계 2026-11-18 ignored-cleanup K5). */
    ignoredOnly?: boolean;
    /** folders·lsp_diagnostics: 상한에서 잘랐다. exec: 출력 상한으로 자식을 끊었다(종료 코드 1 은 명령의 코드가 아니다). */
    truncated?: boolean;
    /** exec — 시간 제한으로 직접 자식을 끊었다. 아니면 키가 없다(설계 2026-11-16 §8 F2). */
    timedOut?: boolean;
    /** lsp_diagnostics 결과. 빈 배열 = 진단 없음(도구가 돌았고 문제가 없었다). */
    diagnostics?: BridgeDiagnostic[];
    /** 어떤 검사기가 돌았는지 — 'none' 이면 지원 도구가 없어 검사하지 않았다(진단 없음과 구분). */
    serverKind?: string;
    /** code_nav 결과. */
    codeNav?: BridgeCodeNav;
    /** test_runner 결과 — 'npm' | 'pytest' | 'go' | 'none'. */
    testRunner?: string;
    /** 실행 전에 거절했다(request-guard.ts) — 아무것도 실행하지 않았다. */
    rejected?: 'expired' | 'duplicate';
    /** browser — 사용자가 브라우저를 넘겨받은 상태라 아무것도 실행하지 않았다(서버가 작업을 주차한다). 구버전 서버는 무시한다. */
    userControl?: boolean;
    /** browser — 기기가 사이트 정책·사용자 제어로 막은 호출의 종류(서버 감사 기록용, 2026-10-06). 한 호출에 하나. 구버전 서버는 무시한다. */
    policyBlock?: BrowserPolicyBlock;
}

/**
 * 기기가 막은 브라우저 호출 — site_off_list: 허용 목록 밖 사이트의 쓰기·누르기(질의 문자열을 실은 이동 포함),
 * site_denied: 거부 목록 사이트, blocked_url: http(s) 가 아닌 주소로의 이동, user_control: 사용자가 넘겨받은 상태,
 * upload_unapproved: 승인된 호스트·파일 목록과 다른 업로드, upload_rejected: 파일 검사(폴더 밖·숨김·크기·개수)에서 거절한 업로드
 * (업로드 둘은 2026-10-06 추가 — 파일 이름은 싣지 않는다).
 * host 는 호스트 이름만(주소 전체·입력 내용은 싣지 않는다), 알 수 없으면 null. action 은 막힌 액션의 종류(goto·fill …).
 */
export type BrowserPolicyBlockKind = 'site_off_list' | 'site_denied' | 'blocked_url' | 'user_control' | 'upload_unapproved' | 'upload_rejected';

export interface BrowserPolicyBlock {
    kind: BrowserPolicyBlockKind;
    host: string | null;
    action: string;
}

/**
 * 서버→디바이스 단방향 알림 — BridgeConnection 이 검증한 것만 호스트(onNotice)로 넘어간다.
 * approval_pending: 로컬 실행 작업이 도구 승인·ask_human 응답을 기다리며 멈췄다.
 * 디바이스는 표시만 한다(아무것도 실행하지 않는다 — 임의 RPC 금지).
 * question 이 있으면 사람의 답을 기다리는 질문이다 — 호스트는 도구 이름 대신 "답을 기다린다"는 글을 자기 언어로 만든다.
 * 없으면(도구 실행 승인, 또는 이 필드를 모르는 구 서버) 종전대로 toolName 으로 만든다.
 */
export interface BridgeNotice {
    notice: 'approval_pending';
    taskId: string;
    toolName: string;
    /** 질문 종류 — NOTICE_QUESTION_KINDS 중 하나로 정리된 값(모르는 종류는 NOTICE_QUESTION_FALLBACK). */
    question?: NoticeQuestion;
    /** 질문 앞부분 — question 이 있을 때만. 서버가 싣지 않는 질문(역할 모델 전환·외부 MCP 입력 요청 등)이면 없다. */
    questionExcerpt?: string;
}

/** approval_pending 의 질문 종류 — model_switch: 역할 모델 전환 질문 · ask: 그 밖의 질문. */
export type NoticeQuestion = 'model_switch' | 'ask';

/**
 * 연결 상태 코드 — onStatus 의 두 번째 인자. 상태 텍스트는 한국어 고정이라 호스트가 다국어로
 * 보여 줄 때 이 코드를 쓴다(세 번째 인자 arg = 폴더명·서버 메시지 등 치환값).
 */
export type BridgeStatusCode = 'connecting' | 'connected' | 'server_error' | 'reconnecting' | 'closed' | 'idle' | 'auth_error' | 'device_conflict' | 'caution' | BridgeAuthCloseReason;

/**
 * 서버가 인증 문제로 연결을 닫은 사유(닫는 코드 1008 의 reason) — 상태 코드로도 그대로 쓴다(2026-10-06).
 * 키 폐기(삭제·비활성화·순환)·만료·비활성·없음, 계정 비활성·삭제, bridge 스코프 없음. 다시 연결해도 같은 결과다.
 */
export type BridgeAuthCloseReason = 'api_key_revoked' | 'api_key_invalid' | 'api_key_expired' | 'api_key_inactive'
    | 'account_disabled' | 'account_deleted' | 'bridge_scope_required';

/**
 * confirmExec 어댑터 — 실행 전 사용자 확인(비우회 게이트)의 호스트 구현.
 * command 는 셸 명령이거나, 샌드박스가 꺼진 기기에서 도구 자식을 띄우기 전의 안내다(`# 설명` 한 줄 + 띄울 명령 줄, tool-gate.ts).
 * 데스크톱 = dialog 3버튼, CLI = 터미널 y/a/n. 비대화형은 'no'(fail-safe).
 * 'all' 은 **그 작업 동안만** 일괄 승인 — 회수(task_end·연결 해제)는 코어가 관리한다.
 * kind 는 무엇을 묻는지다(제목 문구용, 2026-12-23 추가) — command 의 글은 서버가 정할 수 있어 그것으로 구분하면 셸 명령이 업로드 안내로
 * 보이게 꾸밀 수 있다. 업로드는 일괄 승인 대상이 아니라 taskId 없이 부른다.
 * confined 가 false 면 허용한 것이 OS 샌드박스 **없이** 돈다 — 로그인 토큰·대화 기록·키 파일을 읽을 수 있으니 호스트가 그 사실을 함께 보인다.
 */
export type ConfirmFn = (command: string, taskId: string | undefined, folderRoot: string, kind?: ConfirmKind, confined?: boolean) => Promise<'yes' | 'all' | 'no'>;
/** 확인 창이 묻는 것 — 셸 명령 / 샌드박스 없이 띄우는 개발 도구 / 폴더 파일을 웹사이트에 올리기. */
export type ConfirmKind = 'exec' | 'tool' | 'upload';

export interface BridgeCoreOptions {
    /** 연결 폴더 — 코어가 realpath 로 확정한다. */
    folder: string;
    /** exec 실행 전 사용자 확인 (비우회). */
    confirm: ConfirmFn;
    /**
     * 더 쓰지 않는다 — 프로파일은 파일 없이 `sandbox-exec -p` 로 넘긴다(파일은 샌드박스 안 자식이 덮어쓸 수 있었다).
     * 호스트(데스크톱·CLI) 호출부를 깨지 않게 남겨 둔다.
     */
    sandboxProfileDir: string;
    /** task_end 시 호스트 정리 훅. */
    onTaskEnd?: (taskId: string | undefined) => void;
    /** 일괄 승인 집합 변경 알림 (데스크톱=메뉴 라벨 갱신). */
    onAutoApproveChange?: () => void;
    /**
     * 사용자가 confirm 에서 허용('yes'·'all')했는데 그 사이 만료·취소돼 실행하지 않는다 — 허용한 사람에게 알리는 용도(응답 직전에 한 번).
     * error 는 서버로 보내는 응답의 글과 같다. 묻지 않고 지나간 요청(일괄·자동 승인)과 거부한 요청에는 부르지 않는다.
     */
    onExecAbandoned?: (error: string) => void;
    /**
     * 로컬 브라우저 전용 프로필 디렉토리 — 주면 browser 요청을 처리한다(Chrome 이 있을 때). 없으면 브라우저 미지원.
     * 사용자의 평소 Chrome 프로필이 아닌 **별도 디렉토리**여야 한다(호스트가 앱 데이터 폴더 아래에 만든다).
     */
    browserProfileDir?: string;
    /** 테스트/비대화형 훅 — confirm 없이 전부 승인 (OMK_BRIDGE_AUTO_APPROVE=1 과 동일 계열). */
    autoApproveAll?: boolean;
}
