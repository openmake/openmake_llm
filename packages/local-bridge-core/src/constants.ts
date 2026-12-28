/** 브리지 코어 공통 상수 — 데스크톱·CLI 에서 자구 동일하던 값을 단일화 (2026-08-22). */
import * as path from 'path';
import type { BridgeAuthCloseReason } from './types';

export const EXEC_TIMEOUT_MS = 120000;
export const MAX_BUFFER = 1024 * 1024;
/**
 * exec 를 코어가 끊은 사유 문구 — 결과 stderr 끝에 붙인다(설계 2026-11-16 D1). Rust `exec_stop_notice` 와 같은 글자
 * (fixture `constants.json` `execStopNotice`). 초는 쓰인 시간 제한을 1000 으로 나눠 올림한 값(최소 1), 상한은 MAX_BUFFER 의 MB.
 */
export function execStopNotice(kind: 'timeout' | 'overflow', timeoutMs: number): string {
    if (kind === 'timeout') {
        return `[명령이 시간 제한(${Math.max(1, Math.ceil(timeoutMs / 1000))}초)을 넘어 중단됐습니다 — 끝나지 않거나 오래 걸리는 명령은 범위를 줄이거나 나눠서 실행하세요]`;
    }
    return `[출력이 상한(${MAX_BUFFER / (1024 * 1024)}MB)을 넘어 중단됐습니다 — head·grep 등으로 출력을 줄여 다시 실행하세요]`;
}
/** 재연결 기준 간격(ms) — 실제 대기는 이 값의 절반~전체 구간에서 흩어지고(jitter), 실패가 이어지면 두 배씩 늘어난다. */
export const RECONNECT_MS = 10000;
/** 재연결 간격 상한(ms) — 서버가 오래 내려가 있어도 이보다 드물게 두드리지 않는다. */
export const RECONNECT_MAX_MS = 60000;
/**
 * 접속(핸드셰이크) 시간 제한(ms) — 응답 없는 접속 시도를 끊어 재연결 루프로 돌려보낸다.
 * 없으면 TCP 만 맺히고 업그레이드 응답이 오지 않는 시도가 close 없이 영원히 남는다.
 */
export const HANDSHAKE_TIMEOUT_MS = 30000;
/**
 * open 뒤 bridge_hello 를 보내기까지 기다리는 시간(ms) — 서버가 연결을 등록하고 메시지 리스너를 부착할 때까지(라이브 확인 300ms).
 * 즉시 전송하면 리스너 부착 전 프레임이 유실돼 등록이 안 된다.
 */
export const HELLO_DELAY_MS = 300;
/** 생존 확인 ping 간격(ms) — 디바이스가 서버로 보낸다(서버·프록시의 응답 pong 이 수신 신호). */
export const LIVENESS_PING_MS = 30000;
/**
 * 이 시간(ms) 동안 서버에서 아무 프레임(메시지·ping·pong)도 오지 않으면 죽은 연결로 보고 끊는다 — ping 간격의 2.5배.
 * 네트워크가 잠깐 끊겨 반쯤 죽은 연결은 close 가 오지 않아, 앱은 떠 있는데 서버에는 미연결로 남았다(2026-10-10 실측 34분).
 */
export const LIVENESS_TIMEOUT_MS = 75000;

/**
 * 서버가 인증 문제로 닫은 사유 — 서버 config/local-bridge.ts 의 인증 실패 사유와 #1164·#1168 의 사유(1:1).
 * 이 사유로 닫히면 사용자가 키·계정을 고치기 전에는 다시 연결해도 같은 결과라, 사유를 상태로 보여 주고
 * AUTH_RETRY_MS 간격으로만 다시 시도한다(관리자가 키·계정을 되살리면 저절로 붙는다).
 */
export const AUTH_CLOSE_REASONS: readonly BridgeAuthCloseReason[] = [
    'api_key_revoked', 'api_key_invalid', 'api_key_expired', 'api_key_inactive', 'account_disabled', 'account_deleted', 'bridge_scope_required',
];
/** 인증 사유로 닫혔을 때의 재시도 간격(ms) — 10분. */
export const AUTH_RETRY_MS = 10 * 60 * 1000;
/** 인증 사유별 상태 문구(한국어 원문 — CLI 가 그대로 쓰고, 앱은 사유 코드로 다국어 문구를 고른다). */
export const AUTH_CLOSE_TEXT: Record<BridgeAuthCloseReason, string> = {
    api_key_revoked: 'API key 가 폐기되었습니다 — 새 키를 발급해 설정에 넣으세요',
    api_key_invalid: 'API key 가 없거나 올바르지 않습니다 — 새 키를 발급해 설정에 넣으세요',
    api_key_expired: 'API key 가 만료되었습니다 — 새 키를 발급해 설정에 넣으세요',
    api_key_inactive: 'API key 가 비활성화되었습니다 — 키를 다시 켜거나 새 키를 설정에 넣으세요',
    account_disabled: '계정이 비활성화되었습니다 — 관리자에게 문의하세요',
    account_deleted: '계정이 삭제되었습니다 — 관리자에게 문의하세요',
    bridge_scope_required: "이 API key 에는 'bridge' 스코프가 없습니다 — bridge 스코프 키를 발급해 설정에 넣으세요",
};
/**
 * 같은 기기 id 로 다른 프로세스가 이미 연결돼 있어 서버가 새 연결을 거절한 사유(1008 의 reason, 2026-11-19) — 서버
 * config/local-bridge.ts BRIDGE_DEVICE_CONFLICT_REASON 과 1:1. 상태 코드로도 그대로 쓴다. 다른 쪽을 끄면 붙도록
 * RECONNECT_MAX_MS 간격으로만 다시 시도한다.
 */
export const DEVICE_CONFLICT_REASON = 'device_conflict';
/** 충돌 상태 문구(한국어 원문 — CLI 가 그대로 쓰고, 앱은 상태 코드로 다국어 문구를 고른다). */
export const DEVICE_CONFLICT_TEXT = '같은 기기 id 로 다른 앱이 이미 연결돼 있습니다 — 실행 중인 다른 OpenMake Companion·CLI 를 종료하세요';
export const PATH_PROBE_TIMEOUT_MS = 5000;
/** git 디렉터리 탐지(rev-parse) 프로브 타임아웃(ms). */
export const GIT_PROBE_TIMEOUT_MS = 5000;
/**
 * 자식에게 넘길 PATH 를 절대경로 항목만 남겼더니 비었을 때의 값 — POSIX 의 빈 PATH 는 현재 폴더(연결 폴더) 한 항목이라
 * 폴더의 `git`·`python3` 가 떴다(설계 D-14 보완, 리뷰 r2 F4).
 */
