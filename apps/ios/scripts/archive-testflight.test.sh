#!/usr/bin/env bash
# ok 의 조건 문자열은 작은따옴표로 넘겨 eval 할 때 펼친다.
# shellcheck disable=SC2016
# archive-testflight.sh 시험 —가짜 xcodebuild 로 임시 폴더에서만 돈다(실제 아카이브·서명·업로드 없음).
# 가짜 xcodebuild 는 받은 인자를 기록하고, archive 면 빌드 설정 인자 OPENMAKE_SERVER_URL=… 을 Info.plist 에
# 펼친 것처럼 아카이브를 만든다(FAKE_DROP_SETTING=1 이면 값이 안 들어간 빌드를 흉내 낸다).
# 스크립트가 PlistBuddy 로 아카이브를 확인하므로 macOS 에서만 돈다.
# 끝에서는 업로드 검증이 보는 앱 설정(pbxproj 의 화면 방향 선언 — iPad 네 방향·iPhone 세로, 수출 규정 선언,
# 개인정보 매니페스트의 사유·수집 데이터 종류)도 고정한다.
#   bash apps/ios/scripts/archive-testflight.test.sh
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ "$(uname -s)" != Darwin ]] || [[ ! -x /usr/libexec/PlistBuddy ]] || ! command -v plutil >/dev/null 2>&1; then
    echo "SKIP archive-testflight.test (macOS 전용)"; exit 0
fi
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

# 경로 따옴표 처리도 보도록 공백·특수문자가 든 폴더에 스크립트를 복사해 돌린다(IOS_DIR 은 스크립트 위치로 정해진다).
IOS="$TMP/ios dir & 'x'"; mkdir -p "$IOS/scripts"
cp "$HERE/archive-testflight.sh" "$IOS/scripts/"
cp "$HERE/../ExportOptions.plist" "$IOS/"
APP_PLIST="$IOS/build/OpenMakeApp.xcarchive/Products/Applications/OpenMakeApp.app/Info.plist"
BIN="$TMP/bin"; ST="$TMP/state"; mkdir -p "$BIN" "$ST"

# 가짜 xcodebuild — 호출마다 인자를 한 줄씩 $ST/calls 에 적고 끝에 '--' 를 남긴다.
cat > "$BIN/xcodebuild" <<'XCB'
#!/usr/bin/env bash
{ printf '%s\n' "$@"; echo --; } >> "$FAKE_ST/calls"
archive_path=""; server=""; prev=""; action=""
for a in "$@"; do
    [[ "$prev" == -archivePath ]] && archive_path="$a"
    case "$a" in
        OPENMAKE_SERVER_URL=*) server="${a#OPENMAKE_SERVER_URL=}" ;;
        archive) action=archive ;;
        -exportArchive) action=export ;;
    esac
    prev="$a"
done
if [[ "$action" == archive ]]; then
    [[ "${FAKE_DROP_SETTING:-}" == 1 ]] && server=""
    app="$archive_path/Products/Applications/OpenMakeApp.app"; mkdir -p "$app"
    plutil -create binary1 "$app/Info.plist"
    plutil -insert OpenMakeServerURL -string "$server" "$app/Info.plist"
fi
[[ "$action" == export ]] && : > "$FAKE_ST/uploaded"
exit 0
XCB
chmod +x "$BIN/xcodebuild"

PASS=0; FAIL=0
eq() { if [[ "$2" == "$3" ]]; then PASS=$((PASS+1)); else FAIL=$((FAIL+1)); printf 'FAIL %s\n  expected: %s\n  actual:   %s\n' "$1" "$3" "$2"; fi; }
ok() { if eval "$2"; then PASS=$((PASS+1)); else FAIL=$((FAIL+1)); printf 'FAIL %s  (%s)\n' "$1" "$2"; fi; }
OUT="$TMP/out"
run() { # $@=환경 할당(VAR=값) → 종료 코드 (출력은 $OUT)
    rm -rf "$IOS/build"; : > "$ST/calls"; rm -f "$ST/uploaded"
    env -u DEVELOPMENT_TEAM -u OPENMAKE_SERVER_URL -u FAKE_DROP_SETTING PATH="$BIN:$PATH" FAKE_ST="$ST" "$@" \
        bash "$IOS/scripts/archive-testflight.sh" > "$OUT" 2>&1
}
calls() { cat "$ST/calls"; }
URL="https://chat.example.com"

# 필수 입력이 없거나 틀리면 xcodebuild 를 부르지 않고 오류로 끝난다
run OPENMAKE_SERVER_URL="$URL"; rc=$?
ok "팀 ID 없음 → 실패" "[[ $rc -ne 0 ]]"
eq "팀 ID 없음 → xcodebuild 호출 없음" "$(calls)" ""

run DEVELOPMENT_TEAM=TEAMX; rc=$?
ok "서버 주소 없음 → 실패" "[[ $rc -ne 0 ]]"
ok "서버 주소 없음 → 변수 이름을 알린다" 'grep -q "OPENMAKE_SERVER_URL 환경변수가 필요" "$OUT"'
eq "서버 주소 없음 → xcodebuild 호출 없음" "$(calls)" ""

