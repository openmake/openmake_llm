# 설치 — 주소 하나에서 연결까지

스킬·커스텀 에이전트·MCP 서버(플러그인 = 이들의 묶음)는 전부 **같은 설치기**(`apps/api/src/install/`, Base)로 들어온다. 채팅 도구, 확장 화면, 커넥터·스킬·에이전트 화면, 갤러리, 카탈로그, MCP 카탈로그, 스킬 파일 업로드, 이름 설치, 조직 배포가 모두 같은 계획을 만든다.

```
주소 ─▶ 원본 읽기 ─▶ 설치 계획 ─▶ 사람이 보고 고름 ─▶ 적용 ─▶ 연결 확인
        (커밋·버전 고정)  (DB 행, 바뀌지 않음)              (트랜잭션 하나)
```

## 1. 지키는 것

1. **판정은 결정적이다.** LLM 을 부르지 않는다. 채팅 모델은 사용자가 준 주소를 도구에 넘길 뿐이다.
2. **본 것이 그대로 설치된다.** 계획에 커밋·버전·스킬 본문·번들 파일·실행 명령이 전부 들어 있고, 적용은 원본을 다시 읽지 않는다.
3. **누르는 것이 승인이다.** 로그인한 사람이 설치 화면에서 고르고 눌러야 적용된다. 모델은 계획까지만 만든다 — 그래서 채팅의 도구 승인은 외부 내용을 본 뒤에 새로 고른 곳을 읽을 때만 묻고, 사용자가 그 메시지에 적은 주소와 같은 답변에서 이미 읽은 저장소는 다시 묻지 않는다(`services/chat-service/external-tool-batch`). 사용자 확인이 없는 설치(조직 배포 `default_on`·`required`)만 승인 대기(draft)로 들어가 승인함에서 켠다.
4. **전부 되거나 아무것도 바뀌지 않는다.** 업데이트는 같은 행을 제자리에서 바꿔 id·배정·로그인·입력 값이 유지되고, 실패하면 옛 판이 남는다. 지우는 것은 확인 화면에 나온 것(선택을 푼 것과 계획의 `removals`)뿐이고, 새 판을 설치할 수 없는 것과 사용자가 고친 에이전트는 지금 것을 그대로 둔다(네트워크 권한이 없는 판이면 남겨 둔 원격 서버는 끈다 — `INSTALLED_SERVER_STOPPED`). 접속 값·로그인은 같은 서버(주소·실행 인자·선언된 환경변수가 같고 버전만 다른 것 — `mcp-target`)일 때만 이어 쓴다.
5. **실행은 샌드박스에서만.** 저장소의 파일을 직접 실행하거나 README 의 명령을 실행하지 않는다. npm·PyPI 에 배포된 패키지(`npx`·`uvx`)와 원격 주소만 연결한다.
6. **연결까지가 설치다.** 적용 뒤 MCP 서버를 실제로 붙여 보고 도구 수·로그인 필요·실패 사유를 같은 화면에 보인다.
7. **정책이 먼저다.** 원본 정책(`services/extensions/source-policy`)은 네트워크 요청 전에 보고 적용 직전에 같은 기준(주소·브랜치·하위 폴더)으로 다시 본다. MCP 서버 정책·권한 상태는 계획과 적용에서 본다. add-on 을 꺼도 이 검사는 Base 에 남는다.

## 2. 흐름

