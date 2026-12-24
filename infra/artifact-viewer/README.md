# Artifact Viewer (C안 — 별도 오리진 엄격 CSP 뷰어)

publish 된 artifact 를 **self-contained HTML** 로 export → **별도 오리진 Docker nginx** 가
**strict CSP** 로 서빙. 외부요청 0(라이브러리 self-host), 인라인 실행 스크립트 0(데이터 아일랜드 +
벤더 bootstrap), 접근제어는 nginx `auth_request` → 백엔드 토큰 검증.

## 구성요소

| 파일 | 역할 |
|---|---|
| `docker-compose.yml` | 하드닝 nginx(`read_only`/`cap_drop`/`no-new-privileges`), `:8088` 노출, data 디렉토리 read-only 서빙 |
| `nginx.conf` | strict CSP 헤더(frame-ancestors 등) + `/a/<pubId>/` auth_request + `/vendor/` 공개. 서빙하는 주소는 `/a/<pubId>/`(`index.html`)와 `/vendor/` 뿐이다(`/favicon.ico` 는 빈 답) |
| `nginx-conf.test.mjs` | 인가를 묻는 경로와 파일을 찾는 경로가 같은지 등 `nginx.conf` 의 보안 규칙 (`npm run test:infra`) |
| `vendor/bootstrap.js` | 데이터 아일랜드 → 종류별 렌더 (svg/mermaid/chart/react/markdown/csv/code). 라이브러리 캐시 키 자리(`/*@vendor-v@*/`)는 fetch-vendor.sh 가 채운다 |
| `fetch-vendor.sh` | 라이브러리(mermaid/chart/react/babel/marked) + bootstrap 을 `data/vendor` 에 준비 — 라이브러리는 전부 판·sha256 고정, 이미 맞으면 받지 않음, `--check` 는 확인만. 디자인 시스템 런타임(`astryx-runtime.js`·`.css`)은 받지 않고 `infra/artifact-runtime/build.mjs` 로 저장소의 node_modules 에서 빌드한다(같으면 그대로) |
| `fetch-vendor.test.mjs` | 고정 목록이 bootstrap.js 가 부르는 파일과 같은지, 맞으면 받지 않는지, 실패 때 있던 파일을 두고 bootstrap.js 는 맞추는지, 캐시 키(`?v=`)가 남은 파일의 sha256 에서 나오는지 (`npm run test:infra`) |
| `viewer-markdown.test.mjs` | 고정한 marked 로 markdown 을 그려 `~~두 개~~` 만 취소선인지, marked 고정 판·sha256 이 devDependency 와 맞는지 확인 (`npm run test:infra`) |

페이지별 `script-src`(해시 / `'self'` / 핸들러가 있을 때 `'unsafe-hashes'` / react `'unsafe-eval'`)는 각 `index.html` 의 `<meta>` CSP 가
전담하므로 nginx 는 종류별 분기가 필요 없다.

## 백엔드 env (.env)

```bash
ARTIFACT_VIEWER_ENABLED=true
ARTIFACT_VIEWER_ORIGIN=http://localhost:8088          # 외부공개 시 전용 서브도메인 URL 로 교체
# ARTIFACT_VIEWER_DATA_DIR=/path/to/data            # 미설정 시 <repo>/data/artifact-viewer — compose·fetch-vendor.sh 도 같은 기본값
# ARTIFACT_VIEWER_PORT=8088                         # 뷰어 컨테이너의 호스트 포트 (compose 전용)
# ARTIFACT_VIEWER_BIND=127.0.0.1                    # 뷰어 포트의 호스트 바인딩 주소 (compose 전용) — 다른 장비가 http://<host>:8088 로 직접 열 때만 0.0.0.0
ARTIFACT_VIEWER_SIGNING_KEY=<운영 랜덤키>              # 미설정 시 JWT_SECRET 에서 파생한 별도 키 사용
# ARTIFACT_VIEWER_TOKEN_TTL_SEC=3600
```

## 기동 (ops — 직접 실행)