run DEVELOPMENT_TEAM=TEAMX OPENMAKE_SERVER_URL=; rc=$?
ok "서버 주소 빈 값 → 실패" "[[ $rc -ne 0 ]]"
eq "서버 주소 빈 값 → xcodebuild 호출 없음" "$(calls)" ""

for bad in "http://chat.example.com" "chat.example.com" "https://"; do
    run DEVELOPMENT_TEAM=TEAMX OPENMAKE_SERVER_URL="$bad"; rc=$?
    ok "주소 '$bad' → 실패" "[[ $rc -ne 0 ]]"
    ok "주소 '$bad' → https:// 요구를 알린다" 'grep -q "https:// 로 시작해야" "$OUT"'
    eq "주소 '$bad' → xcodebuild 호출 없음" "$(calls)" ""
done

# 정상: 주소를 빌드 설정 인자 하나로 넘기고, 아카이브에 들어간 것을 확인한 뒤 업로드한다
SPECIAL="https://chat.example.com/a b&c'd"
run DEVELOPMENT_TEAM=TEAMX OPENMAKE_SERVER_URL="$SPECIAL"; rc=$?
eq "정상 → 성공" "$rc" "0"
ok "정상 → archive 에 빌드 설정 인자로 그대로 넘긴다" 'calls | grep -qxF "OPENMAKE_SERVER_URL=$SPECIAL"'
ok "정상 → 팀 ID 도 넘긴다" 'calls | grep -qxF "DEVELOPMENT_TEAM=TEAMX"'
eq "정상 → 아카이브 Info.plist 의 주소" "$(/usr/libexec/PlistBuddy -c 'Print :OpenMakeServerURL' "$APP_PLIST")" "$SPECIAL"
ok "정상 → 업로드(exportArchive)까지 간다" '[[ -f "$ST/uploaded" ]]'
eq "정상 → xcodebuild 두 번(archive·export)" "$(calls | grep -c '^--$')" "2"
# 업로드에 넘긴 ExportOptions 는 빌드 번호를 바꾸지 않는다 — pbxproj 의 CURRENT_PROJECT_VERSION 그대로 올라간다
EXPORT_OPTS="$(calls | awk 'p { print; exit } $0 == "-exportOptionsPlist" { p = 1 }')"
eq "정상 → 업로드는 스크립트 옆 ExportOptions.plist 를 쓴다" "$EXPORT_OPTS" "$IOS/ExportOptions.plist"
eq "정상 → ExportOptions manageAppVersionAndBuildNumber=false" "$(/usr/libexec/PlistBuddy -c 'Print :manageAppVersionAndBuildNumber' "$EXPORT_OPTS" 2>&1)" "false"

# 빌드가 값을 넣지 못하면(아카이브 Info.plist 가 비면) 업로드하지 않는다
run DEVELOPMENT_TEAM=TEAMX OPENMAKE_SERVER_URL="$URL" FAKE_DROP_SETTING=1; rc=$?
ok "아카이브 주소 비어 있음 → 실패" "[[ $rc -ne 0 ]]"
ok "아카이브 주소 비어 있음 → 업로드 안 함" '[[ ! -f "$ST/uploaded" ]]'
ok "아카이브 주소 비어 있음 → 이유를 알린다" 'grep -q "업로드하지 않습니다" "$OUT"'
eq "아카이브 주소 비어 있음 → archive 한 번만" "$(calls | grep -c '^--$')" "1"

# 앱 설정 — 업로드 검증이 거절한 누락이 다시 생기지 않게 pbxproj 를 본다(CI 는 실제 아카이브를 만들지 않는다).
# iPhone·iPad 앱은 iPad 멀티태스킹 때문에 네 방향을 다 선언해야 한다("No orientations were specified … To support iPad
# multitasking"). Info.plist 는 GENERATE_INFOPLIST_FILE 로 INFOPLIST_KEY_… 빌드 설정에서 만들어지므로(→ UISupportedInterfaceOrientations~ipad)
# Info.plist 를 생성하는 설정(앱 타깃 Debug·Release)마다 iPad 키에 네 값이 다 있어야 한다.
PBX="$HERE/../OpenMakeApp.xcodeproj/project.pbxproj"
APP_CONFIGS="$(grep -cE '^[[:space:]]*GENERATE_INFOPLIST_FILE = YES;' "$PBX")"
IPAD_ORIENT="$(grep -E '^[[:space:]]*INFOPLIST_KEY_UISupportedInterfaceOrientations_iPad = ' "$PBX")"
eq "pbxproj → Info.plist 를 생성하는 앱 설정 Debug·Release" "$APP_CONFIGS" "2"
eq "pbxproj → 설정마다 iPad 방향 선언" "$(printf '%s\n' "$IPAD_ORIENT" | grep -c .)" "$APP_CONFIGS"
for o in Portrait PortraitUpsideDown LandscapeLeft LandscapeRight; do
    eq "pbxproj → iPad 방향 UIInterfaceOrientation$o (설정마다)" "$(printf '%s\n' "$IPAD_ORIENT" | grep -cE "[\" ]UIInterfaceOrientation${o}[\" ]")" "$APP_CONFIGS"
