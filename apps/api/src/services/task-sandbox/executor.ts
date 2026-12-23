/**
 * ============================================================
 * Task Executor — 도구 실행 백엔드 추상화 (Cowork 트랙 D0)
 * ============================================================
 *
 * Agent Task 의 "두뇌(루프·판단·승인)"와 "손발(도구 실행·파일 I/O)"을 분리하는
 * 인터페이스. TaskRuntime/tools.ts 는 이 인터페이스에만 의존한다.
 *
 * 구현체:
 *   - TaskSandbox (sandbox.ts)  — 현행 서버 Docker 샌드박스 (D0 에서 랩)
 *   - RemoteExecutor (D1 예정)  — 데스크톱 브리지 경유 사용자 머신 로컬 실행
 *
 * 설계 불변식 (D1 에서도 유지할 것):
 *   - 실행기는 이 인터페이스의 고정 도구 표면만 노출한다 — 임의 RPC 금지.
 *   - 비밀(토큰·자격증명)은 실행기 프로토콜에 싣지 않는다 (Git/PR 토큰 비주입 원칙과 동일).
 *   - 경로는 workspace 스코프 안에서만 해석한다 (safeRealWorkspacePath 등가 가드 필수).
 *
 * @module services/task-sandbox/executor
 */
import type { AgentTaskIsolation } from '@openmake/shared-types';
import type { ToolPolicyDenial } from '../../tool-contract/types';

/** 도구 실행 결과 — 출력 캡/timeout 메타 포함 (기존 sandbox.ts 에서 이동, 재노출 유지). */
export interface ExecResult {
    stdout: string;
    stderr: string;
    exitCode: number;
    truncated: boolean;
    timedOut: boolean;
    /**
     * 기기가 출력 상한으로 자식을 끊었다(로컬 브리지) — 이때 종료 코드 1 은 명령의 코드가 아니다(설계 2026-11-16 §9 N1).
     * 샌드박스 실행기의 `truncated`(출력만 자르고 코드는 진짜)와 다르다.
     */
    outputCapped?: boolean;
    durationMs: number;
    /** 마지막 파이프라인의 앞 단계별 종료 코드 — 실행기가 받아 왔을 때만 있다(Docker 샌드박스, pipe-status). */
    pipeStages?: Array<{ index: number; command: string; exitCode: number }>;
}

/**
 * 도구 실행 백엔드 인터페이스.
 *
 * TaskSandbox 의 공개 표면과 1:1 — D0 은 동작 무변경 추출이며,
 * 원격 실행기 특화 요구(디바이스 핸드셰이크 등)는 D1 에서 이 계약 위에 얹는다.
 */
/** readFileBytes 가 읽지 않은 이유 — not_file(디렉터리·FIFO 등 일반 파일 아님) · too_large(상한 초과, size 는 실제 바이트 수). */
export class WorkspaceFileReadError extends Error {
    constructor(readonly reason: 'not_file' | 'too_large', message: string, readonly size?: number) {
        super(message);
        this.name = 'WorkspaceFileReadError';
    }
}

/**
 * 작업 폴더 밖을 가리키는 경로라 거절했다(어휘 검사·심링크 실경로 검사) — 거절한 자리가 구조로 알린다: 파일 도구가 결과에
 * 정책 거절 표지(args)를 싣고 작업 스텝이 "거절됨"으로 남긴다(2026-12-19). 메시지·이름은 종전 Error 그대로(모델에게 가는 글 불변).
 */
export class WorkspacePathEscapeError extends Error {}

/** PURE: 정책이 막은 거절이면 그 표지 — 작업 폴더 밖 경로만(그 밖의 예외는 실패 그대로). */
export function policyDenialOfError(e: unknown): ToolPolicyDenial | undefined {
    return e instanceof WorkspacePathEscapeError ? { kind: 'args' } : undefined;
}

/** 코드 탐색 요청 — grep(정규식 매치) · files(파일별 줄 수). 경로는 workspace 상대. */
export interface CodeNavSpec {
    op: 'grep' | 'files';
    /** 대상 경로(상대, 기본 '.'). */
    path?: string;
    /** grep 전용 — 정규식 소스. */
    pattern?: string;
    /** grep 전용 — 파일 글롭('*.ts' 처럼 '/' 가 없으면 파일명에만 적용). */
    glob?: string;
    ignoreCase?: boolean;
    maxResults?: number;
}

/** 코드 탐색 결과 — 실행기가 캡을 적용한 뒤의 값. */
export interface CodeNavData {
    /** grep — "상대경로:줄번호:내용". */
    matches?: string[];
    /** files — 파일별 줄 수. */
    files?: { path: string; lines: number }[];
    /** 실행기 캡에 걸려 잘렸는지. */
    truncated?: boolean;
    /** 민감 파일 정책으로 건너뛴 파일 수 — 0/미지원이면 생략. */
    skipped?: number;
    /** 요청 오류 — 실행기가 요청을 받아 거절한 사유. 있으면 다른 필드는 없고 호출측은 폴백하지 않는다. */
    error?: string;
}