```bash
# 저장소 루트에서 실행한다. .env 에 사용자 지정 데이터 경로가 있으면
# vendor 준비에도 그 경로를 전달한다(.env 파일 자체를 source 하지 않는다).
# export ARTIFACT_VIEWER_DATA_DIR=/path/to/data

# 1) 라이브러리 + bootstrap 준비 (1회 / 업데이트 시 — 고정 판이 이미 있으면 받지 않는다)
bash infra/artifact-viewer/fetch-vendor.sh
# 확인만 (받지도 쓰지도 않는다 — 고정 판·저장소 bootstrap.js(캐시 키를 채운 것)와 다르면 exit 1)
bash infra/artifact-viewer/fetch-vendor.sh --check

# 2) nginx 뷰어 컨테이너 기동
docker --context colima-openmake compose --env-file .env -f infra/artifact-viewer/docker-compose.yml up -d  # macOS
# Linux/WSL: docker compose --env-file .env -f infra/artifact-viewer/docker-compose.yml up -d


# 3) 백엔드 .env 에 ARTIFACT_VIEWER_* 설정 후 재시작
#    (publish 시 self-contained HTML 이 data/a/<pubId>/index.html 로 export 됨)

# 확인
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:8088/vendor/bootstrap.js   # 200
```

`omk env update` 는 뷰어 환경에서 배포 뒤 1) 을 돌려 vendor 를 새 소스에 맞춘다 — 고정 판이 그대로면 받지 않고
(네트워크 없음) bootstrap.js 만 저장소(+ 캐시 키)와 맞춘다. 뷰어 환경은 API 가 `:52416`(기본 인스턴스)이고 `.env` 가 다음 중 하나다.

| `.env` | 뷰어 | vendor 폴더가 없으면 |
|---|---|---|
| `OMK_ARTIFACT_VIEWER=1` | `omk env install --artifact-viewer` 로 설치 | 만든다(설치와 같다) |
| `ARTIFACT_VIEWER_ENABLED=true` (위 키 없음) | 위 기동 절차로 omk 밖에서 띄움 | 만들지 않고 경고만 한다 |

데이터 경로는 백엔드와 같은 규칙(셸 env → `.env` 의 `ARTIFACT_VIEWER_DATA_DIR` → `<repo>/data/artifact-viewer`)으로
정한다. omk 밖에서 띄운 뷰어인데 경고가 나오면 컨테이너의 `/srv` 마운트 원본(아래)이 그 경로인지부터 본다 — 맞으면
경고에 나온 명령을 한 번 돌리면 그다음 update 부터 맞춘다. 받지 못하면 경고만 하고 갱신을 계속한다(그 라이브러리는
있던 파일이 남는다 — 경고에 나온 명령으로 다시 돌린다). 컨테이너는 데이터 디렉토리를 그대로 읽으므로 vendor 때문에
재기동할 일은 없다. omk 밖(직접 `git pull` 등)으로 올린 환경은 1) 을 직접 다시 실행한다.

컨테이너 설정(`docker-compose.yml` 의 nginx 이미지 등·`nginx.conf`)이 바뀌었을 때:

- `OMK_ARTIFACT_VIEWER=1`(omk 설치) — `omk env update` 가 다시 올린다. omk 는 두 파일의 cksum 을 컨테이너 라벨
  `omk.src` 로 남겨 두고(`OMK_VIEWER_SRC`) 지금 파일과 같으면 아무것도 하지 않는다. 다르면 새 설정을 새 이미지에서
  `nginx -t` 로 확인한 뒤에만 `compose up -d` 로 다시 만들고, 통과하지 못하면 떠 있는 컨테이너를 그대로 두고 경고한다.
  컨테이너가 omk 의 compose 프로젝트(`openmake-artifact-viewer`)가 아니면 손대지 않는다.
- omk 밖에서 띄운 뷰어 — update 는 컨테이너를 건드리지 않는다. 직접 다시 만든다(`nginx.conf` 는 파일 하나를 마운트해
  `up -d` 만으로는 바뀌지 않는다 — compose 가 바뀐 것을 모른다):
  `docker --context colima-openmake compose --env-file .env -f infra/artifact-viewer/docker-compose.yml up -d --force-recreate`

