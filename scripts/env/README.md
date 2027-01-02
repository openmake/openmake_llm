# 개발·검증·배포 — 8단계 운영 흐름

`omk`의 명령 원본은 [`omk.sh`](omk.sh), Windows/WSL 진입점은 [`omk.ps1`](omk.ps1)입니다. 개발·검증·배포는 아래 8단계를 따릅니다. 문서나 소스 변경만으로 원격 자동화가 활성화되지는 않습니다.

## 개발에서 운영까지

| 단계 | 담당 | 실행과 다음 조건 |
|---|---|---|
| 1 | local / 사람+에이전트 | `origin/dev`에서 작업 브랜치 → 구현 → 로컬 관련 테스트·lint·필요 빌드 → dev 대상 PR. 테스트 근거를 함께 남깁니다. |
| 2 | GitHub | PR 최신 변경의 CI·자동 구조 검사를 충족하면 dev로 일반 병합. 사람 PR 승인 단계는 없습니다. |
| 3 | GitHub runner | `Dev checks`: **실제로 병합된 dev SHA**를 커밋마다 임시 DB·임시 앱으로 띄워 **기본 스모크+변경 기능/관련 소스 테스트**. 소스·DB·빌드·lint는 최신 기준 PR CI가 이미 본 내용이라 되풀이하지 않습니다. 전체 브라우저 테스트를 무조건 실행하지 않습니다. |
| 4 | GitHub | dev 커밋 하나를 `promote/<SHA>`에 고정해 main PR 생성. 그 커밋의 `Dev checks`와 승격 PR의 CI가 모두 통과하면 자동 병합합니다. 그 사이 dev에 병합된 변경은 다음 승격에 실립니다. |
| 5 | staging | main 설치 → 스모크 → 구성된 필수 고강도 검증 → 정확한 SHA의 결과 저장 → 사람 실사용을 위해 설치본 고정. |
| 6 | 사람 + staging 명령 | 사람이 staging을 직접 사용해 OK하면 `omk env approve staging --sha FULL_SHA --yes`. 고정 SHA·실행 빌드·통과 근거를 다시 확인하고 verify ref를 기록합니다. |
| 7 | GitHub | verify한 코드에 연결된 release-please PR만 자동 병합 → 버전 태그·릴리스·공급망 증명 발행. verify 이후 기능 변경은 허용하지 않습니다. |
| 8 | online | 한 번 선택한 릴리스 태그의 SHA 고정 → verify 계보 검사 → 백업 → 관리형 갱신 → 설치 SHA 일치·운영 스모크 확인. |

```text
local: 개발·관련 테스트·PR
    → GitHub: PR CI/구조 검사 → dev 병합
    → GitHub: 병합 dev 기본·변경 기능 검사 (Dev checks)
    → GitHub: 고정한 dev 커밋의 승격 PR CI → main 병합
    → staging: 설치·스모크·필수 검증 → SHA 고정
    → 사람: 실사용 OK → approve(동일 SHA의 verify)
    → GitHub: 검증 계보 확인 → release-please 자동 병합·태그
    → online: 고정 태그 검증·백업·설치·스모크
```

별도 **배포 dev 서버는 필수 흐름에서 폐지**됐습니다. Git 브랜치 `dev`와 로컬 `omk dev`는 유지합니다. 레거시 `omk env install dev`는 호환 명령이며 main 승격 게이트로 사용하지 않습니다. `omk/env-dev`를 필수 체크에 추가하지 마세요.

## 로컬 및 GitHub 검사

로컬에서는 변경 범위의 회귀 테스트를 먼저 작성하고 실행합니다. PR에서는 기존 전체 소스/DB CI를 실행합니다. 작업 PR이 dev에 들어갈 때와 승격 PR이 main에 들어갈 때 각각 돌고, dev push에서는 되풀이하지 않습니다. 병합된 dev의 기능 검사(`Dev checks`)는 시작·DB 연결·로그인·기본 채팅·웹 응답과 변경된 기능/소스의 선택 검사로 한정합니다.

CI 모델 fixture는 네트워크·인증·채팅 연결 검증용입니다. 실제 모델 품질이나 실서비스 MCP 동작을 검증했다고 기록하지 않습니다. 실제 서비스 검증은 staging 단계에서 수행합니다. 새 E2E spec은 `scripts/ci/feature-checks.manifest.json`에 `api` 또는 `web` 대상을 선언하고, 필요하면 source-prefix → spec 매핑을 추가합니다. 선택된 정확한 파일만 임시 앱/DB에서 실행하며 전부 skip이면 실패합니다. 웹 대상이 있을 때만 Chromium을 준비합니다. 변경 기능의 관련 테스트를 선택할 수 없으면 통과로 간주하지 않고 테스트/매핑 보완을 요청합니다.

자동 리뷰는 현재 **결정적 구조 검사와 기존 CI 품질 게이트**입니다. 의미적 AI 코드 리뷰를 수행했다고 표현하지 않습니다. 코드 리뷰가 필요한 복잡한 변경은 개발 과정에서 별도로 수행합니다.

## GitHub 자동화 활성화

1. 자동화 소스가 **기본 브랜치 main에 먼저 존재**해야 `workflow_run`·스케줄 이벤트가 동작합니다. 초기 도입 PR은 기존 관리 절차로 검증·병합합니다.
2. dev/main 모두 `CI Gate (Test → Build → Size → Lint)`를 필수·최신 기준(strict)으로 설정합니다. 컨트롤러가 준비 상태를 매번 확인해 즉시 일반 병합하며, 변경 후에도 남는 GitHub `--auto` 예약은 만들지 않습니다. 이전 `omk/env-dev`는 제거합니다. 사람의 PR 리뷰 승인 수는 0입니다. 설정 변경 전 기존 다른 보호 규칙을 보존합니다.
3. Actions secret `OMK_AUTOMATION_TOKEN`을 등록합니다. 호환용 `OMK_PROMOTE_TOKEN`도 지원합니다. 저장소 contents·pull requests 쓰기, actions/checks 읽기 및 보호 규칙 읽기 권한이 필요합니다. GitHub App 토큰은 유효기간과 발급/갱신 방식을 별도로 마련해야 합니다. 개발자의 로컬 인증을 자동 복사하지 않습니다.
4. 기본 `GITHUB_TOKEN`으로 PR을 생성·병합하면 다음 CI가 트리거되지 않을 수 있어 자동화 자격증명을 분리합니다. 미설정은 정상 완료로 숨기지 않고 오류로 알립니다.
5. 권한 있는 오케스트레이터는 신뢰된 기본 브랜치 코드만 실행합니다. PR 소스·PR artifact를 내려받아 권한 토큰으로 실행하지 않습니다.

`auto-merge`는 작업 PR의 최신 CI 뒤에(RSI Ring 0 파일이나 그것을 지키는 코드를 바꾼 PR은 검토하고 `ring0-reviewed` 라벨을 붙인 뒤에만 병합), `promote`는 `Dev checks`가 시작하거나 끝날 때와 승격 PR의 검사가 끝날 때(실패 포함) 실행하고, main의 검사가 시작하거나 끝날 때도 다시 판단합니다. 이벤트를 놓쳤을 때를 위한 예약 실행도 있지만 GitHub 사정으로 몇 시간씩 늦을 수 있으니, 급하면 `gh workflow run promote.yml`로 직접 실행합니다. `release-verified`는 유효한 verify와 릴리스 PR CI를 주기적으로, 그리고 릴리스 PR CI가 성공으로 끝날 때 확인합니다. staging `.env`에 `OMK_DISPATCH_TOKEN`이 있으면 `omk env approve`가 기록 직후 바로 깨우고, 주기 실행은 그 대비책입니다. 실패/대기는 해당 SHA와 이유를 남깁니다.

### 승격 PR (`promote/<SHA>`)

`promote`는 깨어날 때마다 지금 상태를 보고 다음 한 걸음을 정합니다. 진행 중인 승격은 한 번에 하나입니다.

| 상황 | 하는 일 |
|---|---|
| 검사 진행 중 | 기다립니다. dev에 새 병합이 있어도 고정한 커밋은 바뀌지 않습니다. |
| 검사 실패, dev에 더 새 커밋이 없음 | 그대로 둡니다. 실패한 실행을 다시 돌려 통과하면 이어집니다. |
| 검사 실패, dev에 더 새 커밋이 있음 | 이유를 댓글로 남기고 닫은 뒤 최신 dev 커밋으로 새로 만듭니다. |
| 승격 브랜치에 누가 커밋을 올림 | dev를 거치지 않은 코드라 병합하지 않고 닫습니다. 그 커밋의 SHA를 댓글에 남기니 dev PR로 올립니다. |
| main에만 있는 코드가 있거나 main과 충돌 | `chore/sync-main-…` PR로 dev에 먼저 가져옵니다. 충돌이면 사람이 그 브랜치에서 풉니다. |

승격을 멈추려면 승격 PR을 draft로 바꿉니다. 다시 시작하려면 준비 상태로 바꾸고 `gh workflow run promote.yml`을 한 번 실행합니다. 릴리스가 바꾼 버전·변경 로그는 dev로 되돌려 넣지 않으므로 dev의 버전 표시는 main보다 뒤처질 수 있습니다.

`rerun-starved-ios`는 GitHub이 macOS 러너를 구하지 못해 포기한 iOS 검사만 다시 돌립니다(한 실행에 최대 8번). 시험이 실패한 것은 다시 돌리지 않습니다. 저장소 기본 토큰을 쓰므로 비밀값이 필요 없습니다.

릴리스 PR은 매니페스트 버전의 `v<버전>` 태그부터 현재 `main`까지 Git 조상 범위에 새로 들어온 커밋으로 만듭니다. 커밋 시각이 태그보다 이른 기능 커밋도 이 범위에 들면 릴리스에 반영합니다.
작업 중 `main`이 앞서면 해당 스냅샷의 PR 생성은 건너뛰고 다음 push 실행이 최신 이력을 처리합니다. CI의 의존성 감사는 릴리스 도구의 별도 잠금 파일에도 루트와 같은 허용 목록을 적용합니다.

활성화 상태는 `node scripts/pipeline/configuration.mjs OWNER/REPO`로 읽기 전용 확인할 수 있습니다. 자격증명 값은 요청하지 않으며, 미설정 항목이 있으면 종료 코드 1과 `blocked`를 반환합니다. `configured`도 실제 배포 완료를 뜻하지 않습니다.

## 환경 규칙

| 항목 | local | staging | online |
|---|---|---|---|
| 소스 | 개발 작업 클론 | `~/.openmake/staging/llm` 또는 관리형 기존 경로 | `~/.openmake/online/llm` 또는 관리형 기존 경로 |
| 추적 | 작업 브랜치 | main | release |
| 앱 | 로컬 개발 프로세스 | PM2 | PM2 |
| 인프라 | macOS Colima / Linux Docker | 같은 플랫폼 규칙 | 같은 플랫폼 규칙 |
| 갱신 | 에이전트의 개발 작업 | pipeline 스케줄, 검증 중 hold | 검증 릴리스 pipeline 스케줄 |

포트·사용자·도메인·실제 경로는 해당 `.env`와 `omk env status`를 읽습니다. 호스트 이름이 환경 이름을 대신하지 않습니다. staging은 Tailscale 호스트와 프록시 포트로 접속하고, online의 외부 공개는 운영 Cloudflare/DNS 설정을 따릅니다. Base와 Add-on 분리, 앱 PM2 실행 방식은 유지합니다.

## staging 설치·검증·사람 확인

최초 활성화 전 스모크 계정 `OMK_SMOKE_EMAIL/PASSWORD`와 필수 검증 설정을 준비합니다. 계정 비밀번호·토큰을 검증 JSON이나 Git에 넣지 않습니다. 검증 설정은 기본 `<환경 디렉터리>/.pipeline/checks.json`이며 `OMK_VALIDATION_CONFIG`로 지정할 수 있습니다.

```json
{"checks":[{"name":"changed-feature-regression","argv":["node","scripts/my-staging-check.mjs"]}]}
```

`argv`는 신뢰된 운영자 설정이며 쉘 문자열로 평가하지 않습니다. **예시를 그대로 통과 검사로 사용하지 말고 실제 기능 시나리오를 지정**하세요. 모든 항목은 필수이며 빈 설정·미실행·실패는 검증 통과가 아닙니다. 검증 명령은 staging의 대상 앱에 맞는 테스트 계정을 사용해야 하며, CI 전용 `_test` DB fixture를 실사용 DB에 적용하지 않습니다.

```bash
omk env pipeline staging                  # 설치 → 스모크 → 필수 검증 → hold (승인된 커밋의 릴리스 메타데이터 커밋은 hold 없음)
omk env pipeline staging --schedule '*/10 * * * *'
omk env status staging
# 사람이 staging을 실제로 사용하고 OK한 뒤, 확인했던 정확한 40자리 SHA로:
omk env approve staging --sha FULL_SHA --yes
# 수동 호환 명령: 동일 근거 검사를 수행한다
omk env verify staging --sha FULL_SHA --yes
```

명령은 현재 HEAD·실행 중 빌드·디스크 빌드·고정 SHA·검증 결과가 일치하는지 검사합니다. 사람이 확인하는 중 자동 갱신을 허용하지 않습니다. 이전 통과 결과를 다른 SHA에 재사용하지 않습니다. 사람이 승인한 커밋 위에 버전·변경 로그 메타데이터만 더한 릴리스 커밋은 검증을 그대로 하되 hold를 걸지 않습니다(릴리스 게이트와 같은 규칙, 판정할 수 없으면 hold). 검증이 실패하면 local에 재현과 증거를 전달해 수정합니다. hold를 취소하고 재검증하려면 `omk env hold staging --release`를 명시적으로 실행합니다. 작업 잠금이 남으면 먼저 실행 중 프로세스를 확인하고 복구합니다.

## 릴리스 게이트와 운영

