#!/usr/bin/env bash
# TestFlight 업로드 (축 3 Step 8) — 로컬 수동 실행 전용 (서명 비밀은 CI 에 두지 않는다)
#
# 선행 조건 (1회):
#   1. Apple Developer Program 가입 계정으로 Xcode > Settings > Accounts 로그인
#   2. App Store Connect 에서 앱 등록 (번들 ID: cc.openmake.chat)
#   3. Team ID 확인 (developer.apple.com > Membership)
#
# 실행:
#   DEVELOPMENT_TEAM=<TEAMID> OPENMAKE_SERVER_URL=https://<서버 주소> ./apps/ios/scripts/archive-testflight.sh
#
# OPENMAKE_SERVER_URL 은 앱이 붙을 서버다. 저장소(pbxproj·xcconfig)에는 운영 주소를 두지 않으므로 여기서 받아
# xcodebuild 빌드 설정 인자로 넘긴다(→ Info.plist OpenMakeServerURL = $(OPENMAKE_SERVER_URL)). 값이 비면 앱이
# http://localhost:52416 로 붙으므로 필수로 받고, 업로드 전에 아카이브의 Info.plist 에 들어갔는지 확인한다.
#
# -allowProvisioningUpdates 가 인증서/프로비저닝을 자동 생성·갱신한다 (Automatic signing).
set -euo pipefail

if [ -z "${DEVELOPMENT_TEAM:-}" ]; then
    echo "오류: DEVELOPMENT_TEAM 환경변수가 필요합니다 (Apple Developer Team ID)" >&2
    exit 1
fi

if [ -z "${OPENMAKE_SERVER_URL:-}" ]; then
    echo "오류: OPENMAKE_SERVER_URL 환경변수가 필요합니다 (앱이 붙을 서버 주소, 예: https://chat.example.com — 비면 앱이 localhost 로 붙습니다)" >&2
    exit 1
fi
case "$OPENMAKE_SERVER_URL" in
    https://?*) ;;
    *)
        echo "오류: OPENMAKE_SERVER_URL 은 https:// 로 시작해야 합니다 (받은 값: $OPENMAKE_SERVER_URL)" >&2
        exit 1
        ;;
esac

IOS_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ARCHIVE_PATH="$IOS_DIR/build/OpenMakeApp.xcarchive"
APP_INFO_PLIST="$ARCHIVE_PATH/Products/Applications/OpenMakeApp.app/Info.plist"

echo "[testflight] 1/3 아카이브 (Release, 기기용, 서버 $OPENMAKE_SERVER_URL)"
xcodebuild -project "$IOS_DIR/OpenMakeApp.xcodeproj" \
    -scheme OpenMakeApp \
    -configuration Release \
    -destination 'generic/platform=iOS' \
    -archivePath "$ARCHIVE_PATH" \
    DEVELOPMENT_TEAM="$DEVELOPMENT_TEAM" \
    OPENMAKE_SERVER_URL="$OPENMAKE_SERVER_URL" \
    -allowProvisioningUpdates \
    archive

echo "[testflight] 2/3 아카이브의 서버 주소 확인 (Info.plist OpenMakeServerURL)"
ARCHIVED_SERVER_URL="$(/usr/libexec/PlistBuddy -c 'Print :OpenMakeServerURL' "$APP_INFO_PLIST" 2>/dev/null || true)"
if [ "$ARCHIVED_SERVER_URL" != "$OPENMAKE_SERVER_URL" ]; then
    echo "오류: 아카이브의 OpenMakeServerURL 이 '$ARCHIVED_SERVER_URL' 입니다 (기대: $OPENMAKE_SERVER_URL) — 업로드하지 않습니다" >&2
    echo "      확인한 파일: $APP_INFO_PLIST" >&2
    exit 1
fi

echo "[testflight] 3/3 App Store Connect 업로드 (ExportOptions.plist destination=upload)"
xcodebuild -exportArchive \
    -archivePath "$ARCHIVE_PATH" \
    -exportOptionsPlist "$IOS_DIR/ExportOptions.plist" \
    -exportPath "$IOS_DIR/build/export" \
    -allowProvisioningUpdates

echo "[testflight] 완료 — App Store Connect > TestFlight 에서 처리 상태를 확인하세요"