export const FALLBACK_CHILD_PATH = '/usr/bin:/bin';
/** 테스트 러너 탐지에서 pytest 탐지 `python3 -I -c …` 한 번에 주는 시간. */
export const TEST_RUNNER_PROBE_TIMEOUT_MS = 5000;
/** py_compile 출력의 어떤 줄이 이것으로 시작하면 인터프리터가 못 뜬 것 — 그 파일은 "검사 못 함"(설계 D-21·§9 L1). */
export const PY_FATAL_MARKER = 'Fatal Python error:';
/** tsc 가 설정 파일을 못 읽음 — 샌드박스에서 이 출력이 나온 묶음의 진단은 버린다(설계 D-22). */
export const TSC_CONFIG_UNREADABLE = 'error TS5083:';
/** tsc 실행 전 `node_modules` 훑기에서 살펴볼 심링크 수 상한(설계 D-22·§9 N2). */
export const TSC_LINK_SCAN_MAX = 2000;

export const SANDBOX_BIN = '/usr/bin/sandbox-exec';
/** sandbox-exec 는 macOS 전용 — 타 플랫폼은 게이트 자체가 꺼진다(데스크톱은 mac 전용 앱이라 등가). */
export const SANDBOX_ENABLED = process.platform === 'darwin' && process.env.OMK_BRIDGE_SANDBOX !== '0';
/** Linux 에서 bubblewrap 으로 가둘 뜻이 있는가 — 실제로 가두는지는 연결할 때 띄워 보고 정한다(linux-sandbox.ts). */
export const LINUX_SANDBOX_REQUESTED = process.platform === 'linux' && process.env.OMK_BRIDGE_SANDBOX !== '0';
/** bwrap 을 찾는 자리 — PATH 는 보지 않는다(연결 폴더가 끼어들 수 있다). */
export const BWRAP_PATHS = ['/usr/bin/bwrap', '/bin/bwrap', '/usr/local/bin/bwrap', '/run/current-system/sw/bin/bwrap'];
export const BWRAP_PROBE_TIMEOUT_MS = 5000;
/** 부모 종료 신호를 거는 util-linux 의 setpriv — bwrap 과 같은 이유로 PATH 는 보지 않는다. */
export const SETPRIV_PATHS = ['/usr/bin/setpriv', '/bin/setpriv', '/run/current-system/sw/bin/setpriv'];
/** mise shim 폴더(홈 기준 기본 위치) — exec PATH 의 폴백 항목이자, 샌드박스가 꺼진 기기에서는 맨 앞 항목(exec-path.ts). */
export const MISE_SHIMS_SUBPATH = '.local/share/mise/shims';
/** 샌드박스가 꺼진 기기에서 도구 자식을 띄우기 전 확인 창의 첫 줄(tool-gate.ts). */
export const DIAG_CONFIRM_TITLE = '편집 후 진단 — 연결 폴더의 코드가 실행될 수 있습니다(샌드박스 없음)';
export const TEST_RUNNER_CONFIRM_TITLE = '테스트 러너 탐지 — python3 로 pytest 가 있는지 봅니다(샌드박스 없음)';
/** 샌드박스가 켜졌는데 프로파일이 없을 때의 거부 문구(fail-closed) — exec 와 도구 자식(test_runner·lsp_diagnostics)이 같이 쓴다. */
export const SANDBOX_PROFILE_MISSING_ERROR = 'exec 샌드박스 프로파일을 준비하지 못해 실행을 거부했습니다(폴더 재연결 필요). 비격리 실행이 필요하면 OMK_BRIDGE_SANDBOX=0 으로 실행하세요.';
/** exec 의 command 가 JS 거짓 값(없음·null·false·0·""·NaN)일 때의 거절 문구 — 차단 검사·확인 창 앞에서 낸다(종료 코드 126). */
export const EXEC_NO_COMMAND_ERROR = '실행할 명령이 없습니다';
/** 감싼 자식에서 sandbox-exec 가 실행 파일을 띄우지 못했다(종료 코드 71) — 뒤에 `(<파일 이름>).` 가 붙는다, 종료 코드는 같은 126(설계 D-8). */
export const SANDBOX_SPAWN_ERROR_PREFIX = '샌드박스 안에서 실행 파일을 띄우지 못해 실행을 거부했습니다';

/**
 * 확인 없이 띄우는 git(worktree·연결 시점 탐지)에 늘 붙이는 인자 — 레포 설정의 fsmonitor·훅을 끈다(설계 D-2).
 * 경계는 도구 프로파일(샌드박스)이 맡고, 이것은 값싼 겹방어다. 위험한 키를 전부 나열해 끄는 방식은 빠지는 키가 생겨 택하지 않는다.
 */
export const GIT_FIXED_ARGS: readonly string[] = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null'];
/**
 * 확인 없이 띄우는 git 의 환경에 더하는 값 — 부분 클론(promisor)이 없는 객체를 내려받는 길을 닫는다. 그 내려받기는 레포 설정의
 * `remote.*.uploadpack`·`core.sshCommand` 를 실행한다(실측 2026-12-23). GIT_NO_LAZY_FETCH 는 git 2.45 부터라, 어느 판이나 읽는
 * GIT_ALLOW_PROTOCOL(허용 목록 — 'none' 이라는 프로토콜은 없다)도 준다. 여기서 쓰는 연산은 모두 로컬이다.
 */