`refs/omk/verified/FULL_SHA`가 검증 근거입니다. verify한 커밋과 태그 커밋은 버전/변경 로그 메타데이터 때문에 달라도 됩니다. **각 중간 커밋**에서 허용된 메타데이터만 바뀌었는지 검사하며, 의존성·코드 변경은 나중에 되돌렸어도 차단합니다. 허용 경로는 검증된 커밋의 release-please 설정에서 읽습니다. JSON은 버전 필드 외 변경을 허용하지 않습니다. 검사기는 통과한 범위를 한 줄로 적고 게이트는 그 줄이 있을 때만 통과로 봅니다 — 검사기가 돌지 않았거나 아무 말 없이 끝나면 차단합니다.

```bash
omk env pipeline online                  # 고정 태그 → 게이트 → 백업·갱신 → 스모크
omk env pipeline online --schedule '*/10 * * * *'
omk env pipeline online --off
omk env verify staging --list
```

새 pipeline은 운영 게이트를 강제합니다. 기존 `env update`·`autoupdate`는 호환/복구용 명령이며 8단계 완료 근거로 대신 사용하지 않습니다. 기본 설치·기존 설치본 이관은 아래 별도 절차이며, 첫 운영 설치도 검증된 릴리스인지 확인한 후 수행합니다. 백업 실패·검증 부재·태그/설치 SHA 불일치·스모크 실패는 완료로 처리하지 않습니다. 설치 폴더의 HEAD가 릴리스보다 앞서거나 갈라져 있으면(그 폴더에서 직접 커밋한 경우) 백업·빌드·재시작 없이 멈춥니다 — 앞선 커밋이 원격에 있는지 확인하고 릴리스 커밋으로 되돌리면 다음 주기부터 이어집니다. 운영 자동 갱신의 OS 자동기동 권한·재부팅 검증은 별도 실제 호스트 검증입니다.

**Node 판 올리기는 갱신이 맞춘다.** `env update` 는 소스를 바꾸기 **전에** 갱신할 ref(릴리스 태그 또는 upstream)의 `.node-version` 을 읽어, 지금 node 와 다르면 mise 로 그 판을 깔고 그 node 에 pm2(쓰던 판)를 깔고 `.openmake/toolchain.env` 끝에 `# omk:node` 한 줄로 PATH 를 고정한다. PM2 데몬 node 가 다르면 `pm2 update` 로 바꾼다 — 관리 중인 프로세스가 모두 다시 뜬다. 예약 실행(pipeline·autoupdate)은 그 자신이 PM2 자식이라 교체를 프로세스 트리에서 떨어진 작업(`<llm>/logs/pm2-node-switch.log` — 파이프라인 잠금이 풀린 뒤 실행)에 맡기고 소스를 바꾸기 전에 실패로 멈춘다 — 데몬이 되살린 예약 앱과 다음 주기가 같은 갱신을 처음부터 한다. mise 가 없는 호스트(Homebrew `node@NN` 만 쓰는 곳)는 nodejs.org 공식 배포본을 `SHASUMS256.txt` 로 확인한 뒤 `~/.openmake/node-dist/v<판>` 에 푼다. 데몬이 새 node 로 돌면 PM2 부팅 복구 등록(`com.openmake.pm2`)이 옛 node 를 가리킬 때 `mac-pm2-boot.sh --apply`(같은 `--no-docker` 여부)로 다시 등록한다 — 재부팅 뒤 옛 node 로 되살아나지 않게(`<llm>/logs/pm2-boot-resync.log`).

**고정 판과 정기 갱신.** 설치는 그때의 최신을 받지 않고 저장소에 고정한 판을 받는다 — CI·staging 검증·운영이 같은 조합을 돌게 하려는 것이다. 최신 유지는 PR 로 한다.

| 대상 | 고정한 곳 | 올리는 것 | 서버 반영 |
|---|---|---|---|
| npm(루트)·GitHub Actions·Docker 이미지(node 제외)·compose 이미지 | lockfile·Dockerfile·compose | Dependabot (매주 월) | 배포의 `npm ci`·이미지 재빌드 |
| Node | `.node-version`(+`mise.toml`·runtime Dockerfile) — 지금 메이저 안에서만 | `toolchain-bump.yml` (매주 월) | `env update` 가 mise 또는 공식 배포본으로 설치, PM2 데몬 교체 |
| pm2 | `.pm2-version` | `toolchain-bump.yml` | `env update` 가 그 판을 깔고 데몬 판이 다르면 `pm2 update` |
| npm | `.npm-version` | `toolchain-bump.yml` | `env update` 가 그 node 의 npm 을 그 판으로(`npm i -g npm@X`), CI 는 `setup-node` 뒤에 같은 판 |
| LiteLLM | `omk.sh` `OMK_LITELLM_VERSION` | `toolchain-bump.yml` | `env update` 가 옆에 새 venv |
| caddy | `omk.sh` `CADDY_PINNED_VERSION` | `toolchain-bump.yml` | omk 가 받은 바이너리만 바꾸고 프록시 재시작(brew 등은 그 관리자에 맡김) |

Node 메이저(예: 26 → 28)는 자동으로 올리지 않는다 — engines·호환성 점검을 사람이 하는 PR 로 한다. `toolchain-bump.yml` 의 PR 이 CI 를 일으키려면 `OMK_AUTOMATION_TOKEN`(또는 `OMK_PROMOTE_TOKEN`)이 있어야 한다.

staging·online pipeline의 갱신 단계가 실패하면 `env update --report`와 같은 표식(`<환경 디렉터리>/.omk-update-failed`)을 남기고, 다음 주기에는 HEAD가 같아도 `--redeploy`로 다시 빌드·배포합니다(성공하면 표식을 지웁니다).

### 데스크톱 앱 게시