| 단계 | 코드 | 하는 일 |
|---|---|---|
| 주소 해석 | `address` · `pasted-config` · `launch-command` | 사용자가 넣은 한 덩어리를 정식 주소로 바꾼다(순수 함수). 알아볼 수 없으면 무엇을 넣어야 하는지 알려 준다 |
| 원본 찾기 | `resolve` · `repository` · `declared` · `serverless-source` · `template-source` · `upload-source` | 저장소·아카이브·패키지·원격 주소·레지스트리·붙여 넣은 설정·카탈로그 항목·올린 파일을 한 모양(`InstallSource`)으로 읽는다. 하나로 정해지지 않으면 고를 목록을 돌려준다 |
| 저장소 선언 | `repo-declarations` · `repo-docs` · `server-json` · `package-registry` · `mcp-registry` · `remote-probe` | README·package.json·pyproject·server.json 이 안내하는 MCP 서버. 패키지는 레지스트리에 적힌 저장소와 서로 일치할 때만 기본으로 고른다 |
| 계획 | `plan` · `plan-skills` · `plan-agents` · `plan-mcp(-launch)` · `skill-assets` · `command-rules` · `policy` | 구성요소마다 설치할 내용·막힌 이유·안내·변경 여부를 정한다. 버전이 없거나 태그만 적힌 실행 명령은 이 시점의 버전으로 고정하고, 적힌 버전은 배포됐는지 확인한다(범위는 고정할 수 없어 막는다) |
| 저장 | `plan-repository` (`extension_install_plans`, 217) | 24시간 뒤 만료. 적용하면 본문을 비우고 결과만 7일 둔다. 접근 토큰과 입력 값은 담지 않는다 |
| 적용 | `apply` · `install-record` · `agent-store` · `runtime-ports/component-stores` | 트랜잭션 하나. 스킬·MCP 표는 각 add-on 의 데이터 모듈이 쓴다(Base 에 그 표의 SQL 없음) |
| 연결 | `connect` · `runtime-ports/tool-runtime` | 실행 설정이 바뀐 서버만 다시 띄우고(그대로인 서버는 끊지 않는다) 회수한 서버는 시작하는 중이어도 닫고 치운다. 꺼 둔 서버는 띄우지 않는다(커넥터의 연결·시작도 409 `MCP_SERVER_DISABLED`). 연결 실패는 설치를 되돌리지 않는다 |
| 제거 | `remove` | 스킬은 보관하고 MCP 서버는 접속 값·로그인 토큰까지 지운다. 설치 기록의 내용을 비우고 연결과 캐시를 치운다 |

진입점은 `service`(`InstallService`)다. API 는 `routes/install.routes.ts`(`/api/install/plans*`), 채팅 도구는 `tools/install-tool.ts`(`install_extension`), 화면 응답 모양은 `view`, 채팅 답변은 `answer`.

확인 링크는 모델이 옮겨 적지 않는다. 도구가 `MCPToolResult.answer` 로 낸 조각을 채팅은 답변 끝에, 에이전트 작업은 결과 끝에 붙인다(`services/agent-task/tool-answers` — 재개·압축·이어가기를 지나도 남는다). 다음 턴의 모델에게는 그 답변을 글이 아니라 도구를 부른 턴으로 되살려 보낸다(`services/chat-service/external-messages`, `answer` `splitInstallAnswer`). 글로만 남기면 모델이 도구를 부르지 않고 그 글을 흉내 내 없는 계획의 링크를 지어낸다 — 확인 링크의 `?address=…&choice=…` 는 그 호출을 되살리는 데 쓴다. 비공개 원본의 접근 토큰은 설치 화면에서만 받는다 — 토큰이 필요할 수 있는 거절(`config/install.ts` `INSTALL_ACCESS_CODES`)은 채팅에 설치 화면 링크를 낸다.

## 3. 받는 주소

GitHub 저장소·`/tree/…`·`/blob/…/SKILL.md`·`owner/repo`·`git+https`·`github:` · `.zip` · npm·PyPI 패키지 · 실행 명령(`npx …`·`uvx …`·`claude mcp add …`) · MCP 설정 JSON · 원격 MCP 주소 · MCP 레지스트리 이름(`io.github.x/y`) · `플러그인@마켓플레이스` · `oci://`(꺼 두면 거절) · `internal://` · `local://`(관리자).

원본을 받는 요청은 시간과 본문 크기를 끝까지 제한하고(`agents/git-ingest/capped-body`), 압축은 적힌 크기로 먼저 거른 뒤 푼다.

GitHub 저장소는 사용자가 접근 토큰을 주지 않으면 API 없이 읽는다(`agents/git-ingest/github-fetcher`): 브랜치·태그는 git 프로토콜로 커밋을 정하고, 파일은 그 커밋의 압축본 하나에서 꺼낸다. 토큰 없는 API 는 서버 전체가 시간당 60회라 설치 몇십 번이면 막히고, 공개 읽기에는 토큰이 실리지 않아 서버 공용 토큰이 볼 수 있는 비공개 저장소도 열리지 않는다. 압축본이 상한(32MB)보다 크거나, 다른 커밋이거나, `export-ignore` 로 빠진 파일이 있으면 같은 커밋을 API 로 읽는다. 접근 토큰을 준 요청은 API 로만 읽는다.

