# OpenMake Code (SwiftUI 네이티브 데스크톱)

메뉴바 상주 **로컬 에이전트 컴패니언** — 폴더 연결·디바이스 상태·exec 승인·작업 알림(종료·승인 대기)·웹 딥링크만 담당한다.
채팅 등 깊은 UI 는 웹(chat.example.com)이 전담한다 (plan §1 비목표: 채팅 UI 재구현 금지). 에이전트 작업 목록·상세(읽기)는 앱에도 있다(단계 ③, 0.7.0).
Plan: `docs/proposals/2026-08-22-desktop-native-companion-plan.md` (로컬 보관).

## 구조

```
helper/src/helper.mjs    # Node 헬퍼 — @openmake/local-bridge-core 의 stdio JSON-lines 어댑터 (앱은 0.4.0 부터 쓰지 않는다 — PR-2.2 에서 삭제)
helper/harness.cjs       # 헬퍼 회귀 하네스 (build.sh 가 게이트로 실행). `--helper <실행 파일>` 로 omk-helper 등 다른 헬퍼를 같은 단언으로
OpenMakeCompanion/       # SwiftPM 앱 (MenuBarExtra + 설정 + HelperManager + Updater + LegacyMigration + 작업 창 Tasks*·TaskDisplay·TaskApiClient) — SwiftPM 이름은 그대로
  Generated/             # lib/ffi.sh 생성물(커밋 안 함) — OmkFfiCore.xcframework(libomk_ffi.a) + OmkFfi/omk_ffi.swift
lib/ffi.sh               # omk-ffi 정적 라이브러리 → UniFFI Swift 바인딩·XCFramework (build.sh·CI 공용, 가짜 도구 시험 lib/ffi.test.mjs)
THIRD_PARTY_NOTICES.md   # 앱에 링크되는 MPL-2.0 크레이트(uniffi) 고지 — build.sh 가 Contents/Resources 로 복사
Localization/            # <lang>.lproj/Localizable.strings — ko(개발 언어)·en·ja·zh-Hans·de
check-l10n.sh            # 다국어 표 게이트 (build.sh·CI 공용)
build.sh                 # omk-helper 릴리스 빌드(cargo) → 하네스(--helper, 게이트) → l10n 게이트 → lib/ffi.sh → swift build → .app 조립 → ad-hoc 서명·검증 → dmg
```