export interface TaskExecutor {
    readonly taskId: string;

    /** 관측/로그·영속(sandboxContainerId)용 식별 라벨 — docker: 컨테이너명, 원격: 디바이스 라벨. */
    readonly label: string;

    /**
     * 서버(호스트) 파일시스템에 workspace 가 있으면 그 절대경로, 원격 실행기는 null.
     * 호스트측 git 연산(code-diff·clone·PR)과 대용량 첨부 스트리밍 주입이 의존한다 —
     * null 이면 해당 기능은 실행기 위임으로 대체해야 한다(D1).
     */
    readonly localWorkdir: string | null;

    /** browser 도구 활성 여부 (도구 노출 게이트). */
    readonly isBrowserEnabled: boolean;

    /** 실행 환경 준비 (docker: 컨테이너 기동 / 원격: 디바이스 세션 확립). 멱등. */
    create(): Promise<void>;

    /**
     * 실행기가 자체적으로 변경분 diff 를 제공하면 구현한다(로컬 브리지의 worktree — 레포의 실제
     * HEAD 가 기준점이라 인위적 baseline 커밋이 필요 없다). 미구현이면 호스트측 workspace git
     * 캡처(code-diff)로 폴백한다. 변경 없음·불가는 null.
     */
    captureDiff?(): Promise<string | null>;

    /** worktree 격리 상태(200, 로컬 브리지만) — create 가 정하고 cleanup 이 정리 결과를 채운다. 미구현·해당 없음은 undefined·null. */
    readonly isolation?: AgentTaskIsolation | null;

    /** 셸 명령 실행 — bash 도구의 실행 백엔드. pipeStatus 는 파이프라인 단계별 종료 코드 요청(지원하는 실행기만 따른다). */
    exec(command: string, opts?: { pipeStatus?: boolean }): Promise<ExecResult>;

    /** 실행 중인 명령 중단(작업 취소) — 지원하는 실행기만 구현한다. 미구현이면 명령은 타임아웃까지 돈다. */
    abortRunning?(): void;

    /**
     * 공유 샌드박스 브라우저(작업마다 하나, 사용자와 함께 씀) 실행 — browser 도구와 브라우저 skill_run 의 진입점.
     * 도구 호출 문맥(호출 id·체크포인트 여부)이 없으면 실행하지 않는다. 미구현이면(원격 실행기) 샌드박스 브라우저가 없다.
     */
    runBrowserActions?(spec: { actions: unknown[]; allowlist?: string[] }, opts: { signal?: AbortSignal }): Promise<ExecResult>;

    /**
     * 로컬 브라우저(원격 실행기만 구현, Companion P2) — 사이트 정책으로 액션을 훑어 막을 이동·허용 목록 밖 쓰기를 찾는다.
     * 구현돼 있으면 browser 도구가 runBrowserSpec 으로 실행하고, 런타임이 승인 전에 이 계획을 본다.
     */
    planBrowserSitePolicy?(actions: readonly unknown[]): Promise<import('@openmake/config').BrowserSitePlan>;
    /** 로컬 브라우저 실행 — approvedHosts·approvedUploads 는 사용자가 이번 호출에서 승인한 호스트·업로드. */
    runBrowserSpec?(spec: { actions: unknown[]; approvedHosts: string[]; approvedUploads?: import('@openmake/config').BrowserUploadApproval[] }): Promise<ExecResult>;
    /** 연결된 기기가 브라우저 업로드(uploadFile)를 지원하는가(원격 실행기만, 2026-10-06) — 능력 목록 browser_upload. */
    readonly supportsBrowserUpload?: boolean;

    /** 로컬 기기 유실 신호(원격 실행기만 구현) — 읽으면 지워진다. 기기 대기 주차 판단용(agent-task/device-wait). */
    consumeDeviceLoss?(): import('../local-bridge/device-errors').DeviceLoss | null;

    /** workspace 상대경로에 파일 쓰기 — 경로 가드 + 디스크 쿼터 적용. executable 은 서버 샌드박스만 따른다. */
    writeFile(relPath: string, content: string | Buffer, opts?: { executable?: boolean }): Promise<void>;

    /** 호스트 파일을 workspace 로 복사(대용량 첨부 — Buffer 미적재 스트리밍). */
    importFile(relPath: string, srcAbsPath: string): Promise<void>;

    /** workspace 파일 읽기 (utf8). 경로 가드 적용. */
    readFile(relPath: string): Promise<string>;