앱(macOS·Windows)은 [openmake/openmake_code](https://github.com/openmake/openmake_code) 가 만들고, 서버에는 그 릴리스 파일을 **손으로** 게시합니다. 파이프라인은 앱을 게시하지 않습니다. 사용자의 앱은 자기 서버의 `GET /api/desktop/latest` 만 보므로, 릴리스를 만들어도 게시하기 전에는 업데이트가 나가지 않습니다. staging 에서 두 OS 의 업데이트를 확인한 뒤 운영에 같은 파일을 게시합니다.

```bash
# 1) 릴리스 파일을 받아 해시를 맞춰 본다
mkdir omk-release && cd omk-release
gh release download vX.Y.Z -R openmake/openmake_code
shasum -a 256 -c SHA256SUMS
# 서명한 릴리스에는 SIGNATURES.json 도 있다. 설치 파일과 같은 폴더에 그대로 둔다(파일만 옮기면 게시가 멈춘다)

# 2) 그 서버의 체크아웃(<llm>)에서 게시한다. 게시 폴더는 .env 의 DESKTOP_UPDATE_DIR, 없으면 <llm>/data/desktop-updates
export DESKTOP_UPDATE_DIR=<게시 폴더>
cp "$DESKTOP_UPDATE_DIR/latest.json" "$DESKTOP_UPDATE_DIR/latest.json.before-X.Y.Z"
bash scripts/publish-desktop.sh         <받은 폴더>/OpenMake-Code-X.Y.Z-arm64.dmg
bash scripts/publish-desktop-windows.sh <받은 폴더>/OpenMake-Companion-Setup-X.Y.Z.exe

# 3) 서버가 내주는 macos·windows 블록의 version·sha256 이 SHA256SUMS 와 같은지 본다(서명한 릴리스면 size·signatures 도 실려 있어야 한다)
curl -fsS https://<서버>/api/desktop/latest
```

- 게시 스크립트는 파일을 게시 폴더에 복사하고 `latest.json` 의 자기 블록만 바꿉니다. 다른 블록은 남기고, API 재시작은 필요 없습니다.
- 설치 파일 옆에 `SIGNATURES.json` 이 있으면 그 파일 항목의 판·sha256·크기를 대조해 `size`·`signatures` 를 블록에 싣습니다. 항목이 없거나 다르면 아무것도 바꾸지 않고 멈춥니다.
- 0.9.0 보다 높은 판은 `SIGNATURES.json` 이 없어도 멈춥니다. 그 판의 앱에는 공개 키가 들어 있어 서명 없는 업데이트를 받지 않기 때문입니다. 0.9.0 까지는 "서명 없음" 을 알리고 게시합니다. 그래도 서명 없이 게시해야 하면 파일 앞에 `--allow-unsigned` 를 붙입니다. 이 플래그는 서명이 없는 것만 넘기고, 있는 서명이 파일과 다르면 그대로 멈춥니다.
- 블록은 파일 이름으로 정해집니다: `OpenMake-Code-*.dmg` → `macos`, `OpenMake-Companion-Setup-*.exe` → `windows`, `OpenMake-Companion-*.dmg` → `native`.
- `native` 는 옛 macOS 앱(OpenMake Companion, 0.4.x 이하)이 새 앱으로 넘어오는 다리입니다. 이미 게시된 블록은 그대로 제공됩니다. 파이프라인이 더 채워 주지 않으므로 `latest.json` 을 새로 만들거나 게시 폴더를 옮길 때 이 블록과 그 dmg 를 함께 옮깁니다.
- 되돌리기와 릴리스 만들기는 openmake_code README 의 "릴리스와 게시" 에 있습니다. 앱은 높은 판으로만 올라가므로, 되돌려도 이미 받은 사용자에게는 닿지 않습니다.
- 서버 `.env` 의 `OMK_DESKTOP_PUBLISH` 는 더 읽지 않습니다. 남아 있어도 파이프라인은 끝까지 갑니다.

## 설치 — 아무것도 없는 PC 에서 한 줄

```bash
# macOS / Linux / WSL2
curl -fsSL https://raw.githubusercontent.com/openmake/openmake_llm/main/scripts/env/omk.sh \
  | bash -s -- env install staging --tailscale

curl -fsSL https://raw.githubusercontent.com/openmake/openmake_llm/main/scripts/env/omk.sh \
  | bash -s -- env install online  --public-url https://chat.example.com     # 최신 릴리스 태그를 설치한다
```

```powershell
# Windows — WSL2(Ubuntu) 를 확인하고 그 안에서 같은 스크립트를 실행한다
irm https://raw.githubusercontent.com/openmake/openmake_llm/main/scripts/env/omk.ps1 -OutFile omk.ps1
.\omk.ps1 env install staging --tailscale
```

한 번에 되는 일(순서대로):

1. git 확인 → `openmake_llm` 클론
2. **`install.sh --minimal`** — Node 24·Docker·PM2 준비, `.env` 시크릿 생성, PostgreSQL·Redis, 마이그레이션, 빌드, PM2 기동, health
3. 웹 검색(SearXNG) → 런타임 이미지 → LiteLLM 게이트웨이(업스트림을 주지 않았으면 기본 모델까지)
4. `--bench` 를 줬을 때만: `openmake_bench` 클론·빌드·`.env`·PM2
5. Caddy 프록시(PM2 `omk-proxy`) → `--tailscale`/`--host` 를 줬으면 그 주소 허용
6. `~/.openmake/bin/omk` 래퍼

2 가 실패하면 설치가 멈춘다. 3 의 실패는 경고만 남기고 계속한다. 4 는 실패하면 멈춘다 — 뒤의 5·6 이 실행되지 않는다.

**배포는 기본이 수동이다.** 머지만으로는 아무것도 바뀌지 않고, 사람이 `omk env update <env>` 를 실행해야 그 환경에 올라간다. 원하는 환경만 자동 갱신을 켤 수 있다(`omk env autoupdate <env>` — 원격이 앞서 있을 때만 갱신하는 PM2 cron 앱. 끄려면 `--off`). 갱신 뒤 스모크와 결과 표지까지 잇는 방법은 [자동 승격](#자동-승격--staging-까지-사람-없이-선택).

설치 후 사람이 채울 것 — 해당할 때만 요약 끝에 `[할 일]` 로 나온다:

| 나오는 경우 | 할 일 |
|---|---|
| 게이트웨이는 떴는데 업스트림이 비어 있다 (`--no-default-model` 등) | `<env>/litellm/litellm.env` 의 `QWEN_VLLM_API_BASE` / `BGE_VLLM_API_BASE` / `VLLM_API_KEY` 를 넣고 `omk env start <env>` — 또는 `--llm-base-url … --llm-model …` 로 재설치 |
| `--no-litellm` 으로 설치해 LLM 주소가 자리표시자다 | `llm/.env` 의 `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_DEFAULT_MODEL` |
| bench 를 설치했다 | `bench/.env` 의 `OMK_API_KEY` — llm 웹 → 설정 → API 키에서 **`chat` 스코프** 키를 발급해 넣는다 (자동 발급 불가) |
| Discord 봇 토큰을 줬다 | `llm/.env` 의 `DISCORD_BOT_API_KEY` — **`discord` 스코프** 키 |

옵션 없이 설치하면 게이트웨이와 기본 모델이 채워져, 채울 것 없이 채팅까지 된다.

Windows 네이티브는 지원하지 않는다. 설치기 전체가 bash 이고, WSL2 안에서는 Linux 와 100% 같은 코드로 돈다.

## 명령

```bash
omk env install <env> [--ref BR] [--bench [--bench-ref BR]] [--public-url URL] [--no-proxy] [--no-searxng] [--no-runtime-images]
                      [--tailscale] [--host H]… [--no-litellm] [--no-default-model]
                      [--qwen-vllm-base U --bge-vllm-base U --vllm-api-key K]
                      [--llm-base-url U --llm-api-key K --llm-model M] [--autoupdate|--no-autoupdate] [--release-gate]
                      [--ops-profile] [--dgx-host H] [--https-host H] [--artifact-viewer] [--discord-token T]
omk env update  <env> [--if-behind] [--no-backup] [--force-unverified] [--report]   # llm(ff-only → build → migrate → restart) → 뷰어 vendor → bench → proxy
omk env smoke   <env> [--report]        # health · 빌드본의 API 포트 · /generated · 로그인 · /ready · 채팅 1회(릴리스 환경은 제외) (--report: 그 커밋에 결과 표지)
omk env verify  <env> [--list]          # 확인을 마친 커밋을 origin 에 기록 (릴리스 게이트)
omk env reset   <env> [--keep-data] [--keep-env] [--purge-images] [--reinstall] [--yes]
omk env status|start|stop|logs <env>
omk env expose  <env> [--tailscale] [--host H]…
omk env backup  <env> [--schedule ['CRON']] [--off] [--list] [--dry-run]
omk env autoupdate <env> [--every 'CRON'] [--off]
omk proxy status | reload | render <env>
omk dev setup [--no-searxng] [--no-runtime-images] [--no-litellm] [--no-default-model] [--llm-base-url U --llm-api-key K --llm-model M]
              [--dgx-host H [--vllm-api-key K]]
omk dev up [all|deps|api|web|bench] [--tailscale] [--host H]…
omk dev down | status | reset [--keep-data]
```

- **bench 는 기본으로 설치하지 않는다** — `--bench` 또는 `--bench-ref BR` 을 줄 때만 붙는다. `--no-bench` 는 예전 호출용으로 계속 받는다(기본과 같다).
  이미 bench 가 있는 환경은 `update`·`start`·`reset --reinstall` 이 그대로 다룬다.
- 종료 코드: `0` 성공 / `1` 사용법·전제조건 / `2` 단계 실패(릴리스 게이트 거부 포함) / `3` health check 실패.
- `staging`/`online` 외의 이름도 된다(`omk env install qa --ref feature/x`) — 이름 있는 인스턴스가 하나 더 생길 뿐이다. `local` 은 로컬 개발이 쓰는 이름이라 환경 이름으로 쓸 수 없다.

**`omk` 명령이 실행하는 스크립트** — 래퍼 `~/.openmake/bin/omk` 는 `online` → `staging` → 그 밖의 환경 순서로 처음 찾은 환경의
`llm/scripts/env/omk.sh` 를 실행한다. online 이 있는 호스트에서는 어느 환경을 다루든 **online 에 설치된 버전의 omk** 가 돈다.
`omk.sh` 자체를 고친 브랜치를 시험할 때는 래퍼 대신 그 소스의 스크립트를 직접 부른다:

```bash
<작업 클론>/scripts/env/omk.sh env install pr-123 --ref feature/<주제>
```

## 웹 검색 — 설치하면 바로 된다

키 없는 기본 제공자(Wikipedia·뉴스·DDG)만으로는 일반 웹 검색이 거의 0건이다. 그래서 omk 는 SearXNG 를
Postgres·Redis 와 같은 급의 **환경 인프라**로 기본 설치한다 (`env install`·`dev setup` 모두. 빼려면 `--no-searxng`).

| 상황 | omk 가 하는 일 | 요약·`status` 에 보이는 줄 |
|---|---|---|
| 보통 | `openmake[-<env>]-searxng` 컨테이너(127.0.0.1 전용, 포트 자동)를 띄우고 `.env` 에 `SEARXNG_URL` 기록 → API 재시작 → **실제 검색 1회로 확인** | `웹 검색  동작 확인 (SearXNG http://127.0.0.1:8888 · 32건)` |
| 외부 연결 없음 | 컨테이너를 만들지 않고, 제공자별 대기(기본 12초)를 2초로 낮춘다(`WEB_SEARCH_FETCH_TIMEOUT_MS` — 이미 값이 있으면 존중) | `꺼짐 (외부 연결 없음 — 연결 후 omk env update)` |
| 나중에 연결됨 | `omk env update` 가 다시 점검해 컨테이너를 띄우고 위 임시값을 걷어낸다 | `동작 확인 …` |
| 컨테이너가 안 뜸 | 로그 5줄을 보여 주고 치운다. **죽은 주소는 `.env` 에 적지 않는다** | `SearXNG 없음 …` |
| `SEARXNG_URL` 을 직접 넣어 둠 | 손대지 않는다 — omk 것은 `http://127.0.0.1:<OMK_SEARXNG_PORT>` 뿐. omk 가 띄운 뒤 주소만 바꿔도 되돌리지 않는다 | `동작 확인 …` / `결과 0건 …` |

설정은 `<env>/searxng/settings.yml`(로컬 개발: 작업 클론의 `.openmake/searxng/`) — 기본 설정 위에 `formats: json`(없으면 Base 호출이 403),
`limiter: false`, `image_proxy: false`, 무작위 `secret_key` 를 덮고, 응답이 불안정한 엔진(brave·startpage·mojeek)을 끈다.
파일이 이미 있으면 다시 쓰지 않는다. `omk env reset` 은 이 컨테이너도 함께 지운다.
검색 쪽 실패는 설치를 멈추지 않는다(경고 후 계속). 컨테이너는 `omk.owner_dir` 라벨이 이 설치본을 가리킬 때만 건드린다 —
같은 이름을 다른 설치본·작업 클론이 쓰고 있으면 손대지 않는다. 뺀 뒤 다시 켜려면 `.env` 의 `OMK_SEARXNG=off` 줄을 지우고 `omk env update`.

Base 에는 웹 검색을 끄는 스위치가 아직 없다(모델은 오프라인에서도 검색을 시도한다) — 제안은 BACKLOG §4.

## 도메인 없이 다른 기기에서 보기 (Tailscale·LAN)

`omk env expose <env> --tailscale` (또는 `--host <이름>`) — 그 호스트의 **프록시 주소**(`http://<호스트>:<OMK_PROXY_PORT>`)를
`CORS_ORIGINS` 에 허용하고 API 를 재시작한다. 호스트 목록은 `.env` 의 `OMK_ENV_HOSTS` 에 기억된다. 프록시의
`localhost` 주소는 설치 때 자동으로 허용된다. 설치할 때 같이 하려면 `omk env install <env> --tailscale`(또는 `--host`) — `reset` 후 재설치해도 유지된다. 웹·REST·채팅 소켓이 전부 프록시 한 주소로 다니므로 그 주소 하나만 허용하면 된다.
평문 HTTP 라 **신뢰하는 망(Tailscale·사내망)에서만** 쓴다. staging 은 `--tailscale` 로 직접 접속하며 Cloudflare Tunnel 을 사용하지 않는다. online 외부 공개는 `--public-url` 과 운영 호스트의 tunnel/DNS 설정을 사용한다.

## LiteLLM 게이트웨이 — 환경마다 하나

앱은 `LLM_BASE_URL` 하나만 본다. 그 뒤에서 로컬 vLLM 과 BYOK 업스트림을 묶는 LiteLLM 을 환경마다 따로 띄운다:
`~/.openmake/<env>/litellm/{venv, litellm.config.yaml, litellm.env, start_litellm.sh}`, PM2 `openmake-litellm[-<env>]`, `127.0.0.1` 전용,
포트는 `OMK_LITELLM_PORT_BASE`(13401)부터 빈 포트. 설치가 끝나면 llm `.env` 의 `LLM_BASE_URL`·`LLM_API_KEY`(= 새로 만든
`LITELLM_MASTER_KEY`)·`OMK_LITELLM_PORT` 가 채워진다.

- **config 는 레포의 `scripts/vllm/litellm.config.yaml` 그대로** 복사한다(`update` 때마다). 호스트마다 다른 값은 `litellm.env`(600) 뿐이다 —
  `QWEN_VLLM_API_BASE` · `BGE_VLLM_API_BASE` · `VLLM_API_KEY`(임베딩 예비 서버는 [아래](#임베딩-모델--자기-키가-없는-사용자도-문서를-쓰게), 음성은 [음성 모델](#음성-모델--서버가-가진-음성-인식합성)). 설치 때 `--qwen-vllm-base U --bge-vllm-base U --vllm-api-key K` 로 주거나,
  나중에 파일에 넣고 `omk env start <env>`. 비어 있어도 게이트웨이는 뜨고 BYOK 경로는 동작한다(요약에 `[할 일]` 이 나온다).
- **vLLM 이 없는 호스트**(Ollama 만 있는 개발 PC 등)도 자기 게이트웨이를 거친다: `--llm-base-url U --llm-api-key K --llm-model M` 은
  "게이트웨이 뒤의 업스트림"이다. 값은 `litellm.env` 의 `OMK_UPSTREAM_*` 에 기억되고, 환경의 config 사본에 그 모델 한 항목이 추가된다
  (레포 config 는 그대로, 주소·키는 `os.environ` 참조). 앱의 `LLM_BASE_URL` 은 언제나 자기 환경의 게이트웨이다.
- `litellm.env` 에 `DEFAULT_MAX_RETRIES=0` 이 기본으로 들어간다(이미 적힌 값은 그대로) — 게이트웨이 안 OpenAI SDK 재시도를 끈다.
  임베딩은 요청에 실은 재시도 0 을 LiteLLM 이 기본값 2 로 되돌려 이 환경 변수만 통한다. 이미지 생성은 이 값도 듣지 않는다(LiteLLM 고정값 2) — hasa 이미지는 앱이 provider 에 직결한다.
  Router 재시도는 앱이 요청마다 `x-litellm-num-retries: 0` 으로 끈다(`apps/api/src/llm/gateway-headers.ts`).
- 빼려면 `--no-litellm` (`.env` 의 `OMK_LITELLM=off`).
- `env update` 는 **이미 게이트웨이가 있는 환경만** 갱신한다 — 기존 환경의 `LLM_BASE_URL` 을 가로채지 않는다.
- python 은 `uv`(PATH·`~/.local/bin`·`~/.cargo/bin`)가 있으면 `uv venv --python 3.12`, 없으면 3.10 이상인 `python3.x -m venv`(3.9 뿐이면 설치를 건너뛰고 기존 venv 로 계속). 버전 고정은 `OMK_LITELLM_VERSION=X.Y.Z`(기본 1.115.1), 고정 해제는 `OMK_LITELLM_SPEC='litellm[proxy]'`.

### 임베딩 모델 — 자기 키가 없는 사용자도 문서를 쓰게

문서 올리기·문서 검색(프로젝트·지식 공간)은 임베딩 모델 배정(`text.embed`)이 있어야 한다. 기본값이 없어, 전역 배정도 개인 배정도 없는 사용자는
412 `EMBEDDING_UNASSIGNED` 로 막힌다. 외부 모델을 전역으로 배정해도 실행은 사용자 자신의 키로 하므로, 키가 없는 사용자까지 쓰게 하려면 **서버가 가진 모델**을 배정한다.

레포 config 에 `bge-m3`(임베딩) 항목이 있고, 주소만 `litellm.env` 로 준다. OpenAI 호환 `/v1/embeddings` 면 된다. 서버를 둘까지 둘 수 있다.

| `litellm.env` | 뜻 | 값의 모양 |
|---|---|---|
| `BGE_VLLM_API_BASE` | 주 서버. 키는 `VLLM_API_KEY`(읽지 않는 서버면 그대로 둔다) | DGX `http://<DGX 호스트>:8003/v1` · 앱 호스트의 `llama-server --embedding` `http://127.0.0.1:<포트>/v1` |
| `BGE_STANDBY_API_BASE` | 예비 서버(없어도 된다). 주 서버가 실패하거나 45초 안에 답하지 않으면 간다 | `https://<다른 기기>/v1` |
| `BGE_STANDBY_API_KEY` | 예비 서버의 키 | 키 없는 서버면 비워 둔다 |

환경의 config 에는 주소가 있는 배포만 들어간다. 둘 다 없으면 `bge-m3` 항목 자체가 없고, 게이트웨이와 다른 모델은 그대로다.
omk 없이 `scripts/vllm/litellm.config.yaml` 을 손으로 옮겨 쓰는 게이트웨이에서는 주소를 주지 않은 항목을 직접 지운다 — 비워 두면 LiteLLM 의 기본 주소(외부 공급자)로 문서 내용이 나갈 수 있다.
**두 서버는 같은 모델이어야 한다** — 벡터가 한 색인에 섞인다. 주소가 둘 다 있으면 설치·`omk env update`·`omk env start` 가 config 를 다시 만들 때 두 서버에 같은 글을 보내 견준다.

| 결과 | omk 가 하는 일 |
|---|---|
| 차원이 같고 코사인이 0.999 이상 | 둘 다 넣는다 |
| 차원이나 벡터가 다르다 | 경고하고 **예비를 넣지 않는다** |
| 15초 안에 답하지 않은 서버가 있거나 `node` 가 없다 | 경고하고 둘 다 넣는다 — 두 서버가 모두 답할 때 `omk env start` 로 다시 견준다. **앞서 어긋나 뺀 예비면 계속 빼 둔다**(주소를 바꾸면 새 서버로 본다) |

- 기준은 `litellm.env` 의 `BGE_PAIR_MIN_COSINE` 으로 바꾼다(기본 0.999, 0 초과 1 이하). 양자화가 낮은 GGUF(Q4·Q5)는 같은 모델이라도 기본 기준에 못 미칠 수 있다(재지 않았다). 낮추면 그만큼 다른 벡터가 한 색인에 섞인다.
- 문서 조각(512 토큰)보다 긴 글도 하나 견준다 — 한쪽만 뒤를 잘라 읽는 설정을 잡는다. 긴 글만 받지 못하는 서버는 "긴 글에 HTTP 500" 처럼 나온다. llama.cpp 라면 물리 배치(`-ub`)를 늘린다.

1. `~/.openmake/<env>/litellm/litellm.env` 를 고친다(되돌릴 때 쓰게 앞의 값을 적어 둔다). 새로 설치할 때 주 서버는 `--bge-vllm-base U` 로 준다.
   `--dgx-host` 로 다시 설치하면 주 서버가 DGX 로 돌아가므로 `--bge-vllm-base` 를 함께 준다. `omk env update` 는 적힌 값을 그대로 둔다.
2. `omk env start <env>` — config 를 다시 만들고 게이트웨이를 다시 띄운다(앱도 다시 시작한다). 서버가 하나이고 그 주소만 바꿨으면 `pm2 restart openmake-litellm[-<env>]` 로 충분하다. 둘이면 `omk env start` 로 다시 견준다.
3. 관리자 → 모델 배정에서 임베딩을 `bge-m3` 로 — API 로는 `PUT /api/admin/model-assignments/text.embed`, 본문 `{"model":"local-llm:bge-m3"}`. 해제는 같은 경로의 `DELETE`.
   앱이 모델 목록을 게이트웨이에서 읽지 않는 설정(`LLM_LOCAL_MODELS_JSON` 을 적었거나 `LLM_LOCAL_MODELS_DISCOVERY=false`)이면 목록에 없는 모델이라 400 이다 — `LLM_LOCAL_MODELS_JSON` 에 `{"id":"bge-m3","displayName":"BGE-M3","description":"Embedding","role":"embedding"}` 을 적는다.

- 개인 배정이 있는 사용자는 자기 것이 이긴다. 공간마다 처음 정한 모델의 색인에 고정되고 색인은 모델·차원별로 따로라, 차원이 다른 모델이 섞이지 않는다.
- 예비가 느려도 문서 색인은 된다(한 묶음 기한 120초). 작업 도구 선별은 3초 안에 답이 없으면 그 작업만 낱말로 고른다.
- `llama-server` 는 글 하나가 `--ubatch-size`(기본 512토큰)보다 길면 거절한다. 문서 조각의 기본 크기가 512토큰(앱의 셈)이라 넘을 수 있으니 `--batch-size`·`--ubatch-size` 를 모델의 문맥(8192)에 맞춘다.
  `--ctx-size` 는 `--parallel` 수로 나뉜다.
- 에이전트 작업의 도구 선별은 사용자마다 하루 400번(도구 25,600개)까지 부른다(`AGENT_TASK_DYNAMIC_TOOLS_EMBED_FILL_DAILY_CALLS_LOCAL`). 몇 사람이 임베딩 서버를 내내 차지하지 않게 하는 상한이다.
- 주 서버가 꺼진 것이 아니라 답 없이 멈추면, 쉬는 60초가 끝날 때마다 한 호출이 45초를 기다린 뒤 예비로 간다. 기한이 그보다 짧은 기능(도구 선별 3초, 검색 재정렬 2.5초)은 그 호출만 임베딩 없이 진행한다. 멈춘 서버는 내려 두는 편이 낫다 — 꺼져 있으면 바로 넘어간다.
- 두 서버가 다 실패하면 게이트웨이가 둘을 쉬게 하고 그동안 429 를 준다. 앱은 이것을 한도로 보지 않고, 서버가 돌아오면 바로 다시 쓴다.

### 음성 모델 — 서버가 가진 음성 인식·합성

레포 config 에 음성 인식(`qwen3-asr-0.6b`)과 합성(`qwen3-tts-0.6b`) 항목이 있고, 주소와 키만 `litellm.env` 로 준다. 둘 중 하나만 켜도 된다.
**주소를 적으면 이 환경 사용자의 녹음과 글이 그 서버로 간다** — 받아도 되는 서버만 적는다.

| `litellm.env` | 뜻 |
|---|---|
| `STT_API_BASE` · `STT_API_KEY` | 음성 인식 서버(`http://<호스트>:<포트>/v1`)와 키. `/v1/audio/transcriptions` 를 `response_format=json` 으로 부른다 |
| `TTS_API_BASE` · `TTS_API_KEY` | 음성 합성 서버와 키. `/v1/audio/speech` 를 모델 이름 `qwen3-tts` 로 부른다 |

주소가 없으면 항목 자체가 없다. 키를 비우면 `unset` 이라는 글자를 보낸다 — 키를 읽지 않는 서버면 그대로 둔다. `VLLM_API_KEY` 는 음성 서버로 가지 않는다.

1. `~/.openmake/<env>/litellm/litellm.env` 에 주소와 키를 적는다.
2. `omk env start <env>`(작업 클론의 `local` 은 `omk dev setup`) — config 와 시작 스크립트를 다시 만들고 게이트웨이를 다시 띄운다. 앱의 모델 목록에는 5분 안에 나온다.
3. 관리자 → 모델 배정에서 음성 인식(`audio.transcribe`)과 음성 합성(`audio.speech`)을 고른다. 개인 배정이 있는 사용자는 자기 것이 이긴다.
   앱이 모델 목록을 게이트웨이에서 읽지 않는 설정이면 `LLM_LOCAL_MODELS_JSON` 에 `{"id":"qwen3-asr-0.6b","displayName":"Qwen3-ASR","description":"STT","role":"capability"}` 처럼 적는다.

끌 때는 거꾸로 한다: 배정(전역·개인)을 먼저 해제하고, 주소를 지우고, 2번을 다시 한다. 배정을 남긴 채 주소를 지우면 그 기능의 호출이 실패한다.

- 합성 서버가 `mp3`·`wav` 만 내면 다른 형식(`opus`·`aac`·`flac`)의 요청은 실패한다. 앱의 기본값은 `mp3` 다.
- 앱은 음성 인식을 180초, 합성을 120초 기다린다. 여러 환경이 한 음성 서버를 같이 쓰면 서로의 요청을 기다린다.

## 기본 모델 — 아무것도 주지 않아도 채팅이 된다

업스트림(`--llm-base-url`·`--qwen-vllm-base`)을 주지 않고 설치하면 omk 가 **최소 모델**을 게이트웨이 뒤에 둔다:
llama.cpp 의 `llama-server`(OpenAI 호환 · CPU·Metal 에서 돈다 — vLLM 은 GPU 가 필요해 저사양·macOS 에서 못 쓴다) +
`Qwen/Qwen3-1.7B-GGUF:Q8_0`(1.8GB, 도구 호출이 되는 가장 작은 선). 경로는 언제나 **앱 → 환경의 LiteLLM → 업스트림**이다.
작업 클론의 로컬 개발(`omk dev setup`)도 같다 — 게이트웨이는 `local` 것을 따로 두고 모델 서버는 같이 쓴다.

- 호스트당 하나: PM2 `omk-llamacpp`, `127.0.0.1` 전용, `~/.openmake/llamacpp/{bin,models,start.sh,port}`. 환경들이 공유하고 `env reset` 에도 남는다.
  `llama-server` 가 PATH 에 있으면 그것을 쓰고, 없으면 공식 릴리스(`OMK_LLAMACPP_TAG`)를 받는다.
- **환경을 설정하면 그 모델을 따른다** — `--llm-base-url … --llm-model …` 또는 `--qwen-vllm-base …` 로 다시 설치하거나 `litellm.env` 를 채우면
  기본 모델은 쓰이지 않는다. 이미 업스트림이 기억된 환경은 재설치해도 기본 모델로 돌아가지 않는다. 빼려면 `--no-default-model`.
- 작은 모델이다 — **배선 확인과 가벼운 대화용**. 에이전트 작업·검색 품질을 보려면 더 큰 업스트림을 지정한다.
- **호스트에 맞는 모델로 바꾸기**: `OMK_DEFAULT_MODEL_HF`(HuggingFace `repo:quant`) · `OMK_DEFAULT_MODEL_NAME` · `OMK_DEFAULT_MODEL_CTX`(16384) 를 주고
  `omk env install <env>` 를 다시 실행한다 — 예: 16GB Mac 은 `OMK_DEFAULT_MODEL_HF=Qwen/Qwen3-4B-GGUF:Q4_K_M OMK_DEFAULT_MODEL_NAME=qwen3-4b`.
  선택은 `~/.openmake/llamacpp/model.conf` 에 기억되어 다음부터는 옵션 없이도 유지되고, 서버는 새 모델로 다시 뜬다. 같은 서버를 쓰는
  다른 환경은 `omk env install <env>` 를 한 번 다시 돌려 게이트웨이의 모델 이름을 맞춘다.

## 운영 구성 옵션 — 새 서버를 운영과 같게 (install_mac.sh · install_linux.sh 가 켠다)

`install_mac.sh`·`install_linux.sh`(OS 별 원샷 설치)는 사전 준비를 마친 뒤 `omk env install online` 에 아래 옵션을 넘긴다
(질문·omk 호출은 두 OS 공통 `scripts/setup/common/`, OS 별 준비는 `scripts/setup/{mac,linux}/`).
omk 를 직접 쓸 때도 같은 옵션을 줄 수 있다. **주지 않으면 기존 동작 그대로**다.

| 옵션 | 하는 일 | `.env` 표시 |
|---|---|---|
| `--ops-profile` | `scripts/setup/profiles/ops-features.env` 의 운영 기능 플래그 중 **없는 키만** 덧붙인다(에이전트 작업 큐·예약·서브에이전트, 메모리 추출, 보고서, 샌드박스 등 — 코드 기본값은 대부분 꺼짐). 웹 푸시 VAPID 키 생성, `TASK_SANDBOX_ROOT` 를 환경 디렉터리로, 스크래퍼 파이썬(curl_cffi) 가상환경. 런타임 이미지가 없으면 샌드박스 스위치를 끈다 | `OMK_OPS_PROFILE=1` (update 때 새 프로필 키를 덧붙인다) |
| `--dgx-host H` | DGX vLLM `:8002`(채팅)·`:8003`(임베딩)·`:8005`(음악)을 게이트웨이 업스트림으로, 앱의 `LLM_TOKENIZE_URL`·`VLLM_METRICS_URLS`·`SSRF_ALLOWED_HOSTS`·기본 모델(`OMK_DGX_MODEL`, 기본 qwen3.8-flash-next — [모델 바꾸기](#dgx-채팅-모델-바꾸기--정식-이름--옛-이름-호환)), 연결 확인(HTTP 코드). 키는 `--vllm-api-key` | `litellm.env` 의 `OMK_DGX_MODEL` |
| `--https-host H` | 내부망 HTTPS — 프록시가 `:443`(Linux 는 설치 스크립트가 caddy 에 `setcap cap_net_bind_service` 를 준다) 에서 `caddy.d/<env>-https.caddy`(`tls internal`)로 같은 라우팅을 한다. 공개 주소·CORS·secure cookie 설정, 루트 인증서를 `$OMK_ROOT/https/openmake-internal-root.crt` 로 내보낸다(사용자 기기마다 1회 신뢰 등록) | `OMK_HTTPS_HOST` |
| `--artifact-viewer` | 아티팩트 공유 뷰어(nginx 컨테이너 `:8088`, HTTPS 면 `:8443`). nginx.conf 가 백엔드 `:52416` 고정이라 기본 인스턴스 전용 | `OMK_ARTIFACT_VIEWER=1` (update 때 `infra/artifact-viewer/fetch-vendor.sh` 로 vendor 를 새 소스에 맞춘다 — 고정 판이 그대로면 받지 않고, 실패는 경고만. 이 옵션 없이 손으로 띄운 뷰어도 `ARTIFACT_VIEWER_ENABLED=true` 이고 데이터 경로에 `vendor/` 가 이미 있으면 맞춘다 — 없으면 새로 깔지 않고 경고만. 이 옵션으로 띄운 컨테이너는 `docker-compose.yml`·`nginx.conf` 가 바뀌었을 때만(라벨 `omk.src` 의 cksum 비교) 새 이미지에서 `nginx -t` 를 확인하고 다시 올린다 — 손으로 띄운 컨테이너는 건드리지 않는다) |
| `--discord-token T` | Discord 봇 빌드·등록. 앱 API 키(discord 스코프)는 설치 후 발급해 `DISCORD_BOT_API_KEY` 에 넣는다 — 운영 봇 토큰 재사용 금지(두 서버가 같은 봇으로 붙는다) | — |

LiteLLM 버전은 omk 의 `OMK_LITELLM_VERSION`(기본 1.115.1)으로 고정한다 — 설치와 `omk env update` 모두 venv 의 버전이 다르면 옆에 새 venv 를 만들어 성공할 때만 바꿔 끼운다(옛 것은 `venv.prev`). 1.102 부터 `/v1/models` 가 1.100.1 보다 약 50% 느리다(2026-11-21 같은 config 로컬 실측 p50 28→43ms, 동시 10건 280→433ms) — 1.102 때 운영이 롤백한 회귀가 1.110.2 에서도 고쳐지지 않았다.

### DGX 채팅 모델 바꾸기 — 정식 이름 + 옛 이름 호환

새 모델은 **새 ID 가 정식 이름**이 되고, 옛 대화가 들고 있는 옛 ID(`qwen3.8-flash-next`)와 `gpt-3.5-turbo` 는 같은 모델을 부르는 **호환 경로**로 남는다.
선택 목록에는 정식 이름 하나만 뜬다. 환경(서버)마다 따로 적용한다.

1. **vLLM 먼저** — 실제 런처의 원본은 openmake_vllm 의 `env/chat.env` 다(레포의 `scripts/vllm/qwen-serve.sh` 는 참조본). 정식 이름을 맨 앞에,
   옛 이름을 alias 로 둔다: `QWEN_SERVED_MODEL_NAME=<새 ID> QWEN_SERVED_MODEL_ALIASES=qwen3.8-flash-next`. 주지 않으면 종전대로 `qwen3.8-flash-next` 하나다(참조본은 프로세스 env 나 `vllm.env` 어느 쪽에 둬도 읽는다).
   게이트웨이를 거치지 않고 vLLM 을 직접 부르는 호출이 있어도 옛 이름이 통하도록 alias 를 남긴다. 이 레포의 변경은 vLLM 서버를 바꾸지 않는다.
2. **그다음 omk** — `omk env install <env> --dgx-host H [--vllm-api-key K]` 가 vLLM `/v1/models` 에서 정식 이름을 읽는다(기본 모델 중 옛 이름·`gpt-3.5-turbo`·config 의
   다른 이름을 뺀 나머지 하나 — LoRA 어댑터(`parent` 가 있는 항목)는 보지 않는다. 둘 이상이면 멈추고 `OMK_DGX_MODEL=<값>` 으로 고르게 한다, 준 값은 served 목록에 있어야 한다). 앱 `.env` 의 `LLM_DEFAULT_MODEL` 과
   게이트웨이 `litellm.env` 의 `OMK_DGX_MODEL` 이 같은 값을 받고, 환경의 config 사본에 새 이름 항목이 생기며 `qwen3.8-flash-next`·`gpt-3.5-turbo` 항목은
   upstream 이 새 이름으로 바뀐다(레포 config 는 그대로). vLLM 이 새 이름을 서빙하기 전에 바꾸면 게이트웨이가 없는 이름을 불러 채팅이 실패한다.
   - `env update` 도 DGX 를 쓰는 환경(`litellm.env` 에 `QWEN_VLLM_API_BASE`)이면 같은 vLLM 을 읽는다. 판정은 첫 부작용 전에 하고(앱 기본 모델이
     DGX 이름 — served·기억값·`qwen3.8-flash-next` — 이 아니면 바꾸지 않고 멈춘다), `.env`·`litellm.env` 쓰기는 배포 뒤 게이트웨이를 다시 그리기 직전에 같은 값으로
     함께 한 뒤 API 를 재시작한다(배포 중에는 옛 이름 라우트가 그대로라 채팅이 끊기지 않는다). vLLM 에 닿지 못하면 경고 한 줄 뒤 기억값·기본값으로 진행한다.
   - **명시값은 고정된다** — `OMK_DGX_MODEL=<값>` 으로 준 이름(예: 되돌리기 `OMK_DGX_MODEL=qwen3.8-flash-next omk env update <env>`)은 `litellm.env` 에
     `OMK_DGX_MODEL_PINNED=1` 로 남아 다음 자동 update·재설치가 감지값으로 덮어쓰지 않는다. 감지로 돌아가려면 `OMK_DGX_MODEL=auto omk env update <env>`.
     고정된 값을 vLLM 이 더는 서빙하지 않으면 update 가 멈춘다.
   - 이름은 영숫자와 `.` `_` `-` 만(128자 이하, `/`·`:` 불가). config 의 다른 이름(`gpt-3.5-turbo`·`jev-decision` 등)이나 `OMK_UPSTREAM_MODEL`(이번에 주는 `--llm-model` 포함 — DGX ID 가 기본값 `qwen3.8-flash-next` 여도)과 겹치면 `.env`·`litellm.env` 를 바꾸기 전에 거부한다.
     저장된 값이 잘못돼 config 를 만들 수 없으면 `install`·`update`·`dev setup` 이 그 자리에서 멈춘다(기존 config·게이트웨이는 그대로).
   - `OMK_UPSTREAM_MODEL`(`--llm-model`)이 config 의 정적 이름(`qwen3.8-flash-next`·`jev-decision`·`gpt-3.5-turbo` 등)과 같으면 DGX 기록이 없어도 멈춘다(자동 수정 없음).
     DGX 를 쓰는 환경이면 `OMK_DGX_MODEL=<정식 ID> omk env install <env> --dgx-host H` 로 기록하고, 아니면 `--llm-model` 을 다른 이름으로 준다.
   - `env install`·`dev setup` 에서 `OMK_DGX_MODEL` 은 `--dgx-host` 와 함께 줄 때만 쓴다 — 없이 주면 경고 한 줄을 내고 무시한다(기억된 값 그대로).
   - `env update` 는 앱 `.env` 의 `LLM_DEFAULT_MODEL` 이 게이트웨이 이름과 어긋나면(기록된 `OMK_DGX_MODEL` 과 다름, 또는 무기록인데 config 항목·업스트림·와일드카드 라우트 어디에도 없음)
     아무것도 바꾸기 전에 멈춘다. 두 파일을 확인해 같은 값으로 맞추거나 `OMK_DGX_MODEL=<값> omk env install <env> --dgx-host H` 로 기억된 값을 갱신한 뒤 다시 실행한다.
   - **omk 없는 설치본(`openmake_llm.sh deploy`)** — 게이트웨이 config 를 손으로 관리하는 설치본은 앱 `.env` 에
     `OMK_LITELLM_CONFIG=<config 절대경로>`·`OMK_LITELLM_PM2_APP=<게이트웨이 PM2 앱 이름>` 두 키를 넣으면 `./openmake_llm.sh deploy`(`update` 포함)가
     같은 감지·고정 규칙으로 맞춘다. 키가 없으면(omk 환경 포함) 아무것도 하지 않는다. vLLM 주소·키는 config 의 DGX 항목(upstream `openai/<앱 기본 모델|기록값|qwen3.8-flash-next>`)에서
     읽는다 — `api_base`·`api_key` 의 `os.environ/<이름>` 참조는 배포 셸의 환경변수, 없으면 `.env` 의 `OMK_LITELLM_ENV=<게이트웨이 env 파일>` 에서 읽는다(마지막 `<이름>=` 줄, 감싼 따옴표만 벗김). 둘 다 없으면 경고 후 건너뛴다(빈 키로 vLLM 을 부르지 않는다). 판정은 빌드 전, 쓰기는 마이그레이션 뒤 앱 재시작 직전 — config 는 렌더하지 않고 최소 편집만 한다
     (정식 항목 하나를 `model_list:` 바로 다음에 넣고 옛 이름 라우트의 upstream 만 새 이름으로, 주소·키 줄은 기존 항목에서 그대로 복사). 바뀌는 배포만
     `<config>.bak.<시각>` 백업 → 교체 → `pm2 restart <게이트웨이>` → 게이트웨이 `/v1/models` 에 새 이름 확인(최대 60초) 뒤 `.env` 의 `LLM_DEFAULT_MODEL`·
     `OMK_DGX_MODEL`·`OMK_DGX_MODEL_PINNED` 를 쓴다. 게이트웨이가 새 이름을 올리지 않으면 백업으로 되돌리고 다시 시작하며 `.env` 는 그대로 둔다.
     앱 기본 모델이 바뀐 배포는 앱 재시작 뒤 PM2 부팅 복구 목록을 저장한다(dump 의 앱을 잃게 되면 저장하지 않는다 — 재부팅 때 옛 이름이 되살아나지 않게).
     omk 와 다른 점: 자동 감지의 이상(vLLM 미도달·후보 둘 이상·앱 기본 모델이 DGX 이름 아님·게이트웨이 앱 없음·config 형태 불인식·검증 실패)은 **경고만 하고
     아무것도 바꾸지 않으며 배포는 계속**한다. 실행할 때 준 명시값이 잘못됐거나(미서빙·형식·미도달) 고정값을 vLLM 이 더는 서빙하지 않을 때만 빌드 전에 멈춘다(종료 2).
     되돌리기: `OMK_DGX_MODEL=qwen3.8-flash-next ./openmake_llm.sh deploy --yes --no-migrate`(고정, 감지로 돌아가기는 `OMK_DGX_MODEL=auto`), 기능 끄기는 두 키 삭제,
     config 수동 복원은 `.bak.<시각>` 을 되돌린 뒤 `pm2 restart <게이트웨이>`. 배포 로그의 `PM2 env 의 LLM_DEFAULT_MODEL(…)이 .env(…)와 다릅니다` 경고는
     스크립트 밖 `pm2 restart` 나 옛 dump 복구를 뜻한다 — `./openmake_llm.sh restart` 뒤 `pm2 save`.
3. **표시는 ID 기반이다** — 앱은 게이트웨이 `/model/info` 에서 같은 upstream 을 정식 이름 하나로 접어 목록·기본값·응답 배지에 새 ID 를 쓴다.
   어떤 가중치가 그 이름 뒤에 있는지는 운영자가 vLLM 쪽에서 정한다. 목록에 새 ID 가 보인다고 가중치·능력이 검증된 것은 아니다.
4. **능력은 따로 실측한다** — 새 ID 는 옛 모델의 프로필(도구·추론·이미지·강도)을 물려받지 않고 보수적 기본값 + 부팅 프로브(도구 호출·컨텍스트 길이)로 시작한다.
   - `qwen3.8-flash-next` 는 실측 프로필이 기본 항목에 있다(2026-10-30 `eval:probe` — 도구·추론·이미지 가능, 강도 low·medium·xhigh).
   - 프로필 키는 **접두어 매칭**이다. 새 ID 가 `qwen3.8`·`qwen3.8-flash-next` 처럼 기존 키로 시작하면 그 값을 받으므로 그런 이름은 피하거나 값을 명시한다.
   - 옛 이름 `qwen3.8-flash-next`·`gpt-3.5-turbo` 로 들어온 요청(OpenAI 호환 API·봇·CLI)은 게이트웨이 발견 데이터로 **새 ID 로 해석**돼 배지·대화기록·프로필·컨텍스트가 새 ID 기준이 된다
     (외부 provider 는 해석하지 않는다, 옛 대화의 저장된 모델 값은 그대로). 게이트웨이에 닿지 못해 정적 카탈로그로 돌면 해석이 없어 옛 프로필 키로 간다 —
     그래서 실측한 뒤 `LLM_MODEL_PROFILES_JSON` 에 새 ID 와 두 옛 이름을 같은 값으로 적는다(`.env.example` 참고). 실측 전에 추측한 값을 넣지 않는다.
   - 실측: `npm run eval:probe --workspace=apps/api -- --model <새 ID>`(실제 요청 — 출력이 `LLM_MODEL_PROFILES_JSON` 조각과 판정 근거),
     프로필 반영 뒤 `npm run eval:matrix --workspace=apps/api -- --gate` 로 전환을 판정한다. 긴 문맥은 실제 긴 입력으로 따로 확인한다.
     목록·배지·옛 대화 이어짐을 보는 라이브 확인과는 별개 판정이다.

## Node 버전 — 기준은 `.node-version` 하나

Node 버전의 기준은 저장소 루트 `.node-version` 하나다. `mise.toml`·런타임 이미지(`infra/mcp-runtime`·`infra/egress-proxy` 의
`FROM node:<버전>-bookworm-slim`)·CI(`actions/setup-node` 의 `node-version-file`)가 모두 이 값을 따르고,
`scripts/ci/node-version.test.mjs`(`npm run test:infra`)가 어긋남을 잡는다. 메이저만 맞추지 않는다 — **정확히 같은 판**이어야 한다.

| 어디서 | 검사 |
|---|---|
| `openmake_llm.sh deploy`·`canary-deploy` | 빌드 전에 셸의 node 와 **PM2 데몬의 node** 가 `.node-version` 과 같은지 본다. 다르면 고치는 방법을 보이고 멈춘다 |
| `install_mac.sh` | brew `node@24` 가 `.node-version` 과 같은지 보고, 통과하면 `brew pin node@24`(`brew upgrade` 가 다른 판으로 올리지 않게) |
| `install_linux.sh` | 이미 있는 node 가 `.node-version` 과 같을 때만 그대로 쓴다. 다르면 mise → fnm → nvm → brew → 공식 tarball 순으로 그 판을 준비한다 |

PM2 데몬은 처음 띄운 node 를 계속 쓴다 — node 를 바꾼 뒤 `pm2 restart` 만 하면 앱이 옛 node 로 뜬다. 데몬이 다르다고 나오면
셸의 node 를 맞춘 뒤 `pm2 update`(지금 node 로 데몬을 다시 띄우고 저장된 앱을 되살린다)를 실행한다.

버전을 올릴 때:

1. `.node-version`·`mise.toml`·Dockerfile 두 개(`infra/mcp-runtime`·`infra/egress-proxy`)를 **한 PR** 로 바꾼다 (`npm run test:infra` 통과).
2. 각 환경에서 node 를 새 판으로 바꾼다 — 맥은 `brew unpin node@24` → `brew upgrade node@24`(또는 `mise install node@<버전>`) → `brew pin node@24`.
3. `pm2 update` 로 데몬을 새 node 로 다시 띄운다.
4. 런타임 이미지를 다시 빌드한다 (`omk env update`, 또는 macOS 에서 `docker --context colima-openmake build` 를 직접).

## Docker — macOS 는 전용 Colima

macOS 의 OpenMake 는 **자기 Colima VM**(프로필 `openmake`)에서만 컨테이너를 돌린다. Docker Desktop 은
필요하지 않다. 새 설치는 Homebrew Docker CLI 와 Colima 를 준비하며, OpenMake 명령은 Desktop 기본 컨텍스트나
`DOCKER_HOST`·`DOCKER_CONTEXT` 환경변수에 기대지 않고 전용 Colima 소켓을 선택한다. Docker Desktop 은 기존 데이터 이전을 확인한 뒤 제거해도 된다.

| | |
|---|---|
| 최소 사양 | Apple Silicon · RAM 16GB |
| VM 크기 | 옵션 없이 설치하면 호스트에 맞춘다 — 메모리는 호스트의 절반(최대 8GB · 최소 2GB), CPU 는 코어 수(최대 4), 디스크 60GB. 직접 정하려면 처음 만들 때 `OMK_COLIMA_CPU`·`OMK_COLIMA_MEMORY`·`OMK_COLIMA_DISK` |
| 접속 | `DOCKER_HOST=unix://<COLIMA_HOME>/openmake/docker.sock` — 명시한 Colima 홈, 등록된 프로필 경로, `~/.colima` 순서로 고르고 `.env`·PM2·자동 기동에 같은 값을 전달한다. Desktop 컨텍스트는 사용하지 않는다 |
| 자동 시작 | LaunchAgent `com.openmake.colima` (로그인 시). 로그는 `~/.openmake/logs/colima.log` |
| 컨테이너 보기 | `omk env status <env>` 또는 `docker --context colima-openmake ps` (Docker Desktop 화면에는 나오지 않는다) |
| VM 크기 바꾸기 | `colima stop --profile openmake` → `colima start --profile openmake --activate=false --memory 12` |

Linux·WSL2 는 지금처럼 Docker Engine 을 쓴다.

**파일 공유의 1초 지연.** Colima(virtiofs)는 컨테이너가 방금 본 파일을 호스트가 덮어쓰면 약 1초 동안 예전 크기로 읽는다
(연속 20회 중 18회 오독 — 2026-09-29 실측). 그래서 Colima 를 쓰는 호스트에서는 앱이 workspace 파일을 **컨테이너 안에서** 쓰고
(`TASK_SANDBOX_WRITE_VIA_CONTAINER` — 접속처가 Colima 면 자동으로 켜진다), 쓰고 곧바로 실행하는 임시 파일은 호출마다 새 이름으로 만든다.
workspace 를 밖에서 직접 고치는 도구를 붙일 때는 같은 점을 고려한다.

로컬 개발도 같다 — `omk dev setup` 이 런타임 이미지를 빌드하면서 `TASK_SANDBOX_ROOT` 를 `~/.openmake/local/task-workspaces` 로 둔다.
`--no-runtime-images` 로 준비한 뒤 샌드박스를 직접 켤 때는 `.env` 의 `TASK_SANDBOX_ROOT` 를 홈 아래 경로로 둔다 —
Colima 는 홈 디렉터리만 VM 에 공유해, 기본값(`/tmp/…`)은 컨테이너에서 보이지 않는다.

### Docker Desktop 에서 이전

macOS 명령은 기본 Docker 컨텍스트와 무관하게 OpenMake 전용 Colima 프로필을 사용한다.
`COLIMA_HOME` 을 명시하면 그 경로를 사용하며, 미설정 시 등록된 `colima-openmake` 컨텍스트의
소켓 경로를 확인하고, 신규 설치는 `~/.colima` 를 사용한다. 외장 디스크 경로도 설치기·PM2·자동 기동·백업에 함께 전달된다.

설치기는 기존 PostgreSQL 컨테이너·Compose 데이터 볼륨을 **메타데이터로만** 검사한다.
이미 해당 인스턴스의 Colima 컨테이너가 있으면 보존하고, Docker Desktop 에만 OpenMake 데이터가 있거나
기존 설치의 원본을 확인할 수 없으면 새 빈 DB 를 만들지 않고 설치를 중단한다.
설치 중 DB 볼륨을 자동 복사하거나 별도 PostgreSQL/Redis 검증 서버를 띄우지 않는다.

기존 데이터는 먼저 원본·암호화 키·bind mount/볼륨 구성을 백업하고 서비스를 정상 종료한 뒤,
DB 논리 백업·복원 등으로 이전한다. 외부 캐시·메일·아티팩트 경로도 실제 사용 경로와 대조해야 한다.
복원한 DB 의 테이블·서비스 응답과 앱의 로그인·채팅·공유 뷰어를 확인한 뒤 설치를 다시 실행한다.
원본 Docker Desktop 컨테이너·볼륨은 검증이 끝날 때까지 보존한다.

Docker Desktop 을 지워도 CLI 가 남도록 설치기는 Homebrew 의 `docker`, `docker-compose`, `docker-buildx` 를 준비한다.
Linux·WSL 의 Docker Engine 설정은 변경하지 않는다.

### 호스트 정리 — `mac-host-repair.sh`

이미 운영 중인 Mac 은 앱 업그레이드 없이 같은 명령으로 Desktop 의존을 걷어낸다. 설치기(`ensure_docker`)도 이 명령의 `--apply` 를 부른다.
OpenMake 를 설치한 사용자로 실행한다 (root·sudo 를 쓰지 않는다).

```bash
bash scripts/setup/mac-host-repair.sh --check   # 읽기만 — 바꿀 항목·근거(node·docker 경로, Docker 환경변수)를 보여 준다
bash scripts/setup/mac-host-repair.sh --apply   # 명시적으로 적용
```

| 대상 | 동작 |
|---|---|
| `config.json` (`DOCKER_CONFIG` 존중) | 실제로 Desktop 헬퍼를 쓰는 레지스트리만 키체인(`osxkeychain`)으로 복사·검증한 뒤 바꾼다. 다른 헬퍼를 지정한 레지스트리는 그대로. 키체인에 다른 값이 있거나 조회가 실패(잠김 등)하면 아무것도 바꾸지 않고 멈춘다. 원본 Desktop 자격 증명은 지우지 않고, 바꾸기 전 설정은 본인만 읽는 백업으로 남긴다. Desktop 이 준 플러그인 디렉터리·링크·훅만 걷어낸다 |
| 키체인 헬퍼 | 이전에 필요한데 없을 때만 `brew install docker-credential-helper` (업그레이드 없음) |
| 새 터미널 PATH | `~/.local/share/openmake/docker-bin` (Homebrew `docker`·`docker-credential-osxkeychain` 링크만)을 앞에 둔다. `~/.zshrc`(있으면 `~/.bash_profile`)는 관리 블록 하나만 더한다. node·다른 도구·기본 컨텍스트·`DOCKER_HOST`·`DOCKER_CONTEXT`·`COLIMA_HOME` 은 바꾸지 않는다 — 같은 Mac 의 다른 Docker 작업(기본 `colima` 컨텍스트 등)을 보존한다 |
| LaunchAgent `com.openmake.colima` | 기존 Colima 위치(외장 디스크 포함)로 정의·등록을 맞춘다. 에이전트는 Node 기동 가드 사본(`~/.local/share/openmake/colima-boot-guard.cjs`, 정의보다 먼저 설치 — 실패하면 정의·등록을 바꾸지 않는다)을 이 호스트의 기존 node(Homebrew·mise 등, `.node-version` 과 같은 판의 실제 실행 파일)로 직접 실행한다 — 외장 볼륨 접근이 이미 승인된 node 가 책임 프로세스다(bash 부모 없음, 권한 변경 없음). 로그인 때 프로필(`<COLIMA_HOME>/openmake/colima.yaml`)이나 기존 Lima 인스턴스(`<COLIMA_HOME>/_lima/colima-openmake`)가 없으면 시작하지 않는다 — 빈 VM 을 만들지 않는다. 지난 부팅의 비정상 종료(예: `vz: CanRequestStop is not supported`)가 남긴 `ha.pid`·`vz.pid` 는 아래 조건에서만 보관 후 시작한다. 지난 릴리스의 인라인 가드(`/bin/sh -c …`)와 셸 가드(`/bin/bash …/colima-boot-guard.sh`)·예전 node 경로는 같은 플래그·`HOME`·로그로 바꾼다 (설치돼 있던 `.sh` 사본은 지우지 않는다). 로드된 정의(인자 순서·개수, 환경 전체, 로그)가 같으면 손대지 않는다. 예전 설치기 정의와, 알려진 예전 수동 정의(`colima start openmake --save-config=false` + 소유자 `HOME`)는 바꾼다 — `--save-config=false`·소유자 `HOME`·외장 `COLIMA_HOME`·기존 stdout/stderr 경로를 그대로 두고 저장소 확인과 `--activate=false` 만 더한다. 그 밖의 사용자 설정(다른 PATH 항목·환경·인자)은 수동 항목으로만 알린다. 새로 등록하면(RunAtLoad) 멈춰 있던 기존 프로필이 시작된다. GUI 세션이 없으면(SSH 전용) 등록을 보류로 알린다 |

하지 않는 일: 버전 변경·`brew upgrade`·재부팅·VM 생성·PM2 조작·Docker Desktop 엔진 정지·이미지/볼륨 삭제·root 파일 변경.
Colima 프로필 경로가 없으면(외장 디스크 미마운트 등) 새 VM 을 만들지 않고 멈춘다. 설치기도 기존 Colima 설치(이 설치의 `.env` 가 전용 Colima 소켓을 쓰거나, 등록된 `colima-openmake` 컨텍스트·외장 볼륨 경로)인데 프로필이 없으면 VM 을 만들지 않고 중단한다. 처음 설치와 Desktop 시절 설치의 첫 Colima VM 은 만든다.
시스템 bash 3.2 와 Homebrew bash 5(`patsub_replacement`) 모두에서 같은 plist 를 쓴다 (CI 의 macOS 잡이 두 셸로 시험한다).
`--apply` 는 한 단계라도 오류(자격 증명 충돌·잠긴 키체인·깨진 설정 등)면 그 자리에서 멈춰 PATH·launchd 를 바꾸지 않고, 설치기도 중단한다.
적용 전후를 실제 로그인 셸(`env -i <셸> -l -i`)로 비교한다 — node 실행 파일·버전과 `DOCKER_CONTEXT`·`DOCKER_HOST`·`COLIMA_HOME` 이 같고 docker 만 shim 이어야 한다.
Desktop 의 root 헬퍼(`com.docker.vmnetd` 등)는 보류 항목으로만 알린다 — Desktop 을 걷어낼 때 그 제거 도구로 지운다.
등록 확인은 재부팅 후 실제 기동의 증명이 아니다 — 그것은 재부팅해서만 확인된다.
종료 코드: `0` 남은 항목 없음 · `1` 바꿀(--check)·수동·보류 항목 남음 · `2` 오류·거부.

### PM2 부팅 복구 — `mac-pm2-boot.sh`

Docker 정리(`mac-host-repair.sh`)는 PM2 를 건드리지 않는다. 재부팅 후 앱 복구는 이 별도 명령으로 맞춘다. 설치기(`80-finish` 의 `setup_autostart`)도 이 명령의 `--apply` 를 부른다 (예전의 `sudo pm2 startup` 은 쓰지 않는다 — root 로 실행되면 사용자 세션이 아닌 곳에 등록되거나 아무 데도 등록되지 않았다).
OpenMake 를 설치한 사용자로, 쓰는 `node`·`pm2`·`PM2_HOME` 이 잡힌 셸에서 실행한다 (root·sudo 를 쓰지 않는다).

```bash
bash scripts/setup/mac-pm2-boot.sh --check               # 읽기만 — 근거(PM2_HOME·node·pm2·저장된 앱·기다릴 컨테이너)와 바꿀 항목
bash scripts/setup/mac-pm2-boot.sh --apply               # 명시적으로 적용
bash scripts/setup/mac-pm2-boot.sh --apply --no-docker   # Docker 없이(--skip-docker) 설치한 호스트 — DB/Redis 를 기다리지 않는다
```

| 대상 | 동작 |
|---|---|
| 저장된 앱 `$PM2_HOME/dump.pm2` | 있어야 하고 유효해야 하며(빈 목록·깨진 JSON 거부), 그 작업 폴더·실행 파일·절대 경로 인터프리터가 지금 있어야 한다. 아니면 아무것도 바꾸지 않는다. dump 는 쓰지 않는다(`pm2 save` 없음) — 적용 전 본인만 읽는 백업(`~/.openmake/backups/pm2`, 0600)만 남긴다 |
| 다른 PM2 부팅 등록 | 사용자·`/Library` LaunchAgents·LaunchDaemons 의 PM2 정의와 로드된 작업을 찾는다. 사용자 본인의 건강한 `pm2 startup` 에이전트(`pm2.<user>`, 같은 `PM2_HOME`, 로드됨)면 그대로 두고 끝낸다. 그 밖(root·시스템·다른 `PM2_HOME`·로드 안 된 파일·알 수 없는 작업, 둘 다 있는 이중 등록)은 거부한다 |
| 기다릴 DB/Redis | 전용 Colima 소켓(OpenMake 명령과 같은 선택 규칙)에서 지금 실행 중이고 재시작 정책이 `unless-stopped`·`always` 인 `openmake[-<env>]-postgres`·`-redis` 를 고른다 (직접 멈춘 컨테이너는 VM 과 함께 다시 뜨지 않으므로 기다리지 않는다). PostgreSQL·Redis 가 하나씩은 있어야 한다. 나중에 환경을 더하면 다시 `--apply` |
| 가드 `~/.local/share/openmake/pm2-boot-guard.sh` | 저장소 밖(내장 디스크)에 복사한다 — 저장소가 외장 디스크여도 로그인 때 실행된다 |
| LaunchAgent `com.openmake.pm2` | 소유자 `HOME`·`PM2_HOME`, 지금 `node`·`pm2` 경로를 그대로 쓴다. PATH 는 그 node 디렉터리 + 시스템 경로뿐, Docker 환경변수는 넣지 않는다. `RunAtLoad`, `KeepAlive` 없음. 로드된 정의가 같으면 손대지 않는다. GUI 세션이 없으면(SSH 전용) 정의만 두고 보류로 알린다 |

로그인 때 가드는 dump 경로·`pm2`·지정한 컨테이너(running, healthcheck 가 있으면 healthy)를 최대 15분 기다린 뒤(`OMK_PM2_BOOT_WAIT_SECONDS`) 부팅 직전 dump 를 `dump.pm2.last-boot`(0600)로 남기고 `pm2 resurrect` 한다. 그 뒤 dump 의 모든 앱이 PM2 목록에 있어야 성공이다.
VM·컨테이너를 만들거나 시작하지 않고(Colima 는 `com.openmake.colima` 가 띄운다), 빌드·마이그레이션·업데이트·환경 변경을 하지 않는다. 깨진 dump 로는 `pm2 resurrect` 를 부르지 않는다 (PM2 가 그 파일을 지운다).
실패는 `~/.openmake/logs/pm2-boot.log` 와 0 이 아닌 종료 코드로 남는다 (`launchctl print gui/$(id -u)/com.openmake.pm2` 의 last exit code): `75` 시간 안에 경로·DB 준비 안 됨 · `78` dump 없음·깨짐 · `1` 복구 후 빠진 앱.
등록하면 가드가 곧바로 한 번 돈다 — 이미 실행 중인 이름은 `pm2 resurrect` 가 건너뛴다.
`docker inspect` 는 호출마다 `OMK_PM2_BOOT_DOCKER_TIMEOUT`(기본 20초) 뒤 끊는다 — 응답 없는 Docker 가 기한을 무한히 늘리지 않는다.
가드는 로그인당 한 번만 돈다(`KeepAlive` 없음). 마지막 실행이 실패로 끝났으면 `--check` 는 오류(`2`)로 알리고, `--apply` 는 같은 정의의 우리 작업만 `launchctl kickstart` 로 다시 돌린다(보류 `1`, 결과는 로그). 실행 중이거나 성공했으면 손대지 않는다.
다른 PM2 등록 탐지는 파일 이름과 실제 정의(`plutil` 로 읽은 Program/ProgramArguments, 라벨 무관)로 한다.

설치기의 `pm2 save` 는 지금 실행 중인 앱이 있고, dump 에 저장된 앱이 모두 지금 목록에 있을 때만 한다 (먼저 0600 백업). 빈 목록이나 일부만 떠 있는 상태로는 dump 를 덮지 않고 할 일로 남긴다. 등록이 끝나지 않으면 성공으로 알리지 않는다.
종료 코드: `0` 남은 항목 없음 · `1` 바꿀(--check)·보류 항목 남음 · `2` 오류·거부. 재부팅 후 실제 복구는 재부팅해서만 확인된다.

### Colima 기동 가드 — 지난 부팅의 Lima pid 파일

재부팅 전에 VM 이 깨끗이 멈추지 않으면 Lima 가 `<COLIMA_HOME>/_lima/colima-openmake/vz.pid`·`ha.pid` 를 남긴다. 재부팅 뒤 그 번호를 무관한 프로세스가 쓰면 `colima start` 가 `vz driver is running but host agent is not` 로 멈춘다.
가드(`colima-boot-guard.cjs`)는 전용 프로필 `openmake` 만 다룬다 (기본 `colima` 등 다른 프로필·경로 인자는 잠금·상태도 만들지 않고 거부). 한 번에 하나만 돈다 — `/usr/bin/lockf` 가 내장 HOME 의 잠금(`~/.local/share/openmake/.locks`)을 쥔 채 같은 node 로 가드를 다시 실행한다 (다른 가드가 돌면 `75`). 정상 경로는 외장 볼륨에 아무것도 쓰지 않는다.
두 파일만, 이 인스턴스 디렉터리 안의 실행 사용자 소유 일반 파일(링크 아님, 경로에 링크 없음)이고 mtime·ctime 이 모두 `kern.boottime` 보다 앞설 때만 `<COLIMA_HOME>/.openmake-boot-guard/quarantine/…` 로 옮긴다 (치울 때만 만든다. 같은 볼륨 rename, 0600, `evidence.txt` 에 부팅 시각·장치·inode·mtimeMs·ctimeMs·크기·내용 해시).
파일 속 PID 는 판단에 쓰지 않고 신호를 보내지 않는다. 이번 부팅의 파일이 있거나 이 인스턴스의 host agent 가 보이면(`75`) 치우지 않는다. 두 파일의 모습(없음 포함)을 분류 전에 잡아 두고, 분류 뒤와 옮기기 직전마다 다시 봐서 하나라도 다르면(처음에 없던 짝 파일 포함) 치우지 않고 시작하지 않는다(`78`).
그 뒤 기존 프로필을 평소대로 `colima start --profile openmake [--save-config=false] --activate=false` 하고 그 종료 코드를 돌려준다. 강제 정지·VM/디스크/설정 변경은 하지 않는다. 처음 설치의 VM 생성은 설치기(`colima_start`)가 따로 한다.

### Colima 를 걷어낼 때

```bash
launchctl bootout gui/$(id -u)/com.openmake.colima; rm ~/Library/LaunchAgents/com.openmake.colima.plist
colima delete --profile openmake        # VM 안의 컨테이너·볼륨(DB)·이미지가 모두 사라진다 — 먼저 백업
```

LaunchAgent 를 먼저 지운다 — 남아 있으면 다음 로그인 때 빈 VM 을 다시 만든다.

## 런타임 이미지 — 에이전트 작업·아티팩트 내보내기·외부 MCP 격리

레포에는 Dockerfile(`infra/mcp-runtime` ~2.3GB(Chrome 포함), `infra/task-runtime` ~6GB)만 있고 이미지는 호스트에서 빌드해야 한다 —
없으면 에이전트 작업과 아티팩트 내보내기가 동작하지 않고, 외부 MCP 서버는 비격리로 돈다. `env install`·`env update` 가
**환경별 태그**(`openmake-mcp-runtime:<env>` · `openmake-task-runtime:<env>`, online 은 소스 기본값 `:latest`)로 빌드하고
`.env` 의 `MCP_SANDBOX_IMAGE`·`TASK_SANDBOX_IMAGE`·`ARTIFACT_EXEC_IMAGE`·`ARTIFACT_EXPORT_IMAGE` 를 적는다. 같은 호스트의
dev·staging 이 서로의 이미지를 덮어쓰지 않는다. `MCP_SANDBOX_ENABLED`·`TASK_SANDBOX_ENABLED`·`ARTIFACT_EXPORT_ENABLED` 는 값이 없을 때만 `true` 로 둔다.
**online 을 포함한 모든 환경에서 같다**(2026-09-21 결정 — 세 환경이 똑같이 돌아야 staging 의 확인이 online 에 통한다). 끄려면 그 환경의 `.env` 에 `false` 로 적는다 — omk 는 이미 있는 값을 건드리지 않는다.

egress 프록시 이미지(`infra/egress-proxy`, 작다)도 같이 빌드한다 — 태그는 `.env` 의 `TASK_SANDBOX_EGRESS_PROXY_IMAGE`(없으면 `openmake-egress-proxy:latest`)
그대로이고 `.env` 는 고치지 않는다. 프록시 컨테이너(`omk-egress-proxy`)가 옛 이미지로 떠 있으면 지운다 — 다음 브라우저 작업 때 API 가 새 이미지로 다시 띄운다.
프록시를 쓰는지는 `TASK_SANDBOX_EGRESS_PROXY_ENABLED`(기본 꺼짐)가 정한다.

첫 빌드는 수 분이다. 빼려면 `--no-runtime-images` (`.env` 의 `OMK_RUNTIME_IMAGES=off` 로 기억 — 다시 켜려면 그 줄을 지우고
`omk env update`). 빌드 실패는 설치를 멈추지 않는다. `omk env reset` 은 이미지를 **남긴다**(약 7GB 재빌드를 피하려고) — 지우려면 `--purge-images`(환경별 태그만, `:latest` 는 남긴다).

## DB 백업

기준은 레포의 [`scripts/backups/db-backup.sh`](../backups/db-backup.sh)(`pg_dump -Fc` · 보존기간 정리 · 무결성 확인)다. omk 는 "어느 환경의 것을 어디에"만 정한다.

```bash
omk env backup <env>                 # 지금 한 번 → ~/.openmake/backups/<env>/
omk env backup <env> --dry-run       # 무엇을 할지만 출력
omk env backup <env> --list
omk env backup <env> --schedule      # 매일 03:30 (PM2 cron 앱 omk-backup-<env>). 주기: --schedule '0 */6 * * *'
omk env backup <env> --off
```

- 백업은 **환경 디렉터리 밖**에 쌓인다 — `omk env reset <env>` 로 환경을 지워도 남는다. 다른 곳에 두려면 그 환경 `.env` 의 `BACKUP_DIR`. 보존 기간은 `BACKUP_RETENTION_DAYS`(14).
- **릴리스를 따르는 환경(online)은 `omk env update` 가 새 버전을 올리기 직전에 백업을 한 번 뜬다.** 백업이 실패하면 올리지 않는다(`--no-backup` 로 건너뜀).
- 스케줄 잡은 **그 환경에 설치된 omk**(`<env>/llm/scripts/env/omk.sh`)를 실행한다 — `backup` 명령이 없는 옛 버전의 환경에서는 먼저 `omk env update`.
- 복원은 그 환경 디렉터리에서 `./openmake_llm.sh db-restore <파일>`.

## 꼬였을 때 — 지우고 다시

```bash
omk env reset staging --reinstall            # 전부 지우고 같은 브랜치로 재설치
omk env reset staging --keep-env --reinstall # .env(LLM 키·API 키)는 백업했다가 복원
omk env reset staging --keep-data            # DB 볼륨은 남김 (.env 도 함께 보존 — 비밀번호·암호화 키가 데이터와 짝이다)
```

`reset` 은 **환경 이름만으로** 지울 대상을 계산한다 — `.env` 가 깨졌어도 동작한다.

| 지우는 것 | staging 예 |
|---|---|
| PM2 | `openmake-llm-staging` `openmake-next-staging` `openmake-discord-staging` `openmake-bench-staging` `openmake-litellm-staging` `omk-updater-staging` `omk-backup-staging` |
| docker | `openmake-staging-postgres` `openmake-staging-redis` `openmake-staging-searxng` + 볼륨 `openmake-staging_pgdata` `openmake-staging_redisdata` (`--keep-data` 면 볼륨은 남긴다) |
| 프록시 | `~/.openmake/caddy/caddy.d/staging.caddy` · `staging-https.caddy` (+ reload) |
| 디렉터리 | `~/.openmake/staging` (게이트웨이 `litellm/`·SearXNG 설정 포함) |

남기는 것: 런타임 이미지(`--purge-images` 로 지운다), DB 백업(`~/.openmake/backups/<env>`), 호스트 공용인 기본 모델 서버(`omk-llamacpp`)와 프록시(`omk-proxy`).
`--reinstall` 은 지우기 전의 브랜치로 다시 설치한다(릴리스를 따르던 환경은 최신 릴리스 태그로).

**소유권 가드** — 이름이 환경 이름에서 파생되기 때문에, omk 밖의 설치본이 같은 인스턴스 이름을 쓰고 있으면 위험하다. 예를 들어 예전 방식(`./install.sh --instance staging` → `~/.openmake/chat-staging`)으로 설치한 호스트에서 `omk env reset staging` 은 **그 설치본의 DB 볼륨**을 지우게 된다. 그래서 `install`·`reset` 은 컨테이너의 compose 라벨과 PM2 앱의 cwd 로 주인을 확인하고, `~/.openmake/<env>/` 밖의 것이면 거부한다. 기존 설치본을 omk 로 옮기려면 그 디렉터리에서 `./openmake_llm.sh db-dump` → `./uninstall.sh` → `omk env install <env>` → `db-restore` 순서로 한다. 가드를 끄는 것은 `OMK_FORCE_FOREIGN=1` 뿐이다.

손으로 하려면 위 표 그대로 `pm2 delete …` → `docker --context colima-openmake rm -f …` → `docker --context colima-openmake volume rm …` → `rm -rf ~/.openmake/staging`. 전역 도구(Node·Docker CLI·PM2·Caddy)는 다른 환경이 쓰므로 건드리지 않는다.

## 로컬 개발 — `omk dev` (작업 클론 · 핫 리로드)

작업 클론 안에서 쓴다. `openmake_bench` 가 옆 디렉터리(`../openmake_bench`)에 있으면 같이 띄운다 (`OMK_DEV_LLM` / `OMK_DEV_BENCH` 로 지정 가능).

```bash
git clone https://github.com/openmake/openmake_llm.git && git clone https://github.com/openmake/openmake_bench.git
cd openmake_llm && git checkout -b feature/<주제>

scripts/env/omk.sh dev setup          # 최초 1회: 툴체인·.env(OMK_INSTANCE=local)·의존성·DB·마이그레이션·SearXNG·런타임 이미지·게이트웨이·기본 모델
scripts/env/omk.sh dev up             # 전부: DB/Redis/SearXNG/게이트웨이 + api + web (+ bench 클론이 있으면 bench) — Ctrl+C 로 종료
scripts/env/omk.sh dev up api         # 개별: deps | api | web | bench
scripts/env/omk.sh dev up --tailscale     # 다른 기기에서 보기 (또는 --host <이름|IP> 를 여러 번)
scripts/env/omk.sh dev sync           # 로컬 dev 를 origin/dev 로 fast-forward 만 (dev up 이 먼저 한다)
scripts/env/omk.sh dev status
scripts/env/omk.sh dev down           # DB/Redis/SearXNG/게이트웨이 정지 (데이터 유지 · 기본 모델 서버는 남긴다)
scripts/env/omk.sh dev reset          # 컨테이너·볼륨 삭제 (소스·.env 유지). --keep-data 면 볼륨은 남긴다
```

`dev setup` 은 앱 빌드와 앱의 PM2 기동을 하지 않는다(`install.sh --minimal --skip-build --no-start`) — 워크스페이스 패키지(`packages/*/dist`)만 빌드한다.
`.env` 나 `node_modules` 가 없으면 `dev up` 이 `dev setup` 을 먼저 돌린다.
`dev up` 은 기동 전에 의존성·워크스페이스 패키지를 맞춘다 — 마지막으로 설치한 `package-lock.json`·빌드한 `packages/` 의 해시를
`node_modules/.omk-installed-lock`·`.omk-built-packages` 에 남기고(설치·빌드가 성공한 뒤, `dev setup` 도 남긴다), 지금과 다르거나 표식이 없으면
`npm install`·`build:packages` 를 다시 돌린다. 동기화·손으로 한 `git pull`·브랜치 전환·실패 뒤 재실행을 모두 잡는다(표식이 없는 클론은 첫 실행에 한 번 돈다).
`package-lock.json` 에 커밋하지 않은 변경이 있으면 그 변경을 지우지 않게 설치를 건너뛰고 경로와 정리 방법을 알린다.

`dev up` 은 시작할 때 `dev sync` 를 먼저 한다 — 로컬 `dev` 가 origin/dev 보다 뒤처져 있으면 fast-forward 로만 따라간다(작업은 feature/* 에서 하므로 그걸로 충분하다).
`dev` 가 체크아웃돼 있고 추적 파일에 변경 사항이 있거나, 로컬 `dev` 에 원격에 없는 커밋이 있으면 건드리지 않고 경고만 낸다(reset·rebase 는 하지 않는다). 원격을 못 읽어도 `dev up` 은 그대로 이어지고, 끄려면 `--no-sync`.

**설치 직후 바로 채팅이 된다.** 검색·런타임 이미지·게이트웨이·기본 모델은 `omk env install` 과 같은 함수(`stack_ensure`)로 준비하고 옵션의 뜻도 같다 —
`--no-searxng` · `--no-runtime-images`(약 7GB 빌드를 뺀다) · `--no-litellm` · `--no-default-model` · `--llm-base-url U --llm-model M`(예: 이미 있는 Ollama).
로컬 개발이 환경과 다른 것은 셋뿐이다: 앱을 빌드하지 않고, 앱을 PM2 에 올리지 않고, `.env` 의 `NODE_ENV` 가 `development` 다
(`gen-env.mjs` 의 기본값 `production` 을 바꾼다. `test`·`staging` 처럼 직접 고른 값은 그대로 둔다).

| 같이 쓰는 것 (호스트에 하나) | 따로 두는 것 (`local`) |
|---|---|
| Docker 엔진 — macOS 는 Colima VM `openmake` | PostgreSQL·Redis (`openmake-local-*`) — 브랜치의 마이그레이션이 환경의 DB 를 바꾸지 않게 |
| 기본 모델 서버 — PM2 `omk-llamacpp`, 모델 1.8GB 는 한 번만 받는다 | 게이트웨이 — PM2 `openmake-litellm-local`, `~/.openmake/local/litellm`. 환경이 설치돼 있지 않아도 채팅이 된다 |
| 런타임 이미지의 레이어(Dockerfile 이 같으면 캐시 재사용) | 런타임 이미지의 태그(`:local`) · SearXNG · 작업 공간(`~/.openmake/local/task-workspaces`) |

- `.env` 의 `LLM_BASE_URL` 을 **직접 넣어 둔 작업 클론은 건드리지 않는다.** omk 가 바꾸는 것은 비어 있거나, 자리표시자(`http://localhost:4000` 인데 그 포트에 아무것도 없음)이거나,
  omk 가 넣은 게이트웨이 주소일 때뿐이다. 직접 넣은 주소를 게이트웨이 뒤로 옮기려면 `--llm-base-url … --llm-model …` 을 준다.
- 게이트웨이와 기본 모델 서버는 PM2 로 뜬다 — `dev up` 의 Ctrl+C 뒤에도 남고, 재부팅 등으로 내려가 있으면 `dev up` 이 다시 띄운다.
- 작업 클론이 여럿이면 게이트웨이 하나(`local`)를 같이 쓴다. 게이트웨이의 config 는 마지막으로 `dev setup` 을 돌린 클론의 것이다.
- 옛 인스턴스 이름(`dev`)의 작업 클론에는 게이트웨이·기본 모델·런타임 이미지를 준비하지 않는다(환경 dev 의 것과 자리가 겹친다) — `omk dev reset` 으로 이름을 옮긴 뒤 다시 돌린다.

**다른 기기에서 보기.** 웹은 채팅 소켓을 "접속한 호스트명:API 포트"로 붙이고, 서버는 Origin 이 `CORS_ORIGINS` 와 정확히 일치할 때만 받는다(REST·WS 공통). 그래서 접속에 쓸 호스트를 알려줘야 한다 — `--tailscale` 은 `tailscale status` 에서 MagicDNS 짧은 이름·FQDN·IPv4 를 읽고, `--host` 는 직접 준다. omk 는 그 호스트를 세 곳에 넣는다: API 의 `CORS_ORIGINS`(호스트별 웹·API origin), Next dev 의 `allowedDevOrigins`(모르면 HMR 이 막혀 hydration 이 죽는다), bench vite 의 `allowedHosts`. 목록은 `.env` 의 `OMK_DEV_HOSTS` 에 기억되어 다음 `dev up` 부터는 옵션 없이도 유지된다. 허용하지 않은 호스트·Origin 은 계속 거부된다. 네이티브 앱(iOS 시뮬레이터 등)은 웹 포트가 아닌 API 포트에 직접 붙어 `http://localhost:<API 포트>`·`http://127.0.0.1:<API 포트>` origin 이 필요한데, `dev up` 이 호스트 옵션과 무관하게 이 둘을 `CORS_ORIGINS` 에 자동으로 더한다.

로컬 개발의 앱은 PM2 를 쓰지 않는다 — `npm run dev:api`(`ts-node`)·`next dev`·bench 의 `vite` 가 `concurrently` 아래 포그라운드에서 돈다.
웹과 bench 화면은 고치면 바로 반영되고, **API 는 감시 재시작이 없어** 고친 뒤 `dev up` 을 다시 띄운다. 인스턴스 이름은 **`local`**(컨테이너 `openmake-local-*`)이라
같은 호스트의 **환경 `dev`**(`~/.openmake/dev` — 빌드된 배포본으로 브랜치를 확인하는 곳)·staging·online 과 컨테이너·볼륨 이름이 겹치지 않는다.
포트는 설치할 때 열려 있던 것만 피한다([환경 규칙](#환경-규칙)).
둘은 용도가 다르다: `omk dev up` 은 로컬 장비에서 고치면서 바로 보는 핫 리로드, 환경 dev 는 개발 서버에서 "실제로 설치해도 도는가".
예전에 `dev` 이름으로 준비한 작업 클론은 그대로 동작하지만 환경 dev 와 겹친다 — `omk dev reset` 이 이름을 `local` 로 옮겨 준다(그 뒤 `omk dev setup`).

흐름: 클론 → 개발 → 주제별 `feature/*` 브랜치 → 테스트(`npm test`, `npm run lint`, `bash scripts/env/omk.test.sh`) → 원격 `feature/*` push → 브랜치 `dev` 에 합친다 → 환경 dev 에서 확인([개발에서 배포까지](#개발에서-배포까지--환경별로-할-것--하지-말-것)).

## 프록시와 도메인

Caddy 는 시스템 서비스가 아니라 **PM2 앱 `omk-proxy`** 로 돈다 (호스트당 1개, macOS·Linux·WSL2 동일). 설정은 `~/.openmake/caddy/Caddyfile` 이 `caddy.d/*.caddy` 를 import 하고, 환경마다 `scripts/caddy/instance.caddy.tmpl` 을 그 환경의 `.env` 값으로 렌더링한 블록 하나를 갖는다. `caddy` 가 PATH 에 없으면 공식 릴리스를 `~/.openmake/bin/caddy` 로 받는다.

도메인은 스크립트 어디에도 없다 — `--public-url` 로 받아 llm `.env`(`OMK_APP_URL`·`CORS_ORIGINS`·secure cookie)에 반영한다. staging 은 `--tailscale` 로 허용한 Tailscale 호스트명과 프록시 포트로 직접 접속한다. online 외부 공개의 Cloudflare Tunnel 예시는 [`scripts/cloudflared/config.yml.example`](../cloudflared/config.yml.example) 에 있다.

bench 는 프록시 뒤에 두지 않고 자기 포트(`OMKB_PORT`)로 직접 공개한다. llm 의 로그인 쿠키가 host-only 라서 채팅과 bench 가 서로 다른 호스트명일 때 로그인이 공유되지 않는다 — Tailscale 직결에서는 같은 호스트명에 각 포트를 사용하면 SSO 가 동작한다.

이 방식으로 관리되는 인스턴스는 `.env` 에 `OMK_PROXY_DIR` 이 있고, `openmake_llm.sh deploy` 는 이를 보고 예전의 호스트 Caddyfile 복사(`/opt/homebrew/etc/Caddyfile`)를 건너뛴다.

## 기존 운영본을 online 으로 옮기기 (1회)

기존 운영본은 이미 "기본 인스턴스"다 — 이름·포트·볼륨(`openmake_pgdata`)이 online 과 같다. 옮기는 것은 **경로**뿐이다.

```bash
cd <기존 설치 경로> && ./openmake_llm.sh stop         # PM2 앱·컨테이너 정지 (볼륨은 남는다)
brew services stop caddy 2>/dev/null || true          # 시스템 Caddy 를 쓰고 있었다면 — omk-proxy 와 admin 포트가 겹친다
cp <기존 설치 경로>/.env /tmp/online.env

omk env install online --public-url https://chat.example.com
cp /tmp/online.env ~/.openmake/online/llm/.env && omk env start online   # 기존 시크릿·LLM 설정 승계
omk env status online
```

같은 이름의 docker 볼륨을 다시 붙이므로 DB 는 그대로다. 호스트를 옮기는 경우에는 `./openmake_llm.sh db-dump` → 새 호스트에서 `db-restore`. 롤백은 새 PM2 앱을 멈추고 기존 경로에서 `./openmake_llm.sh start`.

## 환경변수 (omk)

| 변수 | 기본값 | 용도 |
|---|---|---|
| `OMK_ROOT` | `~/.openmake` | 모든 환경의 루트 |
| `OMK_REPO_URL` / `OMKB_REPO_URL` | GitHub 공식 리포 | 포크에서 설치할 때 |
| `OMK_AUTOUPDATE_CRON` | `*/10 * * * *` | 자동 갱신 주기 |
| `OMK_BACKUP_CRON` | `30 3 * * *` | `omk env backup --schedule` 의 기본 주기 |
| `OMK_SMOKE_TIMEOUT` / `OMK_GITHUB_API` | `120` / `https://api.github.com` | 스모크 요청 하나의 제한 시간(초) · 결과 표지를 올릴 API |
| `OMK_DISPATCH_TOKEN` (`.env`) | 없음 | staging approve 뒤 `release-verified` 워크플로를 깨우는 토큰, 저장소 Actions 쓰기 권한만 |
| `OMK_SMOKE_READY_WAIT` | `60` | 스모크의 `/ready` 가 200 이 될 때까지 기다리는 최대 시간(초) — 재기동 직후 LLM 노드 첫 확인 |
| `OMK_CADDY_VERSION` | `2.11.9` | omk 가 직접 받는 caddy 판. PATH 에 brew 등의 caddy 가 있으면 그것을 쓴다 — macOS 설치(`install_mac.sh`)는 brew 로 caddy 를 깔므로 판은 brew 가 정하고 이 고정값은 적용되지 않는다. 기본값은 매주 갱신 PR 이 올린다 |
| `OMK_CADDY_ADMIN` | `localhost:2019` | caddy admin 주소 |
| `OMKB_PORT_BASE` / `OMK_PROXY_PORT_BASE` / `OMK_LITELLM_PORT_BASE` | `9400` / `33000` / `13401` | bench·프록시·LiteLLM 빈 포트 탐색 시작점 |
| `OMK_SEARXNG_PORT_BASE` / `OMK_LLAMACPP_PORT_BASE` | `8888` / `18080` | SearXNG·기본 모델 서버 빈 포트 탐색 시작점 |
| `OMK_SEARXNG_IMAGE` | `searxng/searxng:latest` | SearXNG 이미지 |
| `OMK_NET_PROBE_URLS` / `OMK_SEARCH_PROBE_QUERY` | DDG·Bing·Wikipedia / `wikipedia` | 외부 연결 점검 대상(하나라도 열리면 온라인) · 검색 동작 확인용 질의 |
| `OMK_LITELLM_VERSION` | `1.115.1` | LiteLLM 고정 버전 — 설치·update 가 이 버전으로 맞춘다 |
| `OMK_LITELLM_SPEC` | `litellm[proxy]==$OMK_LITELLM_VERSION` | LiteLLM pip 설치 대상 — `==X.Y.Z` 가 없으면 버전을 맞추지 않는다 |
| `OMK_LLAMACPP_TAG` | `b10964` | 기본 모델 서버(llama.cpp) 릴리스 태그 |
| `OMK_DEFAULT_MODEL_HF` / `_NAME` / `_CTX` | `Qwen/Qwen3-1.7B-GGUF:Q8_0` / `qwen3-1.7b` / `16384` | 기본 모델 — 준 값은 `~/.openmake/llamacpp/model.conf` 에 기억된다 |
| `OMK_DGX_MODEL` | vLLM 에서 감지 → 기억된 값 → `qwen3.8-flash-next` | `--dgx-host` 일 때 DGX 채팅 모델의 정식 이름 — 앱 기본 모델과 게이트웨이 정식 항목. 준 값은 환경의 `litellm.env` 에 기억된다([모델 바꾸기](#dgx-채팅-모델-바꾸기--정식-이름--옛-이름-호환)) |
| `OMK_DEV_LLM` / `OMK_DEV_BENCH` | 자동 탐지 | dev 작업 클론 위치 |
| `OMK_LOG` | 켜짐 | 설치·갱신·리셋(`env install`·`env update`·`env reset`·`dev setup`·`dev reset`)의 출력을 `~/.openmake/logs/omk/<시각>-<명령>[-<환경>].log` 에도 남긴다. 끄려면 `off` |
| `OMK_VERIFY_PUSH_URL` | `origin` | `omk env verify` 가 확인 기록을 push 할 원격 |
| `OMK_RESTORE_ENV_FROM` | — | `reset --keep-env` 가 남긴 `.env` 백업 디렉터리 — 설치 전에 되돌린다 |
| `OMK_FORCE_FOREIGN` | — | `1` 이면 소유권 가드를 끈다 |

도메인·호스트 경로·키는 스크립트에 없다. 스크립트에 고정된 값은 이름과 규약뿐이다: 두 리포의 기본 URL, 기본 인스턴스로 매핑되는 환경 이름(`online`),
로컬 개발의 인스턴스 이름(`local`), PM2 앱 이름(`omk-proxy`·`omk-llamacpp`), 확인 기록의 ref 경로(`refs/omk/verified`), DGX vLLM 포트(8002·8003·8005),
내부망 HTTPS 포트(443), artifact-viewer 포트(8088·8443), 그리고 GitHub API 가 막힌 환경에서만 쓰는 caddy 폴백 버전.