- 브리지 보안 코어(경로 스코프·exec 3단 방어·git 고정 조립·worktree)는 Swift 로 재구현하지 않는다(plan §6 게이트). 앱에 넣는 배포본은 `apps/openmake-code` 의 Rust 코어(0.4.0~0.5.x 는 사이드카 `omk-helper`, 0.6.0 부터 같은 프로세스 안 `omk-ffi`)이고, 계약 원본·적합성 fixture 는 종전대로 `packages/local-bridge-core` 에 있다. `apps/openmake-code` 는 2026-12-22 부터 이 앱(0.7.2)을 다시 빌드할 때만 쓰는 동결 사본이다 — Rust 코어 개발은 https://github.com/openmake/openmake_code 에서 한다.
- 앱↔호스트 계약은 0.6.0 부터 UniFFI 표면(`BridgeHost`·`HostListener`·`HostEvent`, `apps/openmake-code/crates/omk-ffi/README.md`)이다. 이벤트·명령의 뜻은 종전 stdio 계약(`helper.mjs` 상단 주석, `omk-helper` README)과 같다. confirm 응답은 항상 앱(사용자 다이얼로그)만 발원.
- **서버 주소(설정)**: 주소 하나를 자유 입력한다 — 브라우저에서 OpenMake 를 여는 주소(또는 API 주소). 헬퍼가 그 주소의 `GET /api/desktop/config` 로 서버의 API·웹 포트를 물어 연결 주소와 웹 주소를 정한다(`packages/local-bridge-core` 의 `endpoints`). 넣은 포트가 웹 포트면 연결은 API 포트로, API 포트면 웹은 웹 포트로, 둘 다 아니면(앞단 프록시) 넣은 주소 그대로. 조회 경로가 없는 구버전 서버는 넣은 주소를 그대로 쓴다. 종전의 선택지 2개(chat.example.com / localhost:52416)는 없앴고, "로컬"로 저장돼 있던 설정은 `http://localhost:52416` 으로 옮긴다.
- 인증: API key(`omk_live_*`, bridge 스코프) → Keychain 저장, 호스트엔 `BridgeHost.start` 의 인자로만 전달(설정·환경·로그에 넣지 않는다 — 0.5.x 까지는 헬퍼 stdin 의 `auth`). 키 발급은 웹의 **API 액세스 페이지(`/api-access`)** — 설정 화면의 "API 액세스 페이지 열기" 버튼이 연다.
- **다중 루트(0.2.0)**: 메뉴 "작업 폴더 추가…" 로 여러 루트를 각각 연결 — 루트당 독립 브리지 연결(파생 deviceId = base id + 경로 해시)이라 **서버·프로토콜 무변경**, 웹엔 루트마다 별개 디바이스로 표시(기존 디바이스 선택기 사용). 유저당 총 디바이스 수는 서버 `LOCAL_BRIDGE_MAX_DEVICES`(기본 3)가 강제 — 초과는 해당 루트 상태에 서버 오류로 표면화. 스코프·샌드박스·일괄승인 회수는 루트별 독립(코어 인스턴스 분리).
- **승인 대기 알림(0.2.6)**: 로컬 실행 작업이 도구 승인·`ask_human` 응답을 기다리며 멈추면 서버가 그 디바이스로 `bridge_notice`(단방향, 필드 화이트리스트)를 보내고 앱이 네이티브 알림을 띄운다(클릭 → `/agent-tasks?task=<id>`). 종전 설계는 "승인 대기 알림은 웹 푸시 담당 — 중복 구현 금지" 였으나, 웹 푸시는 설정에서 켜야 하는 opt-in 이라 운영 구독 0건 = 실제 도달 0 이어서 바꿨다. 코어는 알림을 검증(종류·taskId 형식·도구명 제어문자·길이)해 넘길 뿐 아무것도 실행하지 않고, 구 디바이스는 모르는 type 을 무시한다(추가 전용).
- **다국어(0.2.6)**: 웹과 같은 언어(ko·en·ja·zh-Hans·de). 문자열은 `L("키")` → `Localization/<lang>.lproj`, 앱 번들 `Contents/Resources` 로 복사하고 `CFBundleDevelopmentRegion=ko`(웹 `DEFAULT_LOCALE`). 헬퍼·코어의 상태 문구는 한국어 원문 + 상태 코드(`code`·`arg`)로 오고 앱이 코드로 번역한다. 새 문구를 넣으면 모든 표에 추가 — `check-l10n.sh` 가 키 불일치·누락 키를 막는다.
- **로컬 브라우저(0.3.0)**: 설정의 "에이전트의 브라우저 사용 허용"을 켜면 헬퍼를 `OMK_COMPANION_BROWSER=1` 로 띄우고, 코어가 전용 프로필(`~/Library/Application Support/OpenMakeCompanion/browser-profile`) Chrome 을 CDP 로 제어한다(평소 Chrome 프로필은 쓰지 않는다). 서버에는 능력 목록의 `browser` 로 알리며, 서버 쪽 게이트(`LOCAL_BRIDGE_BROWSER_ENABLED`)가 켜져 있어야 도구가 노출된다. 사이트 정책 판정·제어권·중지 로직은 전부 코어(`packages/local-bridge-core/src/browser`)에 있고, 앱은 메뉴("브라우저 넘겨받기/돌려주기", "브라우저 작업 중지")와 설정 토글만 담당한다(stdio 명령 `browserControl`·`browserStop`).
- **넘겨받기 알림(0.3.1)**: "브라우저 넘겨받기"·"돌려주기"를 누르면 헬퍼가 서버에 `bridge_event { kind: 'browser_control', user }` 를 보낸다(단방향, 다시 연결될 때도 현재 상태를 한 번 더 보낸다). 서버가 `LOCAL_BRIDGE_TAKEOVER_PARK` 를 켰으면 넘겨받은 동안 작업을 주차해 실행 자리를 비우고, 돌려주면 같은 브라우저 호출부터 재개한다. 이 알림을 모르는 구버전 서버는 조용히 버린다.
- **Rust 헬퍼(0.4.0)**: 기능은 0.3.9 와 같다. 앱이 Node 런타임 + `helper.cjs` 대신 `Contents/MacOS/omk-helper`(Rust, 같은 stdio 계약)를 띄워 node 런타임을 동봉하지 않는다. 헬퍼는 종료 때 자기가 띄운 Chrome 을 정리한 뒤 끝나고, 설정 변경으로 헬퍼를 다시 띄울 때 앱은 옛 헬퍼가 실제로 끝날 때까지 기다린 뒤 새 헬퍼로 폴더를 다시 연결한다. **업데이트 뒤 키체인 창**: ad-hoc 서명이라 빌드마다 앱 신원(cdhash)이 달라 새 버전은 옛 Keychain 항목을 창 없이 읽지 못한다. 0.4.0 부터 자동 업데이트는 옛 버전이 API key 를 이름 있는 파이프(`~/Library/Application Support/OpenMakeCompanion/key-handoff`, 0600, 최대 30초, 디스크·인자·환경·로그에 남지 않음)로 새 버전에 넘기고 새 버전이 첫 기동에 다시 저장해 묻지 않는다. 0.3.x 에서 0.4.0 으로 올라올 때는 넘겨주는 코드가 없어 키체인 창이 한 번 뜬다 — "항상 허용"(로그인 키체인 암호) 또는 거부한 뒤 설정에서 키를 다시 넣는다. dmg 를 손으로 받아 덮어쓴 설치도 묻는다. 키체인 조회는 실행당 한 번만 한다(거부해도 창은 한 번).
- **exec 중단 사유(0.4.1)**: 기기 명령이 시간 제한(120초)이나 출력 상한(1MB)으로 끊기면 결과 stderr 끝에 사유 한 줄(`[명령이 시간 제한(120초)을 넘어 중단됐습니다 — …]`·`[출력이 상한(1MB)을 넘어 중단됐습니다 — …]`)과 표식(`timedOut`·`truncated`)을 싣는다 — 모델이 원인을 추측하지 않게. 종료 코드는 그대로 1. 앱 코드 변경은 없고 동봉 코어만 바뀐다.
- **브라우저 중지가 진행 중 대기를 끊음(0.4.2)**: 메뉴의 "브라우저 작업 중지"·"브라우저 넘겨받기"가 다음 액션까지 기다리지 않고 진행 중인 이동(`goto`)·`wait`·요소 대기·문서 대기를 바로 끊고, 그 탭의 이동을 멈춘다(`Page.stopLoading` — 에이전트가 건 이동이 뒤늦게 페이지를 바꾸지 않게). 결과 문구·표식은 액션 사이 중지와 같고, 중지된 요청은 진행 중 다운로드를 기다리지 않는다(다음 요청에 실린다). 마우스·키 입력 묶음·새 창 따라가기·저장·업로드는 끝까지 보낸 뒤 멈춘다. 읽는 중에 끊기면 반쯤 읽힌 페이지가 남을 수 있고, 누르기·Enter 로 보낸 폼은 서버에 닿았어도 결과는 "중지"다. 요청 끝의 주소 읽기 도중 온 중지는 끊지 못한다. 앱 코드 변경은 없고 동봉 코어만 바뀐다. Windows 앱(TS 코어)은 아직 다음 액션부터 멈춘다.
- **도구·명령의 홈 읽기 좁히기(0.4.3)**: 확인 없이 뜨는 도구(tsc·python·git·mise 진단)의 홈 읽기를 허용 목록(런타임·버전 파일·git/mise 설정 + 연결 폴더·작업 트리)으로 바꾸고, 승인된 명령도 Desktop·Documents·Downloads·Pictures·Music·Movies·iCloud·CloudStorage·사진·연락처·캘린더·미리 알림 내용을 읽지 못하게 한다(연결 폴더가 그 안이면 그 폴더는 다시 연다). 홈을 훑는 명령이 앱 이름의 macOS 접근 권한 창을 여러 개 띄우던 것을 막는다. 인터프리터·의존에 닿지 못하면 가짜 진단을 내지 않는다. 사이트 정책 호스트 패턴 판정을 정규식 없이 선형으로 한다(판정 결과는 같다). 앱 코드 변경은 없고 동봉 코어만 바뀐다. Windows 앱은 해당 없음(샌드박스 없음).
- **OpenMake Code 로 넘어가는 다리(0.4.4)**: 업데이터가 `GET /api/desktop/latest` 의 `macos` 블록(새 정체성 OpenMake Code, `OpenMake-Code-*.dmg`·sha256 64자)을 먼저 보고, 지금보다 높으면 `native` 대신 그쪽으로 바로 간다(판단은 순수 함수 `UpdateChoice`, 정체성 글자는 `AppIdentity.swift`). 안내 창 뒤 `Contents/Resources/successor-replace.sh` 가 dmg 의 번들 ID(`cc.openmake.code`)·버전을 확인하고 같은 폴더에 `OpenMake Code.app` 을 놓아 연다 — 새 프로세스가 15초 안에 뜨고 5초 살아 있을 때만 이 앱을 지운다. 그 전에 실패하면 새 앱을 끝내고 되돌린 뒤 이 앱을 다시 연다(새 앱을 끝내지 못하면 다시 열지 않고 직접 종료를 안내). 교체 중에는 지원 폴더에 진행 표식 `successor-pending`(`<스크립트 PID> <그 시작 시각 epoch 초>`)을 두어, 새 앱이 확정 전에 옛 Keychain 항목·옛 앱을 치우지 않게 한다. API key 는 종전 FIFO 로 넘긴다. 실패한 버전은 `update.successorFailedVersion` 에 적혀 기동 때 자동 확인이 건너뛰고(메뉴의 업데이트 확인은 다시 시도), OpenMake Code 가 이미 실행 중이면 받지 않는다. `macos` 블록이 없으면 0.4.3 과 같다.
- **새 앱 OpenMake Code(0.5.0)**: 정체성을 뒤집었다 — 앱 이름·실행 파일 `OpenMake Code`, 번들 ID·Keychain 서비스 `cc.openmake.code`, dmg `OpenMake-Code-<v>-arm64.dmg`(글자는 `AppIdentity.swift` 한곳). 지원 폴더 `OpenMakeCompanion/` 은 그대로다. 업데이터는 `macos` 블록만 읽고 같은 정체성 교체만 한다(후속 앱 교체 스크립트는 main 에서 지웠다). 첫 실행 이전(`LegacyMigration`): 기동은 키 넘겨받기(FIFO) → 옛 앱(OpenMake Companion)이 돌면 묻지 않고 종료 요청·최대 5초 대기(끝나지 않으면 이번 실행은 이전·연결을 하지 않고 안내만) → 옛 도메인의 설정 5개·옛 Keychain 항목을 옮김 → 연결 → 알림 권한 → 옛 앱 휴지통 안내 순이다. 다리의 교체 표식이 살아 있는 동안(그 PID 의 커널 시작 시각이 같거나, 달라도 다리 스크립트 자신이면)은 옛 Keychain 항목·옛 앱을 치우지 않고 `migration.v1 = cleanup-pending` 으로 다음 기동에 넘긴다. 옛 항목 삭제는 새 서비스에 키가 실제로 저장돼 있음을 Keychain 재조회로 확인한 뒤에만 한다. 손 설치는 옛 항목을 읽을 때 Keychain 창이 한 번 뜬다(ad-hoc 서명의 알려진 한계). ad-hoc 서명에서는 옛 앱의 Keychain 항목(`cc.openmake.companion`)이 삭제되지 않고 남을 수 있다 — 옛 앱 전용으로 묶여 있어 다른 앱은 창 없이 읽지 못한다(삭제는 한 번만 시도하고 실패 OSStatus 를 로그에 남긴다, D-175). 휴지통 안내는 새 앱과 같은 폴더의 `OpenMake Companion.app`(번들 ID `cc.openmake.companion`)만 대상으로 한다.
- **코어 동봉 갱신(0.3.9)**: 앱 코드 변경은 없고 동봉 코어만 바뀐다 — code_nav 의 깊은 정규식이 스택을 넘기면 "정규식 판정이 너무 깊어 중단했습니다 (역추적 한도 초과) — 패턴을 단순하게 바꾸세요" 로 답하고(#1791), 헬퍼 종료 때 띄우는 중인 로컬 브라우저 Chrome 을 끄고 이후 연결을 거부한다.
- **게시 자동화 시험(0.3.8)**: 기능 0.3.7 과 같음 — 코드 변경 없이 버전만 올려 데스크톱 게시 자동화를 시험한다.
- **재연결 hello 중복 방지·mise 위치 변수(0.3.7)**: 코어가 hello 를 자기가 연 소켓에만 보내고, 그 소켓이 끊기면 대기 중인 hello 를 취소한다 — 지연(300ms) 전에 끊긴 소켓의 타이머가 재연결로 열린 새 소켓에 hello 를 한 번 더 보냈다. 셸 경로 탐색에는 mise 의 설치본·설정 위치 변수를 넘겨, 위치를 기본값에서 옮긴 사용자의 PATH 도 잡는다(비밀값 변수는 계속 넘기지 않는다). 앱 코드 변경은 없고 동봉 코어만 바뀐다.
- **끊긴 연결 감지(0.3.6)**: 코어가 30초마다 서버에 ping 을 보내고, 75초 동안 아무 프레임도 오지 않으면 연결을 끊어 재연결한다. 접속 시도에도 30초 제한을 둔다. 네트워크가 잠깐 끊겨 반쯤 죽은 연결은 close 가 오지 않아, 앱은 떠 있는데 서버에는 미연결로 남았다(2026-10-10 실측 34분, 앱을 다시 열어야 풀렸다). 앱 코드 변경은 없고 동봉 코어만 바뀐다.
- **고정 명령 환경 제한(0.3.5)**: 코어가 exec 뿐 아니라 고정 명령(셸 경로 탐색·테스트 러너 탐지·진단·worktree git)의 자식 환경도 allowlist 로 제한한다(#1200). 앱 코드 변경은 없고 동봉 코어만 바뀐다.
- **헬퍼 키 전달 경로(0.3.4)**: API key 를 헬퍼의 환경변수가 아니라 stdin 첫 줄(`{cmd:'auth',apiKey}`)로 준다. 프로세스 시작 환경은 같은 사용자의 다른 프로세스가 읽을 수 있어(`sysctl KERN_PROCARGS2`), 샌드박스 안에서 승인된 명령이 헬퍼의 키를 읽어 낼 수 있었다 — 헬퍼가 읽은 뒤 `process.env` 에서 지워도 시작 환경은 남는다.
- **업로드·정책 차단 표식(0.3.3)**: 코어가 로컬 브라우저 파일 업로드 액션 `uploadFile`(연결된 허용 폴더 안의 파일만, 매번 사용자 승인)을 지원하고 능력 `browser_upload` 를 알린다. 정책·사용자 제어로 막은 호출에는 결과에 `policyBlock` 표식을 실어 서버가 감사 기록을 남긴다(#1177 · #1178).
- **인증 사유 표시(0.3.2)**: 서버가 키 폐기·만료·비활성, 계정 비활성·삭제, bridge 스코프 없음으로 연결을 닫으면(1008 + 사유) 그 폴더의 상태에 사유를 보여 준다("API key 가 폐기되었습니다 — 새 키를 발급해 설정에 넣으세요" 등, 5개 언어). 코어는 이 사유로 닫힌 뒤 10분 간격으로만 다시 시도하고(`AUTH_RETRY_MS`), 설정에서 API key 를 바꾸면 헬퍼를 다시 띄워 새 키로 바로 붙는다. hello 의 `authClose` 로 새 코어임을 알려야 서버가 게스트 연결을 사유와 함께 닫으므로, 구버전 서버에서는 종전처럼 "서버 오류" 로 보인다.
- 업데이트: `GET /api/desktop/latest` 의 `macos` 블록 — sha256 검증 후 분리 스크립트가 교체·재실행 (구 Electron updater.js 에서 이식). **macOS 는 네이티브 앱만 배포한다(2026-09-11)** — 매니페스트의 macOS 블록은 `native`(옛 정체성 OpenMake Companion — 다리 0.4.x)와 `macos`(이 앱 OpenMake Code) 둘이고, 이 앱은 `macos` 만 읽는다. 옛 앱은 다리(0.4.4)부터 `macos` 블록을 보고 이 앱으로 갈아탄다. 최상위(기본) 값은 `native` 를 따르며, 구 Electron dmg 는 게시·다운로드에서 제거됐다. 서버 브리지 등록도 API key(bridge 스코프) 연결만 받는다(쿠키 로그인 연결 = 구 Electron 앱 경로 차단).

- **같은 프로세스 브리지 호스트(0.6.0)**: 기능은 0.5.0 과 같다. 앱이 `Contents/MacOS/omk-helper` 를 띄우는 대신 같은 Rust 호스트 로직(`omk-bridge-host`)을 정적 라이브러리 `omk-ffi`(UniFFI)로 앱 안에서 돌린다 — 번들에 `omk-helper` 가 없다. 호스트는 종료 때 Chrome·exec 자식을 정리한 뒤 `exited` 를 내므로, 앱 종료(메뉴·SIGTERM·SIGINT·로그아웃)와 업데이트 교체는 그것을 기다린다(상한 12초). 지원 폴더 잠금·키 넘김·업데이트 경로는 그대로다. 되돌리기는 0.5.0 코드로 더 높은 `VERSION` 을 게시한다. 링크되는 MPL-2.0 크레이트 고지는 `Contents/Resources/THIRD_PARTY_NOTICES.md`.
- **작업 창(0.7.0)**: 메뉴 "작업 보기…" 가 "작업" 창(AppKit 창 + SwiftUI 내용, Dock 아이콘 없음)을 연다 — 왼쪽은 이 계정의 최근 로컬 실행 작업(`executor=local`, 서버 순서·개수 그대로), 오른쪽은 상태·목표·폴더·격리(브랜치)·시각·오류·스텝 타임라인. 읽기 전용이고 서버 값만 그린다(상태·격리 문구는 웹과 같은 값 → 문구 대응, 모르는 값은 원문/미표시). 앱 키로 Rust `omk-ffi` 의 `TaskApi`(동기, 직렬 큐에서 호출, 20초·16 MiB 한도)가 `GET /api/agent-tasks`·`GET /api/agent-tasks/:id` 를 부른다. 창을 열 때·새로고침(⌘R)·행 선택·이 Mac 의 작업 끝·승인 대기 이벤트·키/주소 변경 때만 부르고 주기 폴링은 없다. 키가 없으면 "설정 열기…" 를 보인다. 실행·승인·재개는 웹에서 한다.
- **일괄 승인은 샌드박스가 켜져 있을 때만(0.7.1)**: 동봉 코어가 일괄 승인('이 작업 동안 모두')을 macOS 이고 exec 샌드박스가 켜져 있을 때만 기억한다(#2371) — `OMK_BRIDGE_SANDBOX=0` 으로 끄면 'all' 은 이번 명령만 허용으로 낮아진다. 확인 창도 같은 조건(작업 안의 명령 + confirm 이벤트의 `sandbox`)일 때만 "이 작업 동안 모두 실행" 단추와 안내를 보이고, 단추가 없으면 두 번째 단추(거부)를 일괄 승인으로 읽지 않는다(`HelperManager.offersBulkApproval`·`confirmChoice`).
- **질문형 승인 알림(0.7.2)**: 로컬 실행 작업이 답을 기다릴 때(역할 모델 전환 `model_switch`·에이전트 질문 `ask_human`·외부 MCP 서버의 입력 요청 `mcp_elicit`) 승인 대기 알림이 도구 이름 대신 "답 필요" 글로 뜬다 — 제목 "에이전트 작업 — 답 필요", 본문은 역할 모델 전환이면 그 뜻("배정한 모델을 지금 쓸 수 없어요"), 에이전트 질문이면 서버가 가리고 자른 질문 앞부분이다(외부 MCP 입력 요청은 앞부분 없이). 웹·iOS 푸시(#2704)와 같은 뜻이다. 서버가 `bridge_notice` `approval_pending` 에 싣는 선택 필드 `question`(`model_switch`·`ask`)·`questionExcerpt` 를 동봉 코어(`omk-ffi` `HostEvent`)가 검증해 넘기고, 글은 앱이 자기 언어(ko·en·ja·zh-Hans·de)로 만든다(`HelperManager.approvalNotice`). 질문 정보를 싣지 않는 구 서버와는 종전 규칙대로 `ask_human` 만 질문으로 보고 나머지는 도구 이름 글이다. 도구 실행 승인·exec 확인 알림 글은 그대로다(#2707).
## 빌드 / 게시

```bash
npm ci                                      # 하네스의 ws 패키지 — Rust 툴체인(판은 apps/openmake-code/rust-toolchain.toml)·Xcode(xcodebuild)도 필요
bash apps/desktop-native/lib/ffi.sh         # swift build·swift test 전에 먼저 — Generated/ 가 없으면 SwiftPM 이 "binary target 경로 없음"으로 실패
bash apps/desktop-native/build.sh           # dist/OpenMake-Code-<v>-arm64.dmg — 버전은 VERSION 파일(인자로 덮어쓸 수 있다)
bash scripts/publish-desktop.sh apps/desktop-native/dist/OpenMake-Code-<v>-arm64.dmg   # 로컬(localhost) 시험용 수동 게시
# → latest.json 의 macos 블록만 바꾼다(OpenMake-Companion-*.dmg 면 native 블록, 다른 블록은 그대로, 그 밖의 dmg 는 거부)
```

- **서버 게시는 자동이다.** PR 에서 `VERSION` 을 올리면, main 에 들어간 뒤 `desktop-native.yml` 의 `release` job 이 그 실행의 dmg 를 사전 릴리스 `desktop-native-v<버전>` 자산으로 한 번 올리고, 스테이징·운영 파이프라인(`OMK_DESKTOP_PUBLISH=1`)이 계보·sha256 확인 뒤 같은 자산을 게시한다 — 스테이징이 먼저, 사용자 verify 뒤 운영. 서버에서 `publish-desktop.sh` 를 손으로 돌리지 않는다. 자세한 흐름·종료 코드는 [`scripts/env/README.md`](../../scripts/env/README.md) "데스크톱 앱 게시".
- **다리(옛 정체성 OpenMake Companion 0.4.x)**: main 은 이제 새 앱만 빌드한다. 다리는 `release/desktop-bridge` 가지(태그 `desktop-native-v<BRIDGE_VERSION>` 에서 딴다)가 들고 있고, 서버 게시기가 `apps/desktop-native/BRIDGE_VERSION` 의 다리를 `native` 블록에 먼저 맞춘다. 결함 수정 절차는 [`scripts/env/README.md`](../../scripts/env/README.md) "데스크톱 앱 게시".
- `VERSION` 을 올리지 않은 앱 변경은 게시되지 않는다. 릴리스 자산은 덮어쓰지 않으므로 잘못 만든 버전은 버리고 `VERSION` 을 다시 올린다. 릴리스 job 이 실패하거나 main 의 다음 push 로 취소되면 그 실행을 다시 돌린다(초안 릴리스가 남아 gate 가 오류로 멈추면 그 초안을 지운 뒤).

- **버전**: `VERSION` 파일이 기준이다. 앱은 서버에 게시된 버전이 자기보다 높으면 업데이트를 권하므로, 기능을 더한 빌드는 게시본보다 높은 버전이어야 한다(낮으면 업데이트가 구버전으로 되돌린다).
- 업데이트는 앱이 놓인 폴더에 새 버전을 복사해 교체한다. 디스크 이미지(dmg)에서 바로 실행한 앱처럼 그 폴더에 쓸 수 없으면 받지 않고 "응용 프로그램 폴더로 옮긴 뒤 다시 시도"를 안내한다.

## 개발/E2E 전용 env 훅 (정식 경로는 Keychain·NSOpenPanel·다이얼로그만)

| env | 효과 |
|---|---|
| `OMK_COMPANION_API_KEY` | Keychain 대신 이 키 사용 (기동 첫 줄에서 읽고 앱 환경에서 지운다 — Chrome 이 환경을 물려받지 않게. 앱 자신의 `ps eww` 에는 남는다) |
| `OMK_COMPANION_FOLDER` | 기동 시 패널 없이 이 폴더 자동 연결 |
| `OMK_COMPANION_AUTO_UPDATE=1` | 업데이트 다이얼로그 없이 즉시 진행 (업데이터 E2E) |
| `OMK_BRIDGE_SANDBOX=0` / `OMK_BRIDGE_AUTO_APPROVE=1` | 코어 공통 훅 (CLI 와 동일) |
