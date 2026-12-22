# @openmake/api-contracts

iOS 등 멀티클라이언트가 소비하는 **API 계약 산출물** 패키지. (아래 '축 1'·'축 3' 은 2026-08-16 iOS 도입 계획의 작업 단위다 — 축 1 = OpenAPI·WS 계약, 축 3 = SwiftUI 앱. 그 계획 문서는 저장소에 없다.)

| 산출물 | 내용 | Source of Truth |
|---|---|---|
| `openapi.v1.json` | REST 계약 (OpenAPI 3.0.3) | `apps/api/src/swagger/spec-core.ts` (+ `swagger/paths-*.ts`, `schemas-core.ts`) |
| `events/ws-chat.v1.schema.json` | WS 채팅 프로토콜 (JSON Schema draft-07) | `packages/shared-types` 의 `WsChatRequest`·`WsServerEvent` |

## 규칙

- **산출물 수기 편집 금지.** TS SoT 를 수정한 뒤 재생성한다:
  ```bash
  npm run contracts:export
  ```
- 재생성 결과는 **결정적**이어야 한다 — CI(`ci.yml` Gate 0: API Contract Drift)가 `contracts:export` 후 `git status --porcelain -- packages/api-contracts` 로 drift 를 검사한다. 새로 생긴(미추적) 산출물 파일도 drift 로 잡는다. 릴리스 게이트 `contracts-drift` 도 같은 명령이다 (축 1 Step 5).
- `info.version` 은 앱 릴리스 버전이 아닌 **계약 버전**이다. breaking change(필드 삭제·타입 변경·필수화 등)는 기존 v1 파일을 고치지 않고 `v2` 파일 추가로 반영한다 — 아래 사용 중단 항목 삭제만 예외다. enum 값 추가도 breaking-risk 로 취급 — 클라이언트는 미지 enum/이벤트를 무시-허용으로 디코딩해야 한다.
- **사용 중단 항목의 v1 삭제**: 사용 중단을 표시하고 현행 클라이언트가 쓰지 않음을 확인한 항목은 v1 에서 삭제할 수 있다 — 요청 필드는 보내지 않음을, 응답 필드·서버 이벤트는 읽지 않음을 확인한다. PR 본문에 확인 근거를 적는다(예: 클라이언트별 송신·수신 여부 — 웹·iOS·CLI·discord-bot·openmake/openmake_code 의 데스크톱 앱과 Rust CLI, 배포된 옛 iOS 빌드가 받는 영향, 서버가 옛 클라이언트가 보낸 값을 어떻게 다루는지).
  - **순서**: 사용 중단 표시(산출물 `"deprecated": true`)를 먼저 한 판 내보낸(릴리스) 뒤, 다음 PR 에서 지운다. 선례 #2141 — 2026-11-05 표시(H1-1) → 2026-12-01 삭제(요청 필드·응답 필드·서버 이벤트). #2224(`WsChatRequest.notebook`)는 산출물 표시 없이 설명문("구 필드 …")으로만 표시돼 있던 채 지운 선례로만 남긴다.
  - **표시 방법** — TS SoT 에 하고 `contracts:export` 로 산출물에 싣는다:
    - WS 필드(`shared-types`, 요청 필드와 이벤트 안의 필드): JSDoc 본문에 설명을 쓰고 태그는 `@deprecated` 만 단다. 태그 뒤에 글을 붙이면 산출물 값이 `true` 가 아니라 그 문자열이 된다.
    - WS 서버 이벤트 전체: `WsServerEvent` union 안에 바로 쓴 객체 타입에 단 JSDoc 은 산출물에 실리지 않는다(H1-1 이 진행 이벤트에 단 `// @deprecated` 줄 주석도 실리지 않았다). 그 이벤트를 이름 있는 타입으로 빼고 그 타입에 `@deprecated` 를 단다 — 산출물에 정의가 하나 늘어 iOS 생성 코드도 다시 만든다.
    - REST(swagger): 그 스키마 속성(또는 파라미터)에 `deprecated: true`.
  - 이 규칙을 기계적으로 검사하는 CI 는 없다 — CI Gate 0·iOS Gate 2·릴리스 게이트 `contracts-drift` 는 재생성 drift 만 본다. 확인은 PR 본문과 리뷰가 맡는다.
- `servers` 는 의도적으로 미포함 — 클라이언트(생성 SDK)가 serverURL 을 주입한다.

## 소비처

- Swift: `swift-openapi-generator`(REST) + `quicktype`(WS Codable) — 축 3 `OpenMakeKit` 에서 생성·커밋.