화면에서 고르는 원본은 주소가 아니라 요청 본문으로 온다(`POST /api/install/plans` 의 `template`·`file`). 둘 다 밖에서 받아 오지 않으므로 원본 정책과 `EXTENSION_INGEST_ENABLED` 를 보지 않는다.

- **MCP 카탈로그 항목**(`template:<id>`, 이름·실행 인자): 관리자가 등록한 명령 그대로다 — 버전 고정과 실행기 검사는 하지 않고, 위험한 실행 명령·MCP 서버 정책·원격 주소 검사는 그대로 한다. 조직의 카탈로그 허용 목록(`MCP_ALLOWED_SERVERS`)은 계획과 적용에서 본다. 접속 값은 확인 화면이 묻고, 템플릿의 기본값은 비워 두면 쓰인다. 이름이 다르면 다른 설치, 같으면 업데이트다. 저장한 서버는 템플릿과 이어져 있어(`catalog_template_id`) 도구 노출 범위가 따라온다. SSE 항목은 설치할 수 없다.
- **올린 스킬 파일**(`upload:<이름>`): 파일을 저장하지 않아 업데이트 확인과 공유를 할 수 없다. 같은 이름을 새 버전으로 다시 올리면 그 스킬이 제자리에서 바뀐다. 한 버전의 내용은 하나라, 올린 적 있는 버전(적지 않으면 `1.0.0`)을 다른 내용으로 올리면 거절한다(`SKILL_VERSION_EXISTS`). 파일에 적힌 `tool_bindings` 는 저장돼 집행되고(없는 도구면 막힘), `mcp_bundles` 는 연결하지 않고 알린다(`SKILL_MCP_BUNDLES_IGNORED`). 설치한 사람에게만 보이고 자동으로 배정하지 않는다.

저장되는 주소는 정식 표기다. 붙여 넣은 설정의 값은 암호화하고, 주소에 든 계정·비밀번호는 남기지 않는다. 붙여 넣은 설정·올린 파일·`?…` 가 붙은 주소(실행 인자를 넣은 카탈로그 항목도)로 설치한 확장은 공유·조직 공개할 수 없고, 남에게 보이는 자리(관리자 현황·거절 문구·감사 기록·로그)에는 주소의 `?…` 를 싣지 않는다. 조직 범위를 선언한 확장(`openmake-addon.json` `scope: organization`)의 새 설치는 활성 조직의 갤러리에 공개되며, 계획이 그 사실을 먼저 알린다.

원격 MCP 주소는 원본에 이름이 없다. 계획 때 MCP 서버인지 확인하는 initialize 요청(`remote-probe`)의 응답에서 서버가 밝힌 이름(`serverInfo.name`)을 먼저 쓴다 — 믿을 수 없는 입력이라 허용 글자로 바꾸고, 비었거나 일반 낱말뿐이면(`mcp-server`·`fastmcp`) 버린다. 그다음은 호스트의 등록 도메인 이름 조각(`www.example.go.kr` → `example` — 종전엔 `go`, 국가 도메인 2단계 접미사와 건너뛸 조각은 `config/install-server-name.ts`), 호스트가 이름을 주지 않으면(IP 주소) 경로다(`install/launch-command` `serverKeyOfServerInfo`·`serverKeyOfUrl` — 붙여 넣은 설정의 주소 서버·`mcp-remote` 중계 명령도 같은 함수). 서버가 밝힌 판은 확장 버전으로 보이기만 하고, 고정 커밋은 주소의 해시라 서버의 이름·판이 바뀌어도 업데이트로 보지 않는다. 이렇게 이 앱이 이름을 짓는 원본(원격 주소·패키지·레지스트리 — `source` `hasDerivedName`)은 이름 짓는 규칙이나 서버가 밝히는 이름이 바뀌면 이름이 달라지므로, 다시 설치할 때 같은 이름의 설치가 없으면 같은 원본(고른 항목까지 같은)의 설치가 하나뿐일 때 그것을 쓴다(`plan` `findExisting`). 서버 행도 서버 키로 찾고, 없으면 같은 곳을 띄우는(원격은 같은 주소 — `mcp-target` `isSameLaunch`) 행이 하나뿐일 때 그것을 쓴다(`plan-mcp`) — 새 행을 만들거나 옛 행을 지우지 않고, 사람이 바꾼 서버 이름도 업데이트가 되돌리지 않는다.