export const GIT_CHILD_ENV: Readonly<Record<string, string>> = { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none' };
/**
 * 샌드박스 없이 띄우는 git 에 붙여 설정으로 적은 훅(`hook.<이름>.command`)을 이벤트째 끈다 — 이름을 몰라도 닫힌다(git 2.55 부터, 그 전 판은 모르는
 * 키로 넘긴다). githooks(5) 의 이벤트 전부다(git 2.56).
 */
export const GIT_HOOKS_OFF_ARGS: readonly string[] = [
    'applypatch-msg', 'pre-applypatch', 'post-applypatch', 'pre-commit', 'pre-merge-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'pre-rebase',
    'post-checkout', 'post-merge', 'pre-push', 'pre-receive', 'update', 'proc-receive', 'post-receive', 'post-update', 'reference-transaction', 'push-to-checkout',
    'pre-auto-gc', 'post-rewrite', 'sendemail-validate', 'fsmonitor-watchman', 'p4-changelist', 'p4-prepare-changelist', 'p4-post-changelist', 'p4-pre-submit',
    'post-index-change',
].flatMap((e) => ['-c', `hook.${e}.enabled=false`]);
/** 빈 트리의 객체 id(`rev-parse --show-object-format` 이 주는 이름별) — 속성의 출처로 줘 레포의 `.gitattributes` 를 읽지 않게 한다. */
export const GIT_EMPTY_TREE: Readonly<Record<string, string>> = {
    sha1: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
    sha256: '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321',
};
/** 서버가 고칠 수 있는 설정이 섞인 레포에서 필터를 끌 수 없어 git 을 띄우지 않는 문구(git-config-guard.ts). */
export const GIT_CONFIG_EXPOSED_ERROR = '레포의 git 설정이 연결 폴더 안의 파일을 끌어 쓰는데 그 파일의 필터·훅을 끌 수 없어 실행하지 않았습니다';
/** worktree diff 에 늘 붙이는 인자 — 레포 설정의 외부 diff·textconv 와, 서브모듈 안에서 그것을 다시 여는 `diff.submodule=diff` 를 끈다. */
export const GIT_DIFF_FIXED_ARGS: readonly string[] = ['--no-ext-diff', '--no-textconv', '--submodule=short'];
/**
 * 연결 시점 git 탐지(rev-parse·config 조회)를 감싸는 인라인 프로파일 — 프로파일 파일을 쓰기 전이라 고정 글자를 `sandbox-exec -p` 로 넘긴다.
 * git 은 표준 입출력을 /dev/null 로 다시 열어 그 쓰기만 연다(없으면 "could not open '/dev/null'" 로 실패 — 2026-11-14 실측).
 */
export const GIT_PROBE_PROFILE = '(version 1)(allow default)(deny file-write*)(allow file-write* (literal "/dev/null"))(deny network*)';
/** worktree 연산 직전 대조에서 git 디렉터리가 연결 때 고정한 값과 다를 때의 거절 문구(git 을 띄우지 않는다). */
export const GIT_DIR_MISMATCH_ERROR = 'git 디렉터리가 연결할 때와 달라 worktree 연산을 거부했습니다(폴더 재연결 필요).';
/** 파일 kind 가 git 디렉터리의 금지 경로(자신·config·hooks, worktree 의 .git)를 쓰거나 지우려 할 때의 거절 문구 머리. */
export const GIT_PATH_DENIED_PREFIX = 'git 디렉터리 보호 경로는 쓰거나 지울 수 없습니다: ';
/** 암호화 없는 원격 서버 주소를 거절하는 문구(connection.ts·CLI, 보안 점검 B-6). */
export const PLAIN_REMOTE_REFUSED_ERROR = '서버 주소가 암호화되지 않은 http:// 입니다 — 인증 정보와 파일 내용이 그대로 드러나 연결하지 않습니다. https:// 주소를 쓰세요';
/** 업로드 확인을 기다리는 사이 파일이 다른 것으로 바뀌었다(심링크 갈아 끼우기 등) — 본 것과 다른 파일은 올리지 않는다. */
export const UPLOAD_FILES_CHANGED_ERROR = '확인하는 사이 파일 경로가 바뀌어 업로드하지 않았습니다';
/** 연결 폴더 자리가 심링크 등으로 바뀌어 연결할 때의 폴더가 아니다 — 폴더 밖이 스코프가 되지 않게 그 요청을 거절한다. */
export const FOLDER_MOVED_ERROR = '연결 폴더가 연결할 때와 다른 곳을 가리켜 요청을 거부했습니다(폴더 재연결 필요).';
/** 연 폴더 기준 삭제(held-dir.ts)가 내려가는 깊이 상한 — 단계마다 파일 디스크립터 하나를 잡는다. */
export const HELD_DEPTH_MAX = 256;
/** 연 폴더 기준 삭제가 한 폴더에서 한꺼번에 지우는 파일 수. */
export const HELD_REMOVE_PARALLEL = 32;
/** read 가 자격증명 파일을 거절하는 문구 머리(보안 점검 B-5) — 모델이 읽는다. */
export const SECRET_READ_DENIED_PREFIX = '자격증명 파일로 보여 읽지 않습니다(내용이 필요하면 사용자에게 물어보세요): ';
/** 파일 도구가 닫힌 자리(closed.ts)를 거절하는 문구의 앞부분 — 뒤에 요청 경로가 온다. */
export const CLOSED_PLACE_ERROR = '자격증명이 있을 수 있는 자리라 다루지 않습니다: ';
/** 닫힌 자리가 든 폴더를 통째로 지우려 할 때. */
export const HOLDS_CLOSED_ERROR = '자격증명이 들어 있을 수 있어 폴더째 지우지 않습니다: ';
/** 닫힌 자리를 정하지 못해 파일을 다루지 않을 때 — 뒤에 까닭을 붙인다. */
export const CLOSED_UNKNOWN_ERROR = '연결 폴더를 준비하지 못해 파일을 다루지 않습니다. 다시 연결하세요: ';
/** worktree diff 에서 자격증명 파일의 본문 자리에 넣는 줄(worktree-diff.ts). */
export const DIFF_SECRET_OMITTED_LINE = '# 내용 생략 — 자격증명 파일';
/** 코어가 직접 읽는 gitfile(`gitdir: <경로>`) 크기 상한(바이트) — 경로 한 줄이면 충분하다(PATH_MAX 1024). 넘으면 gitfile 이 아니다. */
export const GITFILE_MAX_BYTES = 4096;

/**
 * 허용한 명령이 쓰는 도구 캐시(홈 기준) — 연결 폴더마다 따로다: `<이 폴더>/<키>`(키는 연결 폴더 실경로의 sha256 앞 16자리 16진수, exec-cache.ts).
 *
 * 홈의 캐시(`~/.npm`·`~/.cache`·`~/Library/Caches`·`~/.cargo/registry`…)에는 쓰기를 하나도 열지 않는다. 그 폴더들은 사용자가 샌드박스 **밖에서**
 * 쓰는 도구도 읽는다: 받아 둔 패키지 소스·컴파일 결과·실행 파일이 섞여 있어, 허용한 명령 하나가 바꿔 두면 사용자의 다음 빌드가 샌드박스 밖에서
 * 그것을 실행했다. 실행되는 자리를 골라 막는 목록은 도구마다 자리가 달라 늘 모자랐다(보안 점검 F-2 의 남은 틈). 캐시를 나누면 도구 이름을 몰라도 닫힌다.
 */
export const EXEC_CACHE_SUBPATH = '.openmake/exec-cache';
/** 전용 캐시 폴더 이름의 길이(16진수 글자 수). */
export const EXEC_CACHE_KEY_LENGTH = 16;
/** 캐시 자리를 옮기는 환경변수(기기 주인만 정한다) — 다른 디스크에 두거나 시험이 홈을 건드리지 않게 할 때. */
export const EXEC_CACHE_DIR_ENV = 'OMK_BRIDGE_EXEC_CACHE';
/** 임시 폴더 — 전용 캐시 안. 끝의 `/` 는 macOS 의 TMPDIR 관행이다(이름을 바로 붙이는 스크립트가 있다). */
export const EXEC_CACHE_TMP = 'tmp';
/** Linux 샌드박스가 `/tmp` 로 보이는 폴더 — 전용 캐시 폴더 이름 뒤에 붙인다(그 옆에 둔다). */
export const EXEC_CACHE_SHARED_TMP_SUFFIX = '-tmp';
/**
 * 도구를 전용 캐시로 보내는 환경변수 — `{cache}` 자리에 그 폴더가 들어간다. 여기 없는 도구는 홈 캐시에 쓰지 못해 캐시 없이 돌거나 실패한다(열리지
 * 않는다). Playwright·Puppeteer·Cypress 의 브라우저 폴더는 옮기지 않는다 — 이미 받아 둔 것을 못 찾게 된다(새로 받는 것은 사용자가 직접 한다).
 */
export const EXEC_CACHE_ENV: Readonly<Record<string, string>> = {
    TMPDIR: '{cache}/tmp/', XDG_CACHE_HOME: '{cache}/xdg', JAVA_TOOL_OPTIONS: '-Djava.io.tmpdir={cache}/tmp', CLANG_MODULE_CACHE_PATH: '{cache}/clang',
    npm_config_cache: '{cache}/npm', npm_package_config_node_gyp_devdir: '{cache}/node-gyp', COREPACK_HOME: '{cache}/corepack', PNPM_HOME: '{cache}/pnpm',
    YARN_GLOBAL_FOLDER: '{cache}/yarn', BUN_INSTALL_CACHE_DIR: '{cache}/bun', DENO_DIR: '{cache}/deno', electron_config_cache: '{cache}/electron',
    PIP_CACHE_DIR: '{cache}/pip', UV_CACHE_DIR: '{cache}/uv', CARGO_HOME: '{cache}/cargo', GOMODCACHE: '{cache}/go-mod', GOCACHE: '{cache}/go-build',
    GRADLE_USER_HOME: '{cache}/gradle', MAVEN_OPTS: '-Dmaven.repo.local={cache}/m2', COMPOSER_CACHE_DIR: '{cache}/composer',
};
/** 폴더째 옮겨 간 도구가 계속 읽어야 하는 사용자 설정 — [전용 캐시의 하위 폴더, 홈의 폴더, 이름들]. 심링크만 둔다(원본은 읽기 전용이다). */
export const EXEC_CACHE_LINKS: readonly (readonly [string, string, readonly string[]])[] = [
    ['cargo', '.cargo', ['config', 'config.toml', 'credentials', 'credentials.toml']],
    ['gradle', '.gradle', ['gradle.properties', 'init.gradle', 'init.gradle.kts', 'init.d']],
];
/** 이만큼 쓰지 않은 전용 캐시(연결하지 않게 된 폴더의 것)는 다음 연결 때 지운다. */
export const EXEC_CACHE_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** 전용 임시 폴더에서 이만큼 지난 것은 다음 연결 때 지운다 — macOS 가 자기 임시 폴더를 비우는 주기와 같다. */
export const EXEC_TMP_KEEP_MS = 3 * 24 * 60 * 60 * 1000;
/**
 * 사용자 임시 폴더(`/private/var/folders/…/T`)에서 여는 이름 — TMPDIR 을 따르지 않는 도구가 만드는 무작위 이름뿐이다: `mktemp`(점 + 10자)·
 * SwiftPM·Chrome(점 + 6자)·Foundation 의 바꿔 쓰기 자리. 폴더째 열면 그 안의 `node-compile-cache`·`xcrun_db`(와 옆 폴더 `C` 의 clang 모듈 캐시)를 바꿔
 * 사용자의 다음 `node`·`git`·`clang` 이 샌드박스 밖에서 다른 코드를 돌렸다(2026-12-24 실측 — 소스는 그대로인데 심어 둔 컴파일 결과가 실행됐다).
 */
export const USER_TMP_WRITE_REGEX = '^/private/var/folders/[^/]+/[^/]+/T/([^/.]+(\\.X+)?\\.' + '[A-Za-z0-9]'.repeat(10)
    + '|(TemporaryDirectory|com\\.google\\.Chrome)\\.' + '[A-Za-z0-9]'.repeat(6) + '|TemporaryItems)(/|$)';
/**
 * 툴 캐시 폴더 전체 — 연결 때 이 안의 심링크는 따라가지 않는다(`linkFollowable`). 지금은 이 폴더들에 쓰기를 열지 않지만, 열던 예전 판의
 * 자식이 심어 둔 링크도 믿지 않는다.
 */
export const CACHE_SUBPATHS = ['.npm', '.cache', 'Library/Caches', '.cargo', '.gradle', '.m2', '.yarn', '.pnpm-store', 'go/pkg'];
/**
 * 샌드박스 밖에서 도는 프로그램에게 일을 시키는 길 — 쓰기·읽기 규칙은 자식에게만 걸리고, 부탁받은 쪽은 사용자 권한 그대로 한다(2026-12-24 실측).
 * `lsopen`: `open x.app`·NSWorkspace 로 띄운 앱은 샌드박스 밖에서 돈다 — 폴더 안에 앱을 만들어 열면 모든 규칙을 비켰다. `appleevent-send`: osascript 로
 * Finder·터미널 등을 부린다. `user-preference-write`: `defaults write` 는 cfprefsd 가 대신 써서 폴더 밖(`~/Library/Preferences`)이 바뀌었다.
 * `launchctl` 의 등록은 샌드박스가 이미 거절한다(시험으로 고정). 유닉스 소켓으로 말하는 데몬(tmux·docker)은 여기서 막지 못한다 — README "남는 위험".
 */
export const OUTSIDE_AGENT_DENY = '(deny lsopen appleevent-send user-preference-write)';
/** CLI·데스크톱 앱·설치본이 함께 쓰는 폴더(홈 기준) — 프로파일은 이 폴더의 읽기를 닫고 아래 자리만 연다. */
export const OWN_DIR = '.openmake';
/** OWN_DIR 안에서 Linux 샌드박스가 가릴 자리를 적어 두는 파일 — OWN_DIR 을 직접 연결해도 파일 도구가 다루지 않는다. */
export const LINUX_SANDBOX_RECORD = 'linux-sandbox.json';
/**
 * `.openmake` 에서 읽기를 여는 자리 — omk·node 같은 도구, 홈을 연결했을 때 작업이 도는 worktree. 나머지는 새로 생기는 이름까지 닫힌다: 설치본의
 * `.env`(`<환경>/llm/.env`)·게이트웨이 키·DB 백업·설정 백업·다른 폴더의 전용 캐시. 막을 이름을 적던 목록은 설치본을 빠뜨렸다. 설치본에서 일하려면 그
 * 폴더를 연결한다(연결 폴더는 다시 열린다).
 */
export const OWN_READ_SUBPATHS = ['bin', 'node', 'node-dist', 'worktrees'];
/**
 * 앱의 지원 폴더(macOS 앱, 옛 macOS 앱, Windows 앱) — SECRET_SUBPATHS 에도 있다. 앱과 헬퍼만 쓰고 가둔 자식은 쓰지 않아 폴더째 닫는다. 파일이 많을 수
 * 있어, 연결할 때 그 안의 링크는 첫 단계만 본다.
 */
export const APP_SUBPATHS = [
    'Library/Application Support/OpenMakeCompanion', 'Library/Application Support/openmake-desktop', 'AppData/Roaming/openmake-companion-desktop',
];
/**
 * 읽기를 차단할 비밀 경로 — 연결 폴더 재허용 줄보다 뒤라 이 안을 연결해도 막힌다. `.openmake/…` 는 CLI·데스크톱 앱 자신의 자격이다(API 키가 든
 * 설정, 로그인 쿠키가 든 브라우저 프로필과 그 다운로드 대기·업로드 사본 폴더 — 보안 점검 B-4·F-5. 데스크톱 앱의 로컬 에이전트가 만드는 MCP 서버
 * 토큰·헤더 `agent.json` 과 대화 기록 `sessions` — H-8, openmake_code 의 모델 서버 키 `providers.json` 과 폴더·꾸러미 허락 기록 `trust.json`,
 * 식별자를 해시하는 열쇠가 든 기록 폴더 `evidence`, 깨진 설정을 옮겨 두는 폴더 `broken`). `.openmake` 의 나머지는 OWN_READ_SUBPATHS 가 닫는다.
 * 끝의 셋은 APP_SUBPATHS 다.
 */
export const SECRET_SUBPATHS = [
    '.ssh', '.aws', '.gnupg', '.kube', '.docker', '.config/gcloud', 'Library/Keychains',
    '.openmake/config.json', '.openmake/browser-profile', '.openmake/browser-profile-downloads', '.openmake/browser-profile-uploads',
    '.openmake/agent.json', '.openmake/sessions', '.openmake/providers.json', '.openmake/trust.json',
    '.openmake/evidence', '.openmake/broken', ...APP_SUBPATHS,
];
/** 연결할 때 비밀 폴더 안에서 링크를 찾는 깊이와, 모두 합쳐 보는 항목 수. */
export const SECRET_LINK_SCAN_DEPTH = 2;
export const SECRET_LINK_SCAN_MAX = 500;
/** 위의 한계를 넘은 곳에 링크가 있는지 보려고 더 훑는 항목 수 — 닫지는 않고 알리기만 한다. 이것도 넘으면 다 보지 못했다고 알린다. */
export const SECRET_LINK_LOOK_MAX = 20_000;
/**
 * 도구 프로파일에서만 더 막는 자격 파일 — 확인 없이 뜨는 자식(폴더의 tsc 등)은 이 파일이 필요 없다(설계 D-7).
 * exec 프로파일에는 넣지 않는다 — 승인된 `npm install`·`gh` 가 쓴다. 목록이라 빠지는 이름이 생긴다(닫는 길은 허용 목록, PR-C).
 */
export const TOOL_SECRET_SUBPATHS = [
    '.npmrc', '.yarnrc.yml', '.netrc', '.git-credentials', '.config/git/credentials', '.config/gh', '.config/hub', '.config/glab-cli',
    '.pypirc', '.cargo/credentials', '.cargo/credentials.toml', '.gem/credentials', '.m2/settings.xml', '.gradle/gradle.properties',
    '.composer/auth.json', '.config/composer/auth.json', '.config/op', '.terraform.d', '.azure', '.vault-token', '.pgpass', '.my.cnf',
    '.boto', '.s3cfg',
];
/**
 * 도구 프로파일이 홈에서 읽기를 여는 허용 목록(홈 기준) — git 설정·mise·버전 파일·node/python 런타임 관리자(설계 2026-11-16
 * D-15·§9 L8). 나머지 홈은 읽기 거절(메타데이터만 허용). 새 관리자는 한 줄 더한다. `Library/Python`(framework 빌드)·`.local/lib`
 * (mise·pyenv·uv 등)은 pytest 탐지가 붙이는 사용자 site(`site.getusersitepackages()`)다.
 */
export const TOOL_HOME_READ_SUBPATHS = [
    '.gitconfig', '.config/git', '.config/mise', '.config/mise.toml', '.mise.toml', 'mise.toml', '.mise.local.toml',
    'mise.local.toml', '.mise', 'mise', '.tool-versions', '.nvmrc', '.node-version', '.python-version', '.local/share/mise',
    '.local/state/mise', '.cache/mise', 'Library/Caches/mise', '.nvm', '.volta', '.fnm', '.local/share/fnm',
    'Library/Application Support/fnm', '.local/state/fnm_multishells', '.asdf', '.asdfrc', '.nodenv', 'n', 'Library/pnpm',
    '.pyenv', '.local/share/uv/python', '.rye', 'miniconda3', 'anaconda3', 'miniforge3', 'mambaforge', 'micromamba',
    'opt/anaconda3', 'opt/miniconda3', '.conda', 'Library/Python', '.local/lib', '.local/bin',
];
/** macOS 가 앱 이름으로 접근 권한 창을 띄우는 홈 위치 — 두 프로파일 모두 내용 읽기를 막고 메타데이터만 둔다(설계 D-16). */
export const HOME_PRIVACY_SUBPATHS = [
    'Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Movies', 'Library/Mobile Documents', 'Library/CloudStorage',
    'Library/Photos', 'Library/Containers', 'Library/Group Containers', 'Library/Daemon Containers',
    'Library/Application Support/AddressBook', 'Library/Calendars', 'Library/Reminders',
];
/** 연결 폴더와 홈 사이 조상 폴더마다 도구 프로파일이 읽기를 여는 이름 — mise·버전 파일의 조상 탐색(설계 §8 M2·§9 L8). */
export const TOOL_ANCESTOR_READ_NAMES = [
    'mise.toml', '.mise.toml', 'mise.local.toml', '.mise.local.toml', '.config/mise.toml', '.config/mise', '.mise', 'mise',
    '.tool-versions', '.nvmrc', '.node-version', '.python-version',
];
/** 조상 이름 줄을 붙이는 조상 폴더 수 상한(연결 폴더에 가까운 것부터). */
export const TOOL_ANCESTOR_MAX = 16;
/** 허용 항목·env 위치의 심링크를 hop 단위로 풀 때 따라가는 심링크 수 상한(설계 D-15 보완 2, 넘으면 버린다). */
export const LINK_HOP_MAX = 8;
/** 추가 subpath(env 위치·심링크 realpath)·git 설정 literal 전체 상한(넘으면 앞에서부터, 조상 이름 줄은 세지 않는다). */
export const TOOL_READ_EXTRA_MAX = 64;
/** git 전역·로컬 설정이 가리키는 파일 literal 상한(설계 D-18). */
export const GIT_CONFIG_READ_MAX = 32;

/**
 * exec 자식 프로세스에 넘기는 env allowlist(2026-10-09 점검 ⑤) — 호스트 env 를 통째로 상속하면
 * 헬퍼의 OMK_COMPANION_API_KEY·사용자 셸의 비밀이 `env` 한 번에 도구 결과로 새어 서버 DB 까지 남는다.
 * PATH 는 exec-path 가 계산한 값으로 따로 넣는다.
 */
export const EXEC_ENV_ALLOWLIST_POSIX = ['HOME', 'USER', 'LOGNAME', 'SHELL', 'TERM', 'COLORTERM', 'LANG', 'LANGUAGE', 'TMPDIR', 'TZ'] as const;
export const EXEC_ENV_ALLOWLIST_PREFIX_POSIX = ['LC_'] as const;
/**
 * 셸 경로 탐색(exec-path)의 로그인 셸·mise 자식에만 더 넘기는 키 — 설정·데이터 "위치"만 가리킨다(비밀 아님).
 * 빼면 위치를 기본값에서 옮긴 사용자(ZDOTDIR 의 zprofile, XDG·MISE_*_DIR 의 mise 설치본)의 PATH 가 덜 잡혀 exec 가 런타임을 못 찾는다.
 * 테스트 러너 탐지·진단은 exec 와 같은 환경이어야 결과가 exec 와 어긋나지 않으므로 이 키를 더하지 않는다.
 * MISE_* 는 mise 문서(mise.jdx.dev/directories.html, configuration.html)의 위치 변수 중 `mise bin-paths` 결과를 바꾸는 것 —
 * MISE_GITHUB_TOKEN 같은 비밀이 같은 접두를 쓰므로 접두 매칭 없이 키를 하나씩 적는다.
 */
export const PATH_PROBE_ENV_EXTRA_POSIX = [
    'ZDOTDIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME',
    'MISE_DATA_DIR', 'MISE_CONFIG_DIR', 'MISE_CACHE_DIR', 'MISE_STATE_DIR',
    'MISE_INSTALLS_DIR', 'MISE_INSTALL_STORE_DIR', 'MISE_PLUGINS_DIR', 'MISE_SHIMS_DIR', 'MISE_SHARED_INSTALL_DIRS',
    'MISE_GLOBAL_CONFIG_FILE', 'MISE_GLOBAL_CONFIG_ROOT', 'MISE_SYSTEM_CONFIG_DIR', 'MISE_SYSTEM_DIR', 'MISE_SYSTEM_CONFIG_FILE',
    'MISE_SYSTEM_DATA_DIR', 'MISE_SYSTEM_INSTALLS_DIR', 'MISE_SYSTEM_SHIMS_DIR',
] as const;
export const EXEC_ENV_ALLOWLIST_WIN32 = [
    'SystemRoot', 'windir', 'SystemDrive', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'USERNAME',
    'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)',
    'NUMBER_OF_PROCESSORS', 'OS',
] as const;

export const WORKTREE_DIR = '.openmake/worktrees';
export const WORKTREE_BRANCH_PREFIX = 'omk-task/';
/** taskId 재검증 — 경로·브랜치명에 들어가므로 UUID 문자만 허용(디렉토리 탈출·옵션 주입 차단). */
export const TASK_ID_RE = /^[a-zA-Z0-9-]{8,64}$/;
/**
 * 종료 정리 때 무시 항목이어도 지워도 되는 폴더 이름 — 설치 명령·도구가 다시 만들 수 있고 요청한 산출물이 놓일 일이 없는 것만
 * (설계 2026-11-18 ignored-cleanup K3). 빌드 산출물 폴더(dist·build·out·target·.next)는 산출물이 놓이는 자리라 넣지 않는다.
 * 서버가 보내지 않는다 — 지울지는 기기가 정한다. 단일 원본은 적합성 `constants.json`.
 */
export const WORKTREE_DISPOSABLE_DIRS: readonly string[] = ['node_modules', '.venv', 'venv', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache'];

/**
 * 서버→디바이스 단방향 알림(bridge_notice) — 종류 화이트리스트와 표시 텍스트 상한.
 * 알림은 표시만 하고 아무것도 실행하지 않는다(임의 RPC 금지). 도구 이름은 서버 발 텍스트라
 * 제어문자를 걷어내고 길이를 자른 뒤에만 호스트로 넘긴다.
 */
export const NOTICE_KINDS: readonly string[] = ['approval_pending'];
export const NOTICE_TOOL_NAME_MAX = 100;
/**
 * approval_pending 의 질문 종류(2026-12-20, 추가 필드 question) — 서버 BridgeNoticeQuestion 과 1:1.
 * model_switch: 역할 모델 전환 질문 · ask: 그 밖의 질문. 이 밖의 값(뒤에 서버가 더한 종류)은 ask 로 읽는다 — 질문인 것은 같다.
 */
export const NOTICE_QUESTION_KINDS: readonly string[] = ['model_switch', 'ask'];
/** 모르는 질문 종류를 읽는 값. */
export const NOTICE_QUESTION_FALLBACK = 'ask';
/** 질문 앞부분(questionExcerpt) 표시 상한(UTF-16 단위) — 서버가 이미 80자(코드 포인트)로 자른 글이라 여유를 둔 방어선. */
export const NOTICE_QUESTION_EXCERPT_MAX = 200;

/**
 * 이 코어가 처리하는 요청 종류 — bridge_hello.capabilities 로 서버에 알린다. core.ts handleExec 의 case 와 1:1
 * (`__tests__/core.test.ts` 가 확인). 서버는 여기 없는 종류를 이 기기로 보내지 않는다.
 */
export const BRIDGE_KINDS: readonly string[] = [
    'exec', 'read', 'write', 'list', 'listAll', 'delete', 'task_end', 'worktree', 'folders', 'lsp_diagnostics', 'code_nav', 'test_runner',
];

/** 로컬 브라우저 요청 종류 — 호스트가 전용 프로필을 주고 Chrome 이 있을 때만 능력 목록에 넣는다(BridgeCore.capabilities). */
export const BROWSER_KIND = 'browser';
/**
 * 브라우저 업로드(uploadFile) 능력 — 요청 종류가 아니라 browser 요청 안의 액션이다(2026-10-06 추가).
 * 이 값을 알리지 않는 구버전 기기에는 서버가 업로드를 보내지 않고 모델에 "이 기기는 업로드를 지원하지 않는다"고 돌려준다.
 */
export const BROWSER_UPLOAD_CAPABILITY = 'browser_upload';
/**
 * 무시(.gitignore) 파일만 만든 작업 폴더를 종료 정리 때 지우지 않는다는 능력(설계 2026-11-18 ignored-cleanup K6).
 * 이 값을 알리지 않는 옛 기기에는 서버가 파일을 만든 것을 아는 작업(write·browser 성공)의 remove 를 보내지 않는다.
 */
export const WORKTREE_KEEP_IGNORED_CAPABILITY = 'worktree_keep_ignored';

/** 요청 만료 판정의 시계 오차 허용(ms) — 서버와 PC 의 시계가 이만큼 어긋나도 정상 요청을 버리지 않는다. */
export const EXPIRY_SKEW_TOLERANCE_MS = 120000;
/** 중복 판정을 위해 기억하는 reqId 수 */
export const SEEN_REQ_MAX = 2000;

/** folders(하위 폴더 열거) 1회 상한 — 서버 BRIDGE_FOLDERS_MAX_ENTRIES 와 같은 축(디바이스측 강제). */
export const FOLDERS_MAX_ENTRIES = 200;

/**
 * 편집 후 진단(lsp_diagnostics) — 1회 실행 타임아웃과 결과 캡.
 * 콜드 스타트(대형 TS 레포의 첫 tsc)를 고려해 exec 보다 짧고 FS 보다 길게 잡는다.
 * 서버측(LOCAL_BRIDGE.LSP_TIMEOUT_MS)이 더 짧으면 서버가 먼저 포기한다 — 그쪽이 fail-open 이라 무해.
 */
export const DIAG_TIMEOUT_MS = Number(process.env.OMK_BRIDGE_DIAG_TIMEOUT_MS || 15000);
/** 파일당 진단 상한 — 한 파일의 연쇄 오류가 결과를 독점하지 않게. */
export const DIAG_MAX_PER_FILE = 20;
/** 전체 진단 상한 — tool_result 팽창 방지(MAX_TOOL_RESULT_CHARS 절단과 이중). */
export const DIAG_MAX_TOTAL = 60;
/** 진단 메시지 1건 길이 상한. */
export const DIAG_MSG_MAX = 300;

/** listAll 재귀 나열 상한. */
export const LIST_ALL_MAX = 1000;

/**
 * 코드 탐색(code_nav) 상한 — 읽기 전용이라 confirmExec 를 거치지 않으므로, 폭주를 막는 것은
 * 전적으로 이 캡이다. 서버(TASK_CODE_NAV)도 같은 축의 캡을 갖지만 디바이스가 자체 강제한다.
 */
export const CODE_NAV_TIMEOUT_MS = Number(process.env.OMK_BRIDGE_CODE_NAV_TIMEOUT_MS || 15000);
/**
 * 실제로 쓰는 code_nav 예산 — 설정한 값(위 상수)은 상한이고, 감싼 관문 제한(FS_OP_TIMEOUT_MS)의 4/5 이하로 묶는다.
 * 예산이 관문보다 늦게 끝나면 잘린 결과 대신 관문 오류가 먼저 나간다(설계 2026-11-15 D-3). 기본값은 12000ms.
 */
export function codeNavBudgetMs(configured: number, gateMs: number): number {
    return Math.min(configured, Math.floor((gateMs * 4) / 5));
}
/** 1회 요청에서 훑을 최대 파일 수(대형 레포 보호). 초과하면 truncated. */
export const CODE_NAV_MAX_FILES = 4000;
/** 내용을 읽을 파일 크기 상한 — 초과 파일은 건너뛴다(번들·미니파이·데이터 덤프). */
export const CODE_NAV_MAX_FILE_BYTES = 512 * 1024;
/** grep 매치 상한(요청이 더 크게 요구해도 이 값으로 자른다). */
export const CODE_NAV_MAX_MATCHES = 400;
/** 한 파일에서 가져올 최대 매치 수 — 한 파일이 결과를 독점하지 않게. */
export const CODE_NAV_MAX_PER_FILE = 20;
/** 매치 줄 1건 길이 상한. */
export const CODE_NAV_LINE_MAX_CHARS = 300;
/** 정규식 소스 길이 상한. */
export const CODE_NAV_PATTERN_MAX_CHARS = 500;
/** 줄 판정이 엔진 한도(V8 스택)를 넘었을 때의 요청 오류 — Rust 코어 code_nav.rs REGEX_TOO_DEEP 와 같은 글자. */
export const CODE_NAV_REGEX_TOO_DEEP_ERROR = '정규식 판정이 너무 깊어 중단했습니다 (역추적 한도 초과) — 패턴을 단순하게 바꾸세요';
/**
 * 탐색에서 제외하는 자격증명 글롭 — 단일 출처는 @openmake/config 의 SENSITIVE_FILE_PATTERNS
 * (서버 approval-gate·셸 폴백과 같은 목록). 승인은 도구 단위라 어떤 파일을 읽을지 사용자에게
 * 보이지 않으므로 정책과 무관하게 거른다. 봉쇄가 아니라 위생 — 경로를 지목한 read 는 그대로
 * 되고, 건너뛴 개수는 결과에 실려 모델이 "파일이 없다"로 오판하지 않는다.
 * 파일뿐 아니라 **같은 이름의 디렉토리도** 건너뛴다(셸 find -prune·rg -g 와 결과를 맞추기 위해).
 */
export { SENSITIVE_FILE_PATTERNS as CODE_NAV_EXCLUDED_FILES } from '@openmake/config';
/**
 * 자격증명 패턴(`.env.*`)에 걸리지만 값이 비어 있는 본보기 파일 — read·list·diff 는 그대로 통과시킨다(소문자로 비교). code_nav 는 서버 셸
 * 폴백(rg 제외 글롭)과 결과가 같아야 해서 이 예외를 쓰지 않는다.
 */
export const SECRET_TEMPLATE_NAMES: readonly string[] = ['.env.example', '.env.sample', '.env.template', '.env.dist'];

/** 탐색에서 제외하는 디렉토리 — 서버 TASK_CODE_NAV.EXCLUDED_DIRS 와 같은 목록(양쪽 강제). */
export const CODE_NAV_EXCLUDED_DIRS: readonly string[] = [
    'node_modules', '.git', 'dist', 'build', '.next', '__pycache__', '.venv', 'venv', 'coverage', '.openmake',
];

/**
 * 파일 kind(read/write/list/listAll/delete/folders) 1회 처리 타임아웃 — OS 가 FS 호출을
 * 무기한 블록하면(외장 볼륨 TCC 권한 미결 실사례, 2026-08-23) 요청을 오류로 해소해
 * 연결(하트비트)을 지킨다. 블록된 호출 자체는 취소할 수 없어 threadpool 스레드는 남는다.
 */
export const FS_OP_TIMEOUT_MS = Number(process.env.OMK_BRIDGE_FS_TIMEOUT_MS || 15000);

/** SBPL 문자열 리터럴 escape. */
export function sbq(p: string): string {
    return `"${String(p).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** 홈 하위 경로 목록을 SBPL subpath 절로. */
export function sbSub(base: string, list: string[]): string {
    return list.map((d) => `(subpath ${sbq(path.join(base, d))})`).join(' ');
}

/**
 * 로컬 브라우저(Companion P2) — 전용 프로필 Chrome 을 CDP 로 제어한다.
 * 액션 형식·상한은 서버 샌드박스 브라우저(infra/task-runtime/browser-actions.mjs)와 같게 둔다.
 */
/** 한 번의 요청에서 실행하는 액션 수 상한 */
export const BROWSER_MAX_ACTIONS = 40;
/** 액션 1개의 대기 상한(ms) — 요소 대기·이동 완료 */
export const BROWSER_ACTION_TIMEOUT_MS = Number(process.env.OMK_BRIDGE_BROWSER_TIMEOUT_MS || 20000);
/** selector 없는 extractText·extractHtml 이 문서 읽기(readyState !== 'loading')를 기다리는 상한(ms) — 넘으면 던지지 않고 결과에 loading: true 를 싣는다 */
export const BROWSER_EXTRACT_READY_MS = Number(process.env.OMK_BRIDGE_BROWSER_EXTRACT_READY_MS || BROWSER_ACTION_TIMEOUT_MS);
/** wait 액션의 상한(ms) */
export const BROWSER_WAIT_MAX_MS = 10000;
/** 추출 결과(text·html) 길이 상한(chars) */
export const BROWSER_EXTRACT_MAX_CHARS = 8000;
/** snapshot 이 돌려주는 상호작용 요소 수 상한 */
export const BROWSER_SNAPSHOT_MAX_ELEMENTS = 100;
/** snapshot 요소 이름 길이 상한 */
export const BROWSER_SNAPSHOT_NAME_MAX = 120;
/** 입력 뒤 결과에 되돌려 주는 값의 길이 상한 — 모델이 "들어갔는지" 확인하는 용도라 앞부분이면 충분하다 */
export const BROWSER_FILL_ECHO_MAX_CHARS = 200;
/** uploadFile 한 번에 올리는 파일 수 상한 */
export const BROWSER_UPLOAD_MAX_FILES = 10;
/** uploadFile 파일 하나의 크기 상한(bytes) — 서버의 파일 쓰기 상한(LOCAL_BRIDGE_MAX_WRITE_BYTES 기본 8MiB)과 같은 값 */
export const BROWSER_UPLOAD_MAX_FILE_BYTES = Number(process.env.OMK_BRIDGE_UPLOAD_MAX_FILE_BYTES || 8 * 1024 * 1024);
/** CDP 명령 1회 응답 상한(ms) */
export const BROWSER_CDP_TIMEOUT_MS = 30000;
/** CDP 메시지 하나의 크기 상한(bytes) — 페이지가 만든 큰 응답이 메모리를 끝없이 쓰지 않게. 넘으면 연결을 끊는다 */
export const BROWSER_CDP_MAX_MESSAGE_BYTES = 100 * 1024 * 1024;
/** Chrome 기동 후 디버깅 파이프로 첫 답이 올 때까지의 대기 상한(ms) */
export const BROWSER_LAUNCH_TIMEOUT_MS = 20000;
/** 정리할 때 Chrome 종료를 기다리는 상한(ms) */
export const BROWSER_EXIT_WAIT_MS = 5000;
/** 요소·주소 폴링 간격(ms) */
export const BROWSER_POLL_MS = 100;
/** 누르기 뒤 이동이 시작되는지 지켜보는 시간(ms) */
export const BROWSER_CLICK_SETTLE_MS = 250;
/** 작업별 탭 수 상한 — 넘으면 가장 오래된 작업의 탭을 닫는다 */
export const BROWSER_MAX_TABS = 4;
/** 로컬 브라우저에서 동시에 실행하는 작업 수 — 같은 작업은 순서대로, 다른 작업은 이 수까지 함께(넘으면 대기). BROWSER_MAX_TABS 보다 작아야 회수할 탭이 남는다 */
export const BROWSER_MAX_CONCURRENT = 3;
/** 확인창 기록 문구 길이·개수 상한(한 액션) */
export const BROWSER_DIALOG_MESSAGE_MAX = 300;
export const BROWSER_DIALOG_RECORD_MAX = 20;
/** 호출이 끝날 때 이 작업의 받는 중인 다운로드를 기다리는 상한(ms) — 넘으면 inProgress 로 싣고 끝난 결과는 다음 호출에 싣는다 */
export const BROWSER_DOWNLOAD_WAIT_MS = Number(process.env.OMK_BRIDGE_BROWSER_DOWNLOAD_WAIT_MS || 5000);
/** 다운로드 귀속용 새 창 표(새 창 targetId → 연 탭의 작업) 크기 상한 — 넘으면 가장 오래된 것부터 버린다(닫힘 이벤트로는 지우지 않는다) */
export const BROWSER_POPUP_TRACK_MAX = 64;
/** 다운로드 저장 이름이 겹칠 때 " (n)" 을 붙여 보는 횟수 상한 */
export const BROWSER_DOWNLOAD_NAME_TRIES = 100;
/** 다운로드 대기 폴더 = 전용 프로필 폴더 + 이 접미사(연결 폴더 밖, Chrome 은 여기에 `<guid>` 이름으로만 받는다) */
export const BROWSER_DOWNLOAD_STAGING_SUFFIX = '-downloads';
/** 업로드할 파일의 사본을 두는 폴더 이름 = 프로필 디렉토리 + 이 접미사(browser/upload-staging.ts) */
export const BROWSER_UPLOAD_STAGING_SUFFIX = '-uploads';
/** 전용 Chrome 을 띄우는 프로필 — 기동 전에 이 프로필의 `Preferences` 기본 다운로드 폴더를 대기 폴더로 맞춘다(설계 B-9, 둘은 같아야 한다) */
export const BROWSER_PROFILE_DIRECTORY = 'Default';
/** 다운로드 제안 이름이 경로 글자(/ \ NUL)를 품거나 빈·점 이름일 때 쓰는 이름 */
export const BROWSER_DOWNLOAD_FALLBACK_NAME = 'download';
/** 화면 없이 띄울지 — 테스트·서버 환경용. 기본은 사용자에게 보이는 창 */
export const BROWSER_HEADLESS = process.env.OMK_BRIDGE_BROWSER_HEADLESS === '1';
/** snapshot·smartClick 이 다루는 상호작용 역할 */
export const BROWSER_INTERACTIVE_ROLES: readonly string[] = [
    'button', 'link', 'textbox', 'checkbox', 'radio', 'combobox', 'menuitem',
    'tab', 'switch', 'searchbox', 'slider', 'spinbutton', 'option',
];
