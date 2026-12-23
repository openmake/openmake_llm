/**
 * Desktop(macOS) 컴패니언 업데이트 배포 — 버전 매니페스트 + dmg 다운로드.
 *
 * 미서명(ad-hoc) 배포라 Squirrel 자동업데이트를 못 쓰므로, 앱이 이 API 로
 * 최신 버전을 확인하고 dmg 를 받아 자체 교체한다(sha256 은 매니페스트로 검증).
 * 공개 라우트(앱 배포용) — 파일명 화이트리스트로 경로 조작을 차단한다.
 *
 * macOS 는 네이티브 앱만 배포한다(2026-09-11). 블록은 둘이다 — `native`(옛 정체성 OpenMake Companion)와
 * `macos`(새 정체성 OpenMake Code). 응답의 최상위(기본) 값은 종전대로 `native` 만 따른다 — 채널을 모르는 소비자도 컴패니언을 본다.
 * 블록은 자기 정체성의 파일명 패턴에 맞을 때만 싣는다 — 옛 업데이터가 새 앱 dmg 로 교체를 시도하지 않게 서버가 막는다.
 * 구 Electron 앱의 업데이터는 최상위 값을 읽는데, 컴패니언 버전(0.x)이 자기 버전(1.10.0)보다
 * 낮아 "최신" 으로만 판단한다. 설령 넘어서더라도 그 교체 스크립트는 dmg 안의 `OpenMake.app` 을
 * 찾지 못해 원래 앱을 다시 연다 — 덮어쓰지 않는다.
 *
 * GET /api/desktop/latest          → { version?, file?, sha256?, url?, native?: { 같은 값 }, macos?: {…}, windows?: { version, file, sha256, url } }
 *   macos 는 `OpenMake-Code-*.dmg` 가, windows 는 Windows 설치 파일(`OpenMake-Companion-Setup-*.exe`)이 게시돼 있을 때만 싣는다.
 *   세 블록이 모두 없으면 404. 서명해 게시한 블록에는 size·signatures 가 함께 실린다(앱이 묻어 둔 공개 키로 확인한다).
 * GET /api/desktop/download/:file  → 설치 파일 스트림 (세 패턴 중 하나에 맞는 파일명만)
 * GET /api/desktop/config          → { apiPort, webPort } — 앱이 사용자가 넣은 주소 하나에서 연결 주소·웹 주소를 정하는 근거
 *
 * @module routes/desktop-update
 */
import { Router, Request, Response } from 'express';
import type { DesktopLatestPayload, DesktopReleaseBlock } from '@openmake/shared-types';
import * as fs from 'fs';
import * as path from 'path';
import { DESKTOP_UPDATE, resolveDesktopPorts } from '../config/desktop-update';
import { getConfig } from '../config/env';
import { success, notFound, badRequest, error } from '../utils/api-response';
import { createLogger } from '../utils/logger';

const logger = createLogger('DesktopUpdate');
const router = Router();

interface ManifestBlock { version?: string; file?: string; sha256?: string; size?: unknown; signatures?: unknown }

/** PURE: 서명 값 — 크기가 양의 정수이고 서명이 모두 16진 128자일 때만 둘을 함께 싣는다. 하나라도 어긋나면 둘 다 뺀다. */
function signatureFields({ size, signatures }: ManifestBlock): Pick<DesktopReleaseBlock, 'size' | 'signatures'> {
    const isSignature = (s: unknown): s is string => typeof s === 'string' && DESKTOP_UPDATE.SIGNATURE_PATTERN.test(s);
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) return {};
    if (!Array.isArray(signatures) || signatures.length === 0 || !signatures.every(isSignature)) return {};
    return { size, signatures };
}

/** PURE: 매니페스트 블록 → 응답 블록. 버전·파일명이 없거나 파일명이 그 OS 의 패턴에 맞지 않으면 null. */
function toBlock(b: ManifestBlock | undefined, pattern: RegExp): DesktopReleaseBlock | null {
    if (!b?.version || !b.file || !pattern.test(b.file)) return null;
    return { version: b.version, file: b.file, sha256: b.sha256 ?? null, url: `/api/desktop/download/${b.file}`, ...signatureFields(b) };
}