적어 둔 환경변수 값 중 예시(`<token>`·`YOUR_API_KEY`·`${…}`·빈 값)는 실제 값으로 쓰지 않고 입력 칸으로 바꾼다(`env-inputs`, 규칙 `config/install-source.ts` `EXAMPLE_ENV_VALUE_RE`). 저장소·패키지 설명에서 읽은 것은 비밀 값 자리도 모두 입력 칸이고, 붙여 넣은 설정은 예시가 아니면 사용자의 실제 값이다. 꼭 채워야 하는지는 하나로 정해질 때만 정한다(접속 키가 하나면 그것, 키가 없으면 하나뿐인 빈 자리).

## 4. 저장소에서 무엇을 설치하는지 정하는 순서

마켓플레이스 → 매니페스트(`plugin.json`·`gemini-extension.json`) → 선언(`server.json`·표준 자리 스킬) → 하위 매니페스트 → 하위 `server.json` → 나머지(저장소가 적어 둔 실행 방법, 다른 자리의 스킬, 선언되지 않은 `.mcp.json`·agents·commands). 선언되지 않은 것은 개발용일 수 있어 보여 주되 기본으로 고르지 않는다.

## 5. 고를 수 없는 이유와 안내

막힌 구성요소에는 `blocked` `{code, message}` 가 있다: 위험한 실행 명령(`CONVENTION_BLOCKED`, 규칙 `config/install.ts` `RISKY_COMMAND_RULES`) · MCP 서버 정책 · 권한(`PERMISSION_DENIED`·`PERMISSION_REVIEW_REQUIRED`) · 원격 주소(`MCP_REMOTE_URL_BLOCKED` 등) · 샌드박스에 없는 실행기(`MCP_RUNNER_UNSUPPORTED`) · 플러그인 경로 변수를 지원하지 않는 자리에 쓰는 서버(`MCP_PLUGIN_VAR_UNSUPPORTED` — 아래 "동봉 파일로 실행하는 MCP 서버" 만 받는다) · 동봉 파일을 담을 수 없는 서버(`MCP_BUNDLE_*`) · 인자·주소에 값을 채워야 하는 서버(`MCP_ARG_INPUT_UNSUPPORTED`·`MCP_URL_INPUT_UNSUPPORTED`, 예시 값 포함) · 배포되지 않은 패키지나 버전(`MCP_PACKAGE_NOT_FOUND`) · 읽을 수 없는 본문(`COMPONENT_INVALID`). `cmd /c`·`env A=B`·`sh -c "…"` 로 감싼 실행 명령은 안쪽이 명령 하나일 때만 벗겨서 본다. 실행 환경을 바꾸는 환경변수(`NODE_OPTIONS` 등)는 옮기지 않고 안내한다.

설치는 되지만 알아야 할 것은 구성요소의 `notes`, 원본 전체의 것은 계획의 `notices` 에 있다. 모양은 `{code, message, detail?}` 이고, 화면은 `code` 로 번역 문구를 고르며 모르는 코드는 `message` 를 그대로 보인다. `detail` 은 언어와 상관없는 값(서버·도구 이름·날짜·주소)이다. 사용자가 할 일이 없는 것(도구 이름 대응·원문 보존)은 화면에 내지 않고 설치 메타(`manifestMeta.compat`)에만 남긴다.

### 스킬에 딸린 파일

