# OpenMake Companion (Windows, Electron)

트레이에 상주하는 로컬 에이전트 컴패니언 — 폴더 연결·연결 상태·명령 실행 확인 창·승인 대기 알림·브라우저 넘겨받기/중지·설정만 담당한다.
채팅 등 깊은 화면은 웹이 맡는다(macOS 앱 `apps/desktop-native` 와 같은 역할 분담).

- 브리지 보안 로직은 `packages/local-bridge-core` 를 그대로 쓴다(메인 프로세스에 번들). 여기서 다시 구현하지 않는다.
- 인증은 bridge 스코프 API key 뿐. key 는 OS 자격증명 보호(`safeStorage`, Windows DPAPI)로 암호화해 저장하고, 암호화를 쓸 수 없으면 저장하지 않는다.
- 폴더마다 연결을 따로 만들고 같은 PC 식별자(`hostId`)를 보낸다 — 서버가 PC 1대로 센다.
- Windows 에서는 명령을 OS 샌드박스로 가두지 못하므로 "이 작업 동안 모두 허용"을 내놓지 않고 명령마다 확인한다.
- 루트 npm workspace 가 아니다(CI 가 Electron 을 내려받지 않게). 이 폴더에서 따로 `npm install` 한다.

```bash
npm run build:packages            # 저장소 루트 — 코어 dist
cd apps/desktop-windows && npm install
npm test                          # 저장·문구 단위 테스트
npm run smoke                     # 실제 Electron 을 띄워 가짜 서버에 붙는지 확인
npm start                         # 개발 실행
```

## 설치 파일과 게시

```bash
npm run dist:win                                  # release/OpenMake-Companion-Setup-<버전>.exe (NSIS)
bash ../../scripts/publish-desktop-windows.sh     # 서버 배포 폴더에 복사 + latest.json 의 windows 블록 갱신
```