    /**
     * workspace 파일을 **바이트 그대로** 읽는다(이미지 보기 — tools-vision). readFile 은 utf8 로 풀어 바이너리가 깨진다.
     * 일반 파일이 아니거나 maxBytes 를 넘으면 읽지 않고 WorkspaceFileReadError, 없는 파일은 ENOENT 그대로 던진다.
     * 미구현 실행기는 바이너리를 읽을 수 없다는 뜻이다(로컬 브리지 — 기기의 `read` 가 utf8 문자열만 돌려준다).
     */
    readFileBytes?(relPath: string, maxBytes: number): Promise<Buffer>;

    /** workspace 디렉토리 목록. 경로 가드 적용. onHidden 은 실행기가 일부러 뺀 파일이 있을 때만 그 수로 불린다(로컬 브리지의 자격증명 파일). */
    listDir(relPath?: string, onHidden?: (count: number) => void): Promise<string[]>;

    /** 산출물 회수용 — workspace 파일 상대경로 재귀 나열. strict 는 조회 오류를 빈 목록으로 숨기지 않는다. onHidden 은 listDir 와 같다. */
    listWorkspaceFiles(strict?: boolean, onHidden?: (count: number) => void): Promise<string[]>;

    /** workspace 파일/디렉토리 삭제. 루트 삭제 금지. */
    deleteFile(relPath: string): Promise<void>;

    /**
     * 편집 후 진단 — 실행기가 지원하면 구현한다(로컬 브리지: 디바이스의 tsc/py_compile).
     * 미구현이거나 실패·미지원이면 null 을 돌려 호출측이 조용히 생략한다(fail-open).
     * 도구가 없어 검사하지 못한 경우와 "진단 0건"은 `serverKind` 로 구분한다.
     */
    diagnostics?(relPaths: string[]): Promise<{ text: string; count: number } | null>;

    /**
     * 코드 탐색(grep_code·repo_map)의 네이티브 백엔드 — 실행기가 지원하면 구현한다.
     * 미구현이면 도구가 `exec` 로 셸(rg/grep/find)을 돌린다(docker 샌드박스의 기존 경로).
     *
     * 로컬 브리지가 이걸 구현하는 이유: exec 로 내보내면 읽기 전용 탐색인데도 디바이스의
     * confirmExec(비우회 승인 창)이 매번 뜬다. 전용 kind 는 셸을 거치지 않아 승인 없이 돈다.
     * 전달 실패·구 디바이스(kind 미지원)·서버 능력 검사 미지원은 **null** 을 돌려 호출측이 셸 경로로 폴백하고(fail-open),
     * 요청 오류(디바이스가 요청을 받아 거절)는 `error` 로 돌려 폴백하지 않는다.
     */
    codeNav?(spec: CodeNavSpec): Promise<CodeNavData | null>;

    /**
     * 테스트 러너 탐지의 네이티브 백엔드 — codeNav 와 같은 이유로 로컬 브리지가 구현한다(exec 로 보내면 읽기 전용
     * 탐지인데도 디바이스 확인 창이 뜬다). 'npm' | 'pytest' | 'go' | 'none' 을 돌려주고, 실패·구 디바이스는
     * **null** 을 돌려 호출측(workspace-test-verify)이 셸 프로브로 폴백한다.
     */
    detectTestRunner?(): Promise<string | null>;

    /**
     * 승인 대기 알림 — 실행기가 사용자 디바이스에 닿아 있으면 구현한다(로컬 브리지: 컴패니언이
     * 네이티브 알림을 띄운다). 웹 푸시는 사용자가 설정에서 켜야 하는 opt-in 이라 운영 구독 0건이던
     * 실측(2026-09-11)을 메우는 채널이다. 전송 실패는 조용히 넘긴다(fail-open, 작업 무영향).
     * question: 질문형 승인이면 무엇을 묻는지(디바이스가 "답을 기다린다"는 글을 만든다) — 도구 실행 승인이면 없다.
     */
    notifyApprovalPending?(toolName: string, question?: import('../local-bridge/registry').BridgeNoticeQuestionInfo): void;

    /** 실행 환경 정리. removeWorkspace=false 면 산출물 회수를 위해 workspace 보존. 멱등. */
    /**
     * handover: 이어가기로 넘겨준 세그먼트 — 후속이 같은 작업 공간을 쓴다(로컬 worktree 는 지우지 않는다, docker 는 무시).
     * stopBrowser: 작업이 끝나 공유 브라우저도 내린다(docker 만 — 주차·서버 종료에서는 남긴다).
     */
    cleanup(removeWorkspace?: boolean, opts?: { handover?: boolean; stopBrowser?: boolean }): Promise<void>;
}