라이브러리는 `fetch-vendor.sh` 의 `*_VERSION`·`*_SHA256` 으로 고정한다. 올릴 때는 주소의 판과 sha256(npm 패키지 안
그 파일의 sha256 — jsDelivr 가 만들어 주는 `.min.js` 처럼 패키지에 없는 파일은 쓰지 않는다)을 함께 바꾸고
`npm run test:infra` 로 확인한다. marked 는 루트 `package.json` 의 `devDependencies.marked` 도 같은 판으로 바꾼다 — 16 부터 패키지
루트의 `marked.min.js` 가 없어 이미 압축된 `lib/marked.umd.js` 를 vendor 의 `marked.min.js` 이름으로 받는다(chart.js 와 같은 방식).
`viewer-markdown.test.mjs` 가 판·sha256·받는 경로를 그 파일과 맞춰 보고, 그 파일로 취소선·인용 링크·목록을 그려 본다.
Dependabot 은 marked 를 올리지 않는다 — 이 셋을 한 PR 에서 사람이 올린다.

`/vendor` 는 7일 캐시(`nginx.conf`)라 주소에 캐시 키(`?v=`)를 붙여 내용이 바뀌면 바로 새로 받게 한다. 손으로 올리는
번호는 없다.

- 라이브러리: `fetch-vendor.sh` 가 vendor 로 옮긴 `bootstrap.js` 의 `/*@vendor-v@*/` 자리에 `"파일":"sha256 앞 12자"` 를
  채운다 — vendor 에 실제로 남은 파일의 값이라, 판을 올려 새 파일을 받으면 키가 바뀌고 받지 못해 옛 파일이 남으면 옛
  키 그대로다(옛 내용이 새 키로 캐시되지 않는다). bootstrap.js 는 `/vendor/<파일>?v=<키>` 로 부른다.
- bootstrap.js: 백엔드(`artifact-viewer-service.ts`)가 게시할 때 **지금 서빙 중인** `<데이터>/vendor/bootstrap.js` 의
  sha256 앞 12자를 `?v=` 로 적는다. 그래서 bootstrap.js 를 고치거나 라이브러리 판을 올리면(위 키가 바뀌어 파일이
  바뀐다) 새로 게시하는 페이지는 바로 새 렌더러와 새 라이브러리를 받는다. vendor 가 없으면 `?v=` 없이 적는다.
- 디자인 시스템 런타임: `@astryxdesign/` 를 import 하는 react 게시 페이지만 `astryx-runtime.css`·`astryx-runtime.js` 를
  bootstrap.js 보다 먼저 싣는다(bootstrap.js 가 그 전역 `OMK_ARTIFACT_RUNTIME` 으로 그린다). 캐시 키는 bootstrap.js 처럼
  게시할 때 서빙 중인 파일의 sha256 앞 12자다. 판은 package-lock 이 고정하고, 디자인 시스템 판을 올리면 다음 배포의
  `fetch-vendor.sh` 가 새로 빌드해 바꿔 넣는다.
- **이미 게시된 페이지**: `index.html` 은 게시·재게시·(최신 노출이면) 새 버전 저장 때만 다시 만든다. 그 밖의 페이지는
  적힌 옛 주소(`bootstrap.js?v=7` 같은)로 지금의 bootstrap.js 를 받으므로, 그 주소를 이미 캐시한 브라우저에는 캐시가
  끝난 뒤(받은 때부터 최대 7일) 새 렌더러·새 라이브러리가 닿는다. 캐시하지 않은 브라우저는 바로 받는다.
  페이지에 적힌 보안 정책(`<meta>` CSP)도 게시한 때의 것이다 — 핸들러 허용 같은 정책 변경은 다시 게시해야 닿는다.