- 서버 주소는 설정에 하나만 넣는다. 앱이 그 주소의 `GET /api/desktop/config` 로 서버의 API·웹 포트를 물어 연결 주소와 웹 주소를 정한다(macOS 앱과 같은 규칙 — `packages/local-bridge-core` 의 `endpoints`).
- 브라우저 넘겨받기·돌려주기를 서버에 알린다(0.1.3, `bridge_event` 의 `browser_control`). 서버가 `LOCAL_BRIDGE_TAKEOVER_PARK` 를 켰으면 넘겨받은 동안 작업을 주차해 실행 자리를 비운다(macOS 앱과 같은 동작).
- 로컬 브라우저 파일 업로드(0.1.5, 허용 폴더 안의 파일만·매번 승인)와 정책 차단 표식(`policyBlock`)을 지원한다 — macOS 앱과 같은 코어(#1177 · #1178).
- 코어 동봉 갱신(0.1.9 — 앱 코드 변경 없음, macOS 앱과 같은 코어): worktree 경로 realpath 스코프 검사, 코어가 자식에게 넘기는 PATH 는 절대경로 항목만, 브라우저 다운로드를 대기 폴더로 받아 시작한 작업에만 옮기기, 헬퍼 종료 때 띄우는 중인 로컬 브라우저 Chrome 정리, code_nav 깊은 정규식이 스택을 넘기면 "정규식 판정이 너무 깊어 중단했습니다 (역추적 한도 초과) — 패턴을 단순하게 바꾸세요" 로 답하기(#1791). sandbox-exec·도구 프로파일 관련 변경은 macOS 전용이라 Windows 동작에는 영향이 없다.
- 코어 동봉 갱신(0.1.10 — 앱 코드 변경 없음, macOS 앱과 같은 코어): 명령이 시간 제한(120초)이나 출력 상한(1MB)으로 끊기면 결과 stderr 끝에 중단 사유 한 줄과 표식(`timedOut`·`truncated`)을 싣는다. Windows 는 직접 자식만 끝내 손자 프로세스가 남을 수 있다(문구는 "중단됐습니다").
- 질문형 승인 알림(0.1.11, macOS 앱과 같은 코어): 로컬 실행 작업이 답을 기다릴 때(역할 모델 전환·에이전트 질문·외부 MCP 서버의 입력 요청) 승인 대기 알림이 도구 이름 대신 "답 대기 — 작업이 답을 기다립니다" 글로 뜬다. 역할 모델 전환은 그 뜻("배정한 모델을 지금 쓸 수 없어요")을, 에이전트 질문은 서버가 가리고 자른 앞부분을 싣고, 글은 앱이 5개 언어로 만든다(`approvalNoticeText`). 질문 정보를 싣지 않는 구 서버라도 `ask_human` 은 질문 글로 보이고, 나머지는 종전처럼 도구 이름 글이다(#2707). 0.1.10 뒤의 코어 변경도 함께 실린다 — 같은 기기 id 로 살아 있는 연결이 있으면 새 연결이 거절되고 트레이 상태에 "같은 기기 id 로 다른 앱이 이미 연결돼 있습니다" 를 보인다, 동기 경로 검사가 심링크 사슬로 폴더 밖 경로를 통과시키지 않는다, 무시(.gitignore) 파일만 만든 격리 작업 폴더를 종료 정리 때 지우지 않는다, Chrome 기동을 기다리는 중에 끝나도 띄운 Chrome 을 끈다. 일괄 승인은 종전처럼 받지 않는다(#2371 은 Windows 동작을 바꾸지 않는다).
- 재연결할 때 hello 를 한 번만 보낸다(0.1.8 — 끊긴 소켓의 대기 hello 를 취소, macOS 앱과 같은 코어). 셸 경로 탐색에 mise 위치 변수를 넘기는 코어 변경도 함께 들어 있다.
- 끊긴 연결을 스스로 감지해 다시 연결한다(0.1.7 — 30초마다 ping, 75초 무응답이면 끊고 재연결, 접속 시도 30초 제한. macOS 앱과 같은 코어).
- 에이전트가 실행하는 명령은 허용 목록의 환경변수만 물려받는다(0.1.6 — 셸 명령과 git 같은 고정 명령·worktree 탐지 모두, 코어 #1200). 앱을 띄운 환경의 다른 변수는 자식 프로세스에 넘어가지 않는다.
- 서버가 인증 문제(키 폐기·만료·비활성, 계정 비활성·삭제, bridge 스코프 없음)로 연결을 닫으면 그 사유를 상태에 보여 주고 10분 간격으로만 다시 시도한다(0.1.4, macOS 앱과 같은 동작). 설정에서 API key 를 새로 넣으면 바로 다시 연결한다.
- 앱은 `GET /api/desktop/latest` 의 `windows` 블록으로 새 버전을 확인하고, 받은 설치 파일의 sha256 을 대조한 뒤에만 실행한다(`src/update.mjs`).
- CI(`.github/workflows/desktop-windows.yml`)가 Windows 실행기에서 테스트·기동 검증을 돌리고 설치 파일을 만들어 실행 결과에 `OpenMake-Companion-Setup` 으로 남긴다(30일 보관). 서버 게시는 그 파일을 받아 위 스크립트로 한다.
- **설치 파일(NSIS)은 Windows 나 x64 장비에서 만든다.** Apple Silicon Mac 에서는 앱 폴더(`release/win-unpacked`)까지만 만들어지고, 번들된 `makensis` 가 x64 실행 파일이라 마지막 단계가 실패한다(Rosetta 없음, 2026-10-04 확인).
- 사용자용 설치 안내는 `INSTALL.md`.

## 아직 하지 않은 것

- **실제 Windows 에서 실행해 보지 않았다.** 기동 검증(`npm run smoke`)은 macOS 의 Electron 으로 돌렸다.
- 설치 파일을 실제로 만들어 설치·업데이트해 보지 않았다. 정식 아이콘도 없다(트레이는 임시 점 아이콘).