done
# iPhone 은 세로 고정이다(→ UISupportedInterfaceOrientations~iphone). 로그인·모델 비교 화면 등이 가로 레이아웃을
# 갖추지 않아 세로 하나만 선언한다 — 가로를 다시 열려면 그 화면들부터 가로에 맞춘다.
IPHONE_ORIENT="$(grep -E '^[[:space:]]*INFOPLIST_KEY_UISupportedInterfaceOrientations_iPhone = ' "$PBX")"
eq "pbxproj → 설정마다 iPhone 방향 선언" "$(printf '%s\n' "$IPHONE_ORIENT" | grep -c .)" "$APP_CONFIGS"
eq "pbxproj → iPhone 은 세로만(UIInterfaceOrientationPortrait 하나, 설정마다)" "$(printf '%s\n' "$IPHONE_ORIENT" | grep -cE '= "?UIInterfaceOrientationPortrait"?;$')" "$APP_CONFIGS"
# 수출 규정 — OS 가 제공하는 면제 암호화(HTTPS·Keychain)만 쓴다고 선언해 업로드마다 묻지 않게 한다
# (→ ITSAppUsesNonExemptEncryption = false). 암호화 코드를 새로 넣으면 이 선언이 여전히 맞는지 다시 판단한다.
eq "pbxproj → 수출 규정 ITSAppUsesNonExemptEncryption = NO (설정마다)" "$(grep -cE '^[[:space:]]*INFOPLIST_KEY_ITSAppUsesNonExemptEncryption = NO;' "$PBX")" "$APP_CONFIGS"
# 사유를 밝혀야 하는 API — 앱 코드가 UserDefaults(@AppStorage 포함)를 쓰면 개인정보 매니페스트에 사유가 있어야 한다
# (없으면 App Store Connect 가 올린 빌드를 처리 단계에서 받지 않는다, ITMS-91053).
if grep -rqE '@AppStorage|UserDefaults[.(]' --include='*.swift' "$HERE/../OpenMakeApp" "$HERE/../Packages/OpenMakeKit/Sources"; then
    # plutil 의 JSON 은 한 줄이라 두 grep 이 같은 문서에서 카테고리와 사유를 함께 찾는다
    ok "개인정보 매니페스트 → UserDefaults 사유 CA92.1" 'plutil -convert json -o - "$HERE/../OpenMakeApp/PrivacyInfo.xcprivacy" 2>/dev/null | grep -F "\"NSPrivacyAccessedAPICategoryUserDefaults\"" | grep -qF "\"CA92.1\""'
fi
# 수집 데이터 — 앱이 서버로 보내는 기능이 있으면 매니페스트에 그 종류가 있어야 한다(App Store Connect '앱 개인정보'
# 답변과 짝이다). 기능을 새로 붙이면(영상 첨부·원격 푸시 등) 매니페스트와 답변을 함께 고친다.
MANIFEST_JSON="$(plutil -convert json -o - "$HERE/../OpenMakeApp/PrivacyInfo.xcprivacy" 2>/dev/null)"
collects() { printf '%s' "$MANIFEST_JSON" | grep -qF "\"NSPrivacyCollectedDataType\":\"NSPrivacyCollectedDataType$1\""; }
app_uses() { grep -rqE "$1" --include='*.swift' "$HERE/../OpenMakeApp" "$HERE/../Packages/OpenMakeKit/Sources"; }
if app_uses 'func login\(email:'; then
    ok "개인정보 매니페스트 → 이메일 로그인 → 이메일 주소" 'collects EmailAddress'
    ok "개인정보 매니페스트 → 계정 로그인 → 사용자 ID" 'collects UserID'
fi
if app_uses 'WsChatRequest\('; then ok "개인정보 매니페스트 → 채팅 본문 → 그 밖의 사용자 콘텐츠" 'collects OtherUserContent'; fi
if app_uses 'PhotosPicker\(|UIImagePickerController\('; then ok "개인정보 매니페스트 → 사진 첨부 → 사진·영상" 'collects PhotosorVideos'; fi
# 위치 첨부는 위도·경도를 소수점 그대로 보낸다 — Apple 기준(소수 셋째 자리 이상) 정밀 위치
if app_uses 'CLLocationManager\('; then ok "개인정보 매니페스트 → 위치 첨부 → 정밀 위치" 'collects PreciseLocation'; fi
# NSPrivacyTracking=false 와 맞게, 추적에 쓰는 수집 항목이 없어야 한다
ok "개인정보 매니페스트 → 추적에 쓰는 수집 항목 없음" '[[ -n "$MANIFEST_JSON" ]] && ! printf "%s" "$MANIFEST_JSON" | grep -qF "\"NSPrivacyCollectedDataTypeTracking\":true"'

printf '\narchive-testflight.test: %d passed, %d failed (bash %s)\n' "$PASS" "$FAIL" "$BASH_VERSION"
[[ $FAIL -eq 0 ]]