Docker 엔진을 옮긴 뒤에는 `docker inspect openmake-artifact-viewer` 의 `/srv`
마운트 원본이 백엔드의 `ARTIFACT_VIEWER_DATA_DIR` 과 같은지 확인한다. 미설정 시
백엔드 기본값은 `<repo>/data/artifact-viewer` 다. nginx 의 `/` 응답(의도적인 404)만으로
검증하지 말고, 기존 게시물의 **뷰어 열기**로 HTML·스크립트 렌더링과 접근 제어를 확인한다.
원본 게시 파일이 다른 경로에 남아 있다면 재게시하거나 복사하기 전에 마운트부터 대조한다.

## 외부 공개 (Cloudflare Tunnel)

앱(`chat.example.com`)과 **별도 서브도메인**(`artifacts.example.com`)으로 분리한다 —
cloudflared 터널 ingress 에 뷰어용 호스트네임을 하나 더 매핑해 컨테이너 :8088 로 보낸 뒤,
`ARTIFACT_VIEWER_ORIGIN` 을 그 URL 로 둔다. cloudflared 설정 파일과 DNS 레코드 작업은
git 에 두지 않는다(운영 호스트 로컬 보관).

```yaml
# cloudflared ingress (예시)
  - hostname: artifacts.example.com
    service: http://localhost:8088
```

> 같은 상위 도메인의 서브도메인(`chat.example.com` 과 `artifacts.example.com`)은 출처는 갈리지만 **쿠키 범위는
> 갈리지 않는다** — 서브도메인의 스크립트는 `Domain=example.com` 쿠키를 심어 앱의 세션 쿠키를 덮을 수 있다. 그래서 이
> 배치는 `nginx.conf` 가 `/a/` 문서에 보내는 `Content-Security-Policy: sandbox …`(allow-same-origin 없음)를 전제로 한다.
> 앞단(터널·프록시)에서 이 헤더를 지우거나 바꾸지 않는다. 뷰어를 다른 서버로 옮겨도 같은 헤더를 보내야 한다.

## 보안 모델 요약

- **별도 오리진 + 샌드박스**(nginx header `sandbox`): 문서가 불투명 출처로 열린다 — `document.cookie`·`localStorage`·
  `indexedDB` 접근이 `SecurityError` 로 막혀 앱 쿠키를 심거나 다른 게시물의 저장소를 읽지 못한다(채팅 화면 미리보기
  iframe 과 같은 조건). 새 창(`target="_blank"`)도 이 샌드박스를 물려받는다. `/vendor` 는 이 문서들이 교차 출처로
  받으므로 `Cross-Origin-Resource-Policy: cross-origin`·`Access-Control-Allow-Origin: *` 를 보낸다
- **strict CSP**(meta — 문서 맨 앞, 게시자의 내용보다 먼저): `default-src 'none'; connect-src 'none'; script-src 'self' <뷰어 주소> [+sha256 / +'unsafe-eval'(react)]; img-src 'self' <뷰어 주소> data:`.
  모든 종류에서 값이 같은 `connect-src`·`object-src`·`base-uri`·`form-action` 은 nginx header 로도 보낸다
- **인라인 핸들러**: html·svg 의 태그에 적힌 `onclick="…"` 은 게시할 때 그 글자의 sha256 과 `'unsafe-hashes'` 로 허용한다
  (`'unsafe-inline'` 은 열지 않는다). 스크립트가 `innerHTML` 로 만든 요소의 핸들러는 글자를 미리 알 수 없고 아티팩트가 담은
  데이터에서 왔을 수도 있어 막힌 채다 — 채팅 안 미리보기는 `'unsafe-inline'` 이라 동작하므로 두 곳이 다르다. 모델에는
  `addEventListener` 를 쓰라고 안내한다(`apps/api/src/prompts/artifact-guide.ts`)
- **frame-ancestors 'none'**(nginx header — `<meta>` 로는 무시된다): clickjacking 차단
- **no-transform**(nginx header `Cache-Control`): Cloudflare 가 게시 문서에 분석 스크립트를 끼워 넣지 않게 한다(넣어도 CSP 가
  막아 콘솔 오류만 남는다)
- **외부요청 0**: 라이브러리 self-host(`/vendor`), 이미지 data: URI
- **접근제어**: `link`=share_token, `authenticated/private`=백엔드 발급 HMAC 단기토큰 (nginx auth_request 검증)