담을 수 없는 것을 먼저 거르고 상한(스킬당 100개·파일 256KB·합계 2MB, 한 계획의 본문과 파일을 더해 4MB)까지 담는다. 순서는 본문이 가리키는 파일 → 그중 스크립트와 같은 폴더의 파일 → 스킬 폴더의 `scripts` → `references` → `assets` → 나머지. 스킬 폴더 안의 다른 스킬은 따로 설치되므로 빼고, 저장소 루트의 스킬은 본문이 말한 파일과 표준 폴더만, `commands/` 변환분은 본문이 가리키는 파일과 그 스크립트 옆의 파일만 본다. 아는 바이너리 확장자와 받은 내용에 NUL·깨진 글자가 있는 것은 뺀다(확장자 없는 스크립트는 담는다). 심링크와 번들 밖 경로는 읽지 않는다. 담지 않은 파일은 스킬마다 이유별 한 줄로 알린다(`install/skill-assets.ts`, 규칙 `config/skill-compat.ts` `SKILL_ASSET_RULES`).

목록과 여는 방법은 본문 **앞**에 붙는다. 모델은 `load_skill` 로 본문을 받고, 파일이 필요하면 `asset_paths` 를 넣어 다시 불러 파일만 받는다(`addons/skill-runtime/load-skill-tool`·`skill-load-text`). 둘 다 `INSTRUCTION_MAX_CHARS` 까지 통째로 싣고, 들어가지 않는 것은 이름을 알려 따로 부르게 한다. 하나가 혼자서도 넘치면 줄 끝에서 끊고 이어 볼 자리를 알려 주며, 모델은 그 숫자를 `offset` 으로 넣어 끝까지 본다. `load_skill` 처럼 결과가 따를 지침인 내장 도구는 `MCPToolDefinition.returnsInstructions` 를 선언한다 — 채팅·에이전트 작업이 공통 결과 상한을 쓰지 않고, 작업에서는 데이터로 감싸거나 오래됐다고 접지 않는다(`tools/tool-results`). 다른 사용자가 공개한 스킬에는 시키지 않은 일을 하지 말라는 안내가 붙는다.

서버 샌드박스에서 도는 에이전트 작업에서는 본문을 부를 때 파일을 작업 공간 `.skills/<이름>-<id 끝>/` 에 번들 폴더(플러그인이 저장소 하위 폴더에 있으면 그 폴더) 안의 자리 그대로 놓고 그 자리를 알려 준다 — 본문이 시키는 스크립트를 샌드박스에서 바로 실행한다(`addons/skill-runtime/skill-workspace`, 포트 `runtime-ports/tool-workspace`). 같은 판을 이미 놓았으면 다시 쓰지 않는다(작업이 고친 파일을 덮지 않는다). 사용자 컴퓨터에서 도는 작업과 다른 사용자가 공개한 스킬은 놓지 않는다.

### 동봉 파일로 실행하는 MCP 서버

플러그인 폴더의 스크립트를 이미지에 있는 인터프리터(`config/install.ts` `INSTALL_BUNDLED_INTERPRETERS` — node·python3)로 바로 실행하는 stdio 서버(`node ${CLAUDE_PLUGIN_ROOT}/server.mjs`)만 받는다. 첫 인자가 `${CLAUDE_PLUGIN_ROOT}/<상대 경로>` 이고 그 파일이 플러그인 폴더 안에 실제로 있어야 한다(`..`·심볼릭 링크는 거절). 다른 인자·env 값의 `${CLAUDE_PLUGIN_ROOT}` 도 같은 자리로 바꾸고, `${CLAUDE_PROJECT_DIR}` 는 거절한다. 샌드박스(Docker)를 쓸 수 없는 설치에서는 막는다(`MCP_BUNDLE_SANDBOX_REQUIRED`, 포트 `ToolRuntime.bundledServerSupport`).

