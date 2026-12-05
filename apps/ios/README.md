# OpenMake iOS (축 3)

SwiftUI 네이티브 클라이언트. 계획: `docs/proposals/2026-08-16-ios-axis3-swiftui-mvp-plan.md`.

## 구조

| 경로 | 내용 |
|---|---|
| `OpenMakeApp.xcodeproj` | 앱 프로젝트 (Xcode 16+ synchronized-folder 포맷 — 파일 추가 시 pbxproj 수정 불필요) |
| `OpenMakeApp/` | 앱 소스 (App / Features / Core — feature 단위) |
| `Packages/OpenMakeKit/` | SPM 코어 — 생성 계약 코드 + 네트워킹/인증/디코딩 규약 |
| `Tools/` | 생성 전용 패키지 (swift-openapi-generator) — 앱 빌드와 격리 |
| `scripts/generate-openmakekit.sh` | 계약 → Swift 재생성 |

## 계약 코드 (커밋 방식)

`Packages/OpenMakeKit/Sources/OpenMakeKit/Generated/` 는 **커밋되는 생성 코드**다 — 수기 편집 금지.
SoT 는 `packages/api-contracts` (축 1). 계약이 바뀌면:

```bash
./apps/ios/scripts/generate-openmakekit.sh   # swift-openapi-generator + quicktype(npx)
```

## 필수 규약 (축 1 PoC 발견 — 위반 시 런타임 크래시/이벤트 유실)

- **REST 디코딩은 `OpenMakeJSON.decoder()` 만** — `format: date-time` 은 밀리초 ISO8601 커스텀 전략 필요 (기본 JSONDecoder 는 실패).
- **WS 수신은 `WsEventDecoder.decode()` 만** — 미지 이벤트 type 무시(forward-compat). 생성 enum 직접 디코딩 금지.

## 빌드/테스트

```bash
# Kit 단위 테스트 (macOS)
cd apps/ios/Packages/OpenMakeKit && swift test

# 앱 빌드 (시뮬레이터, 서명 불필요)
cd apps/ios && xcodebuild -project OpenMakeApp.xcodeproj -scheme OpenMakeApp \
  -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

### 서버 주소

앱이 붙을 서버는 실행 환경변수 `OPENMAKE_SERVER_URL` > 빌드 설정 `OPENMAKE_SERVER_URL`(→ `Info.plist` 의
`OpenMakeServerURL = $(OPENMAKE_SERVER_URL)`) > `http://localhost:52416` 순으로 정한다. 코드에 운영 주소를 두지 않으므로
배포 빌드는 빌드 설정으로 값을 준다. 비워 두면 localhost 로 붙는다. 실행 환경변수는 Xcode 에서 실행할 때만
들어가므로 TestFlight·App Store 빌드에는 빌드 설정 값만 쓰인다(TestFlight 스크립트는 아래 절처럼 이 값을 필수로 받는다).

```bash
# 빌드 명령에 직접
xcodebuild ... OPENMAKE_SERVER_URL=https://chat.example.com build
# 또는 Xcode: 타깃 > Build Settings > + User-Defined Setting 에 OPENMAKE_SERVER_URL 추가
# 개발 중 한 번만 바꿀 때: Scheme > Run > Arguments > Environment Variables 에 OPENMAKE_SERVER_URL
```

`xcconfig` 의 `//` 는 주석으로 읽히므로 그 파일에 적을 때는 `https:/$()/chat.example.com` 처럼 쓴다.

번들 ID `cc.openmake.chat` · 최소 iOS 17 · 서드파티 의존 0 (Apple 공식 swift-openapi-runtime 만).
app scheme 은 서버 `MOBILE_AUTH.APP_SCHEME`(기본 `openmake`) 와 일치해야 한다 (축 2).

## 알림

알림 권한, 로컬 완료 알림, APNs 토큰 등록 클라이언트와 서버 발송 경로가 포함되어 있다.
현재 개인 개발 팀 서명을 유지하기 위해 `Info.plist`의 `OpenMakeRemotePushEnabled` 기본값은 `false`다.

원격 푸시를 켤 때는 다음을 함께 적용한다.

1. Apple Developer Program의 App ID와 Xcode 타깃에서 Push Notifications capability를 활성화한다.
2. `Info.plist`의 `OpenMakeRemotePushEnabled`를 `true`로 바꾼다.
3. 서버에 `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY`를 설정한다.
4. `db/migrations/098_mobile_push_tokens.sql`을 배포 DB에 적용한다.

APNs 키가 비어 있으면 서버의 기존 Web Push는 그대로 동작하고 APNs 발송만 no-op이다.

## TestFlight (Step 8 — 로컬 수동, 서명 비밀은 CI 금지)

1회 선행: ① Apple Developer Program 계정으로 Xcode > Settings > Accounts 로그인
② App Store Connect 에 앱 등록 (번들 ID `cc.openmake.chat`) ③ Team ID 확인.

```bash
DEVELOPMENT_TEAM=<TEAMID> OPENMAKE_SERVER_URL=https://chat.example.com ./apps/ios/scripts/archive-testflight.sh
```

`OPENMAKE_SERVER_URL` 은 필수다(`https://` 로 시작). 저장소에는 서버 주소 기본값이 없어 비우면 TestFlight 빌드가
`localhost` 로 붙으므로, 스크립트는 값이 없으면 오류로 끝나고 받은 값을 `xcodebuild` 빌드 설정 인자로 넘긴다.
아카이브(Release, Automatic signing + `-allowProvisioningUpdates`) 뒤 아카이브의 `Info.plist` 에 그 주소가
들어갔는지 확인하고, 맞을 때만 `ExportOptions.plist(destination=upload)` 로 App Store Connect 에 직접 업로드한다.

빌드 번호는 `project.pbxproj` 의 값 그대로 올라가며(`ExportOptions.plist` 의 `manageAppVersionAndBuildNumber = false`),
같은 번호가 이미 있으면 업로드가 거절되니 올릴 때마다 `CURRENT_PROJECT_VERSION` 을 올린다.

저장소의 `project.pbxproj` 에는 팀 ID 를 두지 않는다(`DEVELOPMENT_TEAM = ""`). 실기기 Debug 실행은 Xcode
타깃 > Signing & Capabilities 에서 팀을 골라 쓰되 그 변경은 커밋하지 않고, TestFlight 는 위처럼
`DEVELOPMENT_TEAM=<TEAMID>` 환경변수로 준다.