router.get('/latest', (_req: Request, res: Response) => {
    const manifestPath = path.join(DESKTOP_UPDATE.DIR, 'latest.json');
    try {
        const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
            native?: ManifestBlock;
            macos?: ManifestBlock;
            windows?: ManifestBlock;
        };
        const native = toBlock(m.native, DESKTOP_UPDATE.FILE_PATTERN);
        // macos 블록(새 정체성) — 더하기만 한다. 최상위 값은 따르지 않는다(최상위를 읽는 구 앱이 새 앱 dmg 를 받지 않게).
        const macos = toBlock(m.macos, DESKTOP_UPDATE.MACOS_FILE_PATTERN);
        // Windows 블록(Companion P4) — 있으면 함께 싣는다. 최상위(기본) 값은 종전대로 macOS 컴패니언만 따른다.
        const windows = toBlock(m.windows, DESKTOP_UPDATE.WINDOWS_FILE_PATTERN);
        if (!native && !macos && !windows) {
            res.status(404).json(notFound('업데이트 매니페스트가 올바르지 않습니다'));
            return;
        }
        const payload: DesktopLatestPayload = {
            ...(native ? { ...native, native } : {}),
            ...(macos ? { macos } : {}),
            ...(windows ? { windows } : {}),
        };
        res.json(success(payload));
    } catch {
        res.status(404).json(notFound('배포된 데스크톱 업데이트가 없습니다'));
    }
});

// 공개 라우트 — 포트 두 개뿐이고(비밀이 아니다), 앱은 API key 를 넣기 전에도 키 발급 페이지를 열어야 한다.
router.get('/config', (_req: Request, res: Response) => {
    res.json(success(resolveDesktopPorts(getConfig().port)));
});

router.get('/download/:file', (req: Request, res: Response) => {
    const file = req.params.file;
    const allowed = [DESKTOP_UPDATE.FILE_PATTERN, DESKTOP_UPDATE.MACOS_FILE_PATTERN, DESKTOP_UPDATE.WINDOWS_FILE_PATTERN];
    if (!allowed.some((pattern) => pattern.test(file))) {
        res.status(400).json(badRequest('허용되지 않는 파일명'));
        return;
    }
    const abs = path.join(DESKTOP_UPDATE.DIR, file);
    if (!fs.existsSync(abs)) {
        res.status(404).json(notFound('파일 없음'));
        return;
    }
    logger.info(`데스크톱 설치 파일 다운로드: ${file}`);
    // 전역 setupSecurity 가 /api 응답에 JSON content-type 을 미리 박아 send 의 확장자 MIME 이 덮어쓰지 못한다 — 제거한다.
    res.removeHeader('Content-Type');
    // root 를 주고 파일명만 넘긴다 — root 없이 절대경로를 넘기면 send 가 경로의 모든 조각에서 점 파일을 찾아,
    // 게시 폴더 조상(`~/.openmake/…`) 때문에 404 가 된다. 경로 탈출은 파일명 패턴이 막고 root 가 이중으로 막는다.
    res.download(file, file, { root: DESKTOP_UPDATE.DIR }, (err: (Error & { status?: number }) | undefined) => {
        if (!err || res.headersSent) return;
        // send 가 먼저 넣은 파일용 헤더를 지워 JSON 오류 응답에 남지 않게 하고, 416·412 등 send 의 상태 코드는 유지한다.
        for (const h of ['Content-Disposition', 'Content-Type', 'Content-Range']) res.removeHeader(h);
        const status = err.status ?? 404;
        if (status === 404) res.status(404).json(notFound('파일 없음'));
        else res.status(status).json(error(`HTTP_${status}`, '파일을 내려보낼 수 없습니다'));
    });
});

export default router;