- 계획: 고정 커밋에서 플러그인 폴더를 통째로 받는다(`install/plan-bundle`). 상한 `INSTALL_MCP_BUNDLE_MAX_FILES`·`INSTALL_MCP_BUNDLE_MAX_BYTES` 를 넘으면 크기와 상한을 밝혀 막고(`MCP_BUNDLE_TOO_LARGE`) 일부만 담지 않는다. 폴더 안 다른 심볼릭 링크는 담지 않고 알린다. 계획 본문에는 경로·sha256·크기 목록만 싣고 내용은 `extension_install_blobs`(내용 해시 키, 마이그레이션 230)에 둔다 — 계획 수명이 지나면 db-retention 이 지운다. 설치 화면에 프로그램과 커밋을 보인다(`MCP_BUNDLED_PROGRAM`).
- 적용: 원본을 다시 읽지 않고 내용 해시 표에서 꺼내 해시·지문을 다시 확인한 뒤 서버 쪽 `mcp_server_files`(add-on mcp-runtime 소유, 서버 행과 함께 지워진다)에 쓴다. 그 사이 정리됐으면 `INSTALL_PLAN_STALE`. 지문은 `manifest_meta.bundle.digest` — 파일만 바뀌어도 업데이트로 보고 다시 띄운다.
- 실행: 연결 직전 DB 의 파일을 `MCP_SANDBOX_BUNDLE_ROOT`(없으면 `TASK_SANDBOX_ROOT` 옆 `mcp-bundles`)의 `<서버>/<지문>/` 에 해시를 확인하며 펼쳐 컨테이너 `/plugin` 에 읽기 전용으로 마운트한다(`addons/mcp-runtime/bundle-files`·`sandbox-docker`). 기존 격리 옵션은 그대로다. 서버를 지우면 폴더도 지우고, 부팅 때 주인 없는 폴더를 치운다.
- 같은 커밋을 다시 설치해도 전에 들일 수 없던 구성요소가 새로 골라져 있으면 `mode=update` 다(스킬만 들어가 있던 확장에 서버가 추가된다). 업데이트 확인(`update-check`)도 같은 커밋이면 그 판으로 계획을 만들어 보고(`plan.countAddedComponents` — 동봉 파일은 목록으로만 판정하고 계획·내용·감사를 남기지 않는다) 새로 들어올 구성요소 수를 `addedComponents` 로 알린다. 그래서 같은 커밋 확인도 원본을 읽는다.

## 6. 거절과 상태 코드

도메인 오류 `errors/install.error.ts` 를 던지고 공통 오류 처리기가 상태 코드를 붙인다. 원본 조회 계층의 `CODE: 문구` 오류는 `toInstallError`, 코드가 없는 연결 실패·시간 초과·내부 주소 차단은 `sourceReadError` 가 코드로 바꾼다. 상대(저장소·레지스트리·MCP 서버)가 답하지 않았거나 거절한 것은 424(`UPSTREAM_FAILED_STATUS`)다 — 502·504 는 앞단(Cloudflare)이 본문을 자기 오류 화면으로 바꿔 사유가 사라진다. MCP 서버에 연결하지 못한 것은 `McpConnectError`, 로그인을 시작하지 못한 것은 `McpSignInError` 로 싸서 상대가 준 상태 코드(401 등)와 HTML 을 우리 응답으로 내보내지 않는다. 계획을 만든 뒤 설치 상태·권한이 바뀌었으면 적용은 409 `INSTALL_PLAN_STALE` 이고, 계획을 다시 만들면 된다.

## 7. 새 설치 원본·구성요소를 더할 때

- 새 주소 종류: `address.ts` 에서 정식 주소로 바꾸고 `resolve.ts` 표에 읽는 함수를 더한다. 원본 정책 검사는 읽기 전에 부른다.
- 새 실행기: 샌드박스 이미지(`infra/mcp-runtime/Dockerfile`)와 `config/install.ts` `INSTALL_MCP_RUNNERS` 를 함께.
- 새 구성요소 종류: 계획 함수 + 적용의 저장 + `view` 응답. 저장이 add-on 표라면 데이터 모듈의 연산으로.
- 채팅에서 설치 요청을 알아보는 규칙은 `services/chat-service/install-intent.ts` 한 곳이다. 사용자가 적은 주소로 도구를 먼저 실행한다 — 모델에게 맡기면 페이지에서 본 다른 주소를 부른다. 요청이 설치뿐이거나 나머지가 방금 나온 목록에서 고르는 말뿐이면 모델을 부르지 않고 끝나고, 다른 말이 섞였으면 모델이 결과를 받아 이어 간다. 고르라는 목록은 사용자가 고른 것만 이어 나왔을 때 답에서 빠지고, 모델이 스스로 고른 것이 있으면 남는다.
