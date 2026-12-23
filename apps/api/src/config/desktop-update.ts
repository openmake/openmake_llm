/**
 * Desktop 앱 업데이트 배포 설정 (No-Hardcoding L1).
 *
 * 데스크톱 앱이 GET /api/desktop/latest 로 최신 버전을 확인하고
 * /api/desktop/download/:file 로 dmg 를 받는다. 산출물은 git 에 넣지 않고
 * 서버 디렉토리(DESKTOP_UPDATE_DIR)에 두며, scripts/publish-desktop.sh(macOS)·publish-desktop-windows.sh 가
 * 설치 파일 복사 + latest.json 의 자기 블록(버전·파일명·sha256, 서명이 있으면 size·signatures) 갱신을 담당한다 — 다른 블록은 남긴다.
 *
 * @module config/desktop-update
 */
import * as path from 'path';
import { resolveWebPort } from '@openmake/config';

export const DESKTOP_UPDATE = {
    /** dmg + latest.json 보관 디렉토리 */
    DIR: process.env.DESKTOP_UPDATE_DIR || path.join(process.cwd(), 'data', 'desktop-updates'),
    /** 다운로드 허용 파일명 패턴 — 경로 조작 차단. macOS 는 네이티브 컴패니언 dmg 만 (구 Electron dmg 거부, 2026-09-11) */
    FILE_PATTERN: /^OpenMake-Companion-[A-Za-z0-9.-]+\.dmg$/,
    /** Windows 설치 파일 이름 패턴(Companion P4) — `OpenMake-Companion-Setup-<버전>.exe` 만 */
    WINDOWS_FILE_PATTERN: /^OpenMake-Companion-Setup-[A-Za-z0-9.-]+\.exe$/,
    /** macOS 새 정체성(OpenMake Code) dmg 이름 패턴 — latest.json 의 macos 블록. scripts/publish-desktop.sh 와 글자 그대로 같다 */
    MACOS_FILE_PATTERN: /^OpenMake-Code-[A-Za-z0-9.-]+\.dmg$/,
    /** 업데이트 서명 하나(Ed25519 64바이트의 16진). scripts/desktop-signature.mjs 와 글자 그대로 같다 */
    SIGNATURE_PATTERN: /^[0-9a-fA-F]{128}$/,
} as const;

/**
 * PURE: 이 서버의 API 포트와 웹 포트 — 데스크톱 앱이 `GET /api/desktop/config` 로 물어, 사용자가 넣은 주소 하나에서
 * 연결 주소와 웹 주소를 정한다(@openmake/local-bridge-core 의 endpoints). 앱이 포트를 코드에 박아 두지 않게 하는 근거 값이다.
 * 웹 포트는 PM2/Next 기동과 같은 공통 규칙으로 읽는다.
 */
export function resolveDesktopPorts(apiPort: number, env: Record<string, string | undefined> = process.env): { apiPort: number; webPort: number } {
    return { apiPort, webPort: resolveWebPort(env.OMK_WEB_PORT, env.OMK_APP_URL) };
}
