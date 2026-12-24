/**
 * ============================================================
 * Artifact Viewer Service — C안: 별도-오리진 엄격 CSP 정적 뷰어 export
 * ============================================================
 *
 * publish 된 artifact 를 self-contained HTML 로 빌드해 볼륨에 기록.
 * 별도 오리진 nginx 컨테이너가 strict CSP 로 서빙(외부요청 0).
 *
 * 보안 모델:
 *   - 별도 오리진 + 샌드박스(nginx 응답 헤더 `sandbox`, allow-same-origin 없음) = 문서가 불투명 출처라 앱과
 *     같은 상위 도메인에 있어도 쿠키를 심지 못하고, 게시물끼리 저장소를 읽지 못한다
 *   - strict CSP: default-src 'none'; connect-src 'none' (네트워크 차단);
 *     script-src 'self' + (html 자체 인라인 스크립트와 태그에 적힌 onclick 같은 핸들러는 sha256 해시 화이트리스트)
 *   - 라이브러리(mermaid/chart/react)는 뷰어 오리진에 self-host(/vendor) → 외부 CDN 0
 *   - react(JSX) 만 babel 런타임 변환 위해 'unsafe-eval' 추가 (해당 종류 한정)
 *   - 디자인 시스템(Astryx)을 import 하는 react 는 vendor 의 디자인 시스템 런타임(JS·CSS — fetch-vendor.sh 가
 *     infra/artifact-runtime/build.mjs 로 만든다)을 페이지에 함께 싣는다(bootstrap.js 가 그 런타임으로 그린다)
 *
 * @module services/artifact-viewer-service
 */
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import { promises as fs } from 'fs';
import { ARTIFACT_DESIGN_RUNTIME, usesArtifactDesignSystem } from '@openmake/config';
import { ARTIFACT_VIEWER, viewerArtifactDir, viewerVendorFile } from '../config/artifact-viewer';
import { getPool } from '../data/models/unified-database';
import type { ArtifactVisibility, ArtifactPublicationRow } from '../data/repositories/artifact-publication-repository';
import type { ArtifactRow } from '../data/repositories/artifact-repository';
import { cspHash, inlineHandlerSources } from './artifact-inline-csp';
import { createLogger } from '../utils/logger';

const logger = createLogger('ArtifactViewer');

interface BuildInput {
    pubId: string;
    kind: string;
    lang: string | null;
    content: string;
    title: string;
    icon: string | null;
    version: number;
}

// ── HTML 이스케이프 ──────────────────────────────────────────
function escHtml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function escJson(s: string): string {
    // </script> 조기 종료 + U+2028/2029 방지 (data island 안전 삽입)
    return s.replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

const CHROME_CSS = `
:root{color-scheme:light dark}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{font-family:system-ui,-apple-system,'Apple SD Gothic Neo',sans-serif;background:#F7F8FA;color:#14161A}
#__av_bar{position:sticky;top:0;z-index:2147483647;display:flex;align-items:center;gap:10px;
  padding:8px 14px;background:#0f172a;color:#f1f5f9;font-size:13px;border-bottom:1px solid #1e293b}
#__av_bar .t{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#__av_bar .m{color:#94a3b8;font-size:12px;white-space:nowrap}
#__av_bar .sp{flex:1}
#__av_bar a{color:#f1f5f9;text-decoration:none;background:#1e293b;padding:5px 11px;border-radius:6px;font-size:12px}
#__av_bar a:hover{background:#334155}
#__av_root{padding:16px}
`.trim();

/**
 * 상단 chrome 바 (순수 HTML+CSS, JS 없음 → 해시 불필요).
 * 게시한 사람은 싣지 않는다 — 로그인하지 않은 사람도 여는 정적 파일이고, users 에는 공개용 표시 이름이 없다(username 은 로그인 이름이며
 * 가입 때 이메일로 채워진다).
 */
function chromeBar(input: BuildInput): string {
    // html·svg·mermaid 는 언어가 종류와 같은 이름으로 저장된다 — 같은 말을 두 번 적지 않는다
    const lang = input.lang && input.lang.toLowerCase() !== input.kind.toLowerCase() ? input.lang : null;
    const badge = lang ? `${escHtml(input.kind)}·${escHtml(lang)}` : escHtml(input.kind);
    const dl = `data:text/plain;charset=utf-8,` ; // 다운로드는 뷰어 페이지 자체 저장으로 안내(별도 raw 링크 생략)
    void dl;
    return `<div id="__av_bar">
  <span>${input.icon ? escHtml(input.icon) + ' ' : ''}</span>
  <span class="t">${escHtml(input.title)}</span>
  <span class="m">· ${badge} · v${input.version}</span>
  <span class="sp"></span>
</div>`;
}

/**
 * 뷰어 오리진에 self-host 된 렌더러(bootstrap.js) 주소.
 * /vendor 는 7일 캐시라 내용이 바뀌면 주소(?v=)가 바뀌어야 이미 본 브라우저도 새 파일을 받는다. ?v= 는 뷰어가
 * 지금 서빙하는 {dataDir}/vendor/bootstrap.js 의 sha256 앞자리다 — fetch-vendor.sh 가 그 파일에 라이브러리 캐시 키
 * (고정 판 sha256 앞자리)를 채워 두므로 bootstrap.js 를 고치거나 라이브러리 판을 올리면 손으로 올릴 번호 없이 바뀐다.
 * 서빙 중인 파일에서 계산하므로 배포 직후 vendor 를 맞추기 전에 게시해도 새 주소에 옛 내용이 캐시되지 않는다.
 * 읽지 못하면(vendor 미준비 — 그 상태로는 어차피 그려지지 않는다) ?v= 없이 둔다.
 */
const BOOTSTRAP_FILE = 'bootstrap.js';
const BOOTSTRAP_CACHE_KEY_LEN = 12;
/** 뷰어 vendor 파일 주소 + 지금 서빙하는 내용의 sha256 앞자리 캐시 키(위 설명 — bootstrap.js·디자인 시스템 런타임 공용). */
async function vendorSrc(file: string): Promise<string> {
    const base = `/vendor/${file}`;
    try {
        const body = await fs.readFile(viewerVendorFile(file));
        return `${base}?v=${createHash('sha256').update(body).digest('hex').slice(0, BOOTSTRAP_CACHE_KEY_LEN)}`;
    } catch (e) {
        logger.warn(`뷰어 vendor 의 ${file} 를 읽지 못해 캐시 키 없이 게시합니다 (fetch-vendor.sh 로 준비): ${e instanceof Error ? e.message : e}`);
        return base;
    }
}
const bootstrapSrc = (): Promise<string> => vendorSrc(BOOTSTRAP_FILE);

/**
 * 디자인 시스템 런타임 태그 — 디자인 시스템을 import 하는 react 만. bootstrap.js 보다 먼저 실어 그 전역(`OMK_ARTIFACT_RUNTIME`)이
 * 있게 한다. 스타일·서체(data:)는 기존 CSP(style-src 'self' · font-src 'self' data:) 안이다.
 */
async function designRuntimeTags(renderKind: string, content: string): Promise<string> {
    if (renderKind !== 'react' || !usesArtifactDesignSystem(content)) return '';
    const [css, js] = await Promise.all([vendorSrc(ARTIFACT_DESIGN_RUNTIME.CSS_FILE), vendorSrc(ARTIFACT_DESIGN_RUNTIME.JS_FILE)]);
    return `<link rel="stylesheet" href="${escHtml(css)}">\n<script src="${escHtml(js)}"></script>\n`;
}

/**
 * 빌드 결과 — HTML 문자열 + 이 페이지가 react(unsafe-eval) 경로인지 여부.
 * react 는 nginx 의 완화 CSP location(/ra) 으로 서빙해야 하므로 분기 신호 반환.
 */
interface BuiltViewer {
    html: string;
    needsUnsafeEval: boolean;
}

/**
 * code 아티팩트의 lang → 실제 렌더 종류 (프론트 previewKindFor 와 동일 규칙).
 * LLM 이 ```html 펜스로 출력하면 kind=code/lang=html 로 저장되므로 뷰어도 동일하게 매핑.
 */
const CODE_LANG_RENDER: Record<string, string> = {
    html: 'html', htm: 'html', svg: 'svg', mermaid: 'mermaid', mmd: 'mermaid', jsx: 'react', tsx: 'react',
};
function resolveRenderKind(kind: string, lang: string | null): string {
    if (kind === 'code' && lang) return CODE_LANG_RENDER[lang.toLowerCase().trim()] ?? 'code';
    return kind;
}

/**
 * publish 대상 artifact → self-contained 뷰어 HTML.
 *
 * - html  : 아티팩트 자체가 문서 → 인라인 스크립트 sha256 화이트리스트 + chrome 주입
 * - 그 외 : 우리 템플릿 + data island + vendored bootstrap('self') 렌더
 */
async function buildViewerHtml(input: BuildInput): Promise<BuiltViewer> {
    const renderKind = resolveRenderKind(input.kind, input.lang);
    if (renderKind === 'html') return buildHtmlKind(input);
    return buildTemplatedKind({ ...input, kind: renderKind }, await bootstrapSrc(), await designRuntimeTags(renderKind, input.content));
}

/** html 종류 — 아티팩트 문서에 chrome + 해시 CSP 주입. */
function buildHtmlKind(input: BuildInput): BuiltViewer {
    const raw = input.content;
    // 인라인 스크립트(<script> ... </script>, src 없는 것) 추출 → 해시
    const hashes: string[] = [];
    const SCRIPT_RE = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
    let m: RegExpExecArray | null;
    while ((m = SCRIPT_RE.exec(raw)) !== null) {
        hashes.push(cspHash(m[1]));
    }
    // 보안 정책은 본문에서 자리를 찾아 끼우지 않고 문서 맨 앞에 둔다 — 주석 속 `<head>` 나 `<header>` 에 걸리면
    // 정책이 통째로 사라진다. 뒤에 오는 본문의 <html>·<head> 는 브라우저가 이미 연 문서에 합친다.
    const prologue = [
        '<!doctype html>',
        '<meta charset="utf-8">',
        `<meta http-equiv="Content-Security-Policy" content="${cspContent([...hashes, ...inlineHandlerSources(raw)])}">`,
        `<style>${CHROME_CSS}</style>`,
    ].join('\n');
    const body = raw.replace(LEADING_BOM_AND_DOCTYPE, '');
    return { html: `${prologue}\n${withChromeBar(body, chromeBar(input))}`, needsUnsafeEval: false };
}

/** 문서 맨 앞의 BOM 과 doctype — 앞에 우리 것을 붙이므로 떼어 낸다. */
const LEADING_BOM_AND_DOCTYPE = /^\uFEFF?\s*(?:<!doctype[^>]*>)?/i;

/** 제목 바를 `<body>` 바로 뒤(없으면 `</head>` 뒤, 그것도 없으면 맨 앞)에 넣는다. 표시용이라 자리를 잘못 찾아도 안전하다. */
function withChromeBar(html: string, bar: string): string {
    if (/<body[^>]*>/i.test(html)) return html.replace(/<body[^>]*>/i, (tag) => `${tag}\n${bar}`);
    if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, (tag) => `${tag}<body>${bar}`);
    return `${bar}\n${html}`;
}

/** 그 외 종류 — 템플릿 + data island + vendored bootstrap. */
function buildTemplatedKind(input: BuildInput, bootstrap: string, runtimeTags = ''): BuiltViewer {
    const needsUnsafeEval = input.kind === 'react' && ARTIFACT_VIEWER.reactNeedsUnsafeEval;
    // svg 는 마크업이 그대로 문서에 들어가므로 html 처럼 적힌 핸들러를 허용한다(채팅 안 미리보기에서도 동작한다)
    const csp = cspContent(needsUnsafeEval ? ["'unsafe-eval'"] : input.kind === 'svg' ? inlineHandlerSources(input.content) : []);

    const dataIsland = `<script type="application/json" id="__av_data">${escJson(JSON.stringify({
        kind: input.kind,
        lang: input.lang,
        content: input.content,
    }))}</script>`;

    const html = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>${input.icon ? escHtml(input.icon) + ' ' : ''}${escHtml(input.title)}</title>
<style>${CHROME_CSS}</style>
</head>
<body>
${chromeBar(input)}
<div id="__av_root"></div>
${dataIsland}
${runtimeTags}<script src="${escHtml(bootstrap)}"></script>
</body>
</html>`;
    return { html, needsUnsafeEval };
}

/**
 * strict CSP 본문 — 허용 스크립트(인라인 해시·'unsafe-hashes'·'unsafe-eval')만 종류별로 다름.
 * 신뢰 CDN(안 B)을 script/style/img/font 에 허용하되 connect-src 는 'none' 유지
 * (데이터 유출·임의 호스트 fetch 차단). Three.js 등 CDN 라이브러리 렌더 가능.
 *
 * 문서는 샌드박스(불투명 출처)로 열린다 — 'self' 를 문서 주소로 볼지 출처로 볼지가 브라우저마다 다를 수 있어
 * 뷰어 주소를 함께 적는다. connect-src·object-src·base-uri·form-action 은 뷰어 nginx 의 응답 헤더에도 같은 값으로 있다.
 * frame-ancestors·sandbox 는 <meta> 로 주면 브라우저가 무시하고 오류를 남기므로 응답 헤더에만 둔다.
 */
function cspContent(extraScriptSources: string[]): string {
    const viewer = `'self' ${ARTIFACT_VIEWER.origin}`;
    const cdn = ARTIFACT_VIEWER.trustedCdns.length ? ' ' + ARTIFACT_VIEWER.trustedCdns.join(' ') : '';
    return [
        "default-src 'none'",
        `script-src ${[viewer, ...extraScriptSources].join(' ')}${cdn}`,
        `style-src ${viewer} 'unsafe-inline'${cdn}`,
        `img-src ${viewer} data:${cdn}`,
        `font-src ${viewer} data:${cdn}`,
        "media-src data:",
        "connect-src 'none'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
    ].join('; ');
}

// ── 파일 export ──────────────────────────────────────────────

/**
 * publish → 뷰어 디렉토리에 index.html 기록.
 * script-src(해시/'self'/react 'unsafe-eval')는 전부 페이지 <meta> CSP 가 전담하므로
 * nginx 는 frame-ancestors 등 header-only 항목만 추가하면 된다(종류별 분기 불필요).
 */
export async function exportPublication(input: BuildInput): Promise<void> {
    const dir = viewerArtifactDir(input.pubId);
    await fs.mkdir(dir, { recursive: true });
    const built = await buildViewerHtml(input);
    await fs.writeFile(`${dir}/index.html`, built.html, 'utf8');
    logger.info(`뷰어 export: pub=${input.pubId} kind=${input.kind} unsafeEval=${built.needsUnsafeEval}`);
}

/** unpublish → 뷰어 디렉토리 제거. */
export async function removePublication(pubId: string): Promise<void> {
    await fs.rm(viewerArtifactDir(pubId), { recursive: true, force: true });
    logger.info(`뷰어 제거: pub=${pubId}`);
}

/** 작성자 표시명 (username 우선, 없으면 email) — 이메일이면 앞부분만. 로그인한 사람에게만 보인다. */
export async function resolveAuthorLabel(ownerUserId: string): Promise<string> {
    const r = await getPool().query<{ username: string | null; email: string | null }>(
        'SELECT username, email FROM users WHERE id = $1',
        [ownerUserId],
    );
    const row = r.rows[0];
    if (!row) return 'Unknown';
    return (row.username || row.email)?.split('@')[0] || 'Unknown';
}

/** publish 된 artifact 의 노출 버전(shared_version ?? 최신)을 self-contained HTML 로 export. */
export async function exportPublicationViewer(pub: ArtifactPublicationRow, versions: ArtifactRow[]): Promise<void> {
    if (!ARTIFACT_VIEWER.enabled || versions.length === 0) return;
    const target = (pub.shared_version != null
        ? versions.find(v => v.version === pub.shared_version)
        : versions[versions.length - 1]) ?? versions[versions.length - 1];
    await exportPublication({
        pubId: pub.publication_id,
        kind: target.kind,
        lang: target.language,
        content: target.content,
        title: pub.title || target.title,
        icon: pub.icon,
        version: target.version,
    });
}

/** 공유용 안정 URL — link visibility 만 토큰 포함 stable URL. 그 외는 /open 으로 per-user 발급. */
export function composeShareUrl(pub: ArtifactPublicationRow): string | null {
    if (pub.visibility === 'link' && pub.share_token) {
        return `${ARTIFACT_VIEWER.origin}/a/${pub.publication_id}/?k=${encodeURIComponent(pub.share_token)}`;
    }
    return null;
}

/**
 * API-key 인증 경로용 link 발행 헬퍼 — v1 chat completions 의 `publish_artifacts` 옵트인 전용
 * (Discord gateway 등 JWT 없는 클라이언트는 /publish 라우트를 못 부르므로 서버가 대신 발행).
 * 소유자 검증 후 visibility='link' upsert + 뷰어 export + shareUrl 반환. 실패/비활성은 null (graceful).
 */
export async function publishArtifactAsLink(
    sessionId: string,
    artifactId: string,
    ownerUserId: string | null,
): Promise<string | null> {
    if (!ARTIFACT_VIEWER.enabled) return null;
    try {
        const { ArtifactRepository } = await import('../data/repositories/artifact-repository');
        const { ArtifactPublicationRepository } = await import('../data/repositories/artifact-publication-repository');
        const repo = new ArtifactRepository(getPool());
        const versions = await repo.listVersionsByArtifactId(sessionId, artifactId);
        if (versions.length === 0) return null;
        // 방금 이 요청에서 저장된 artifact 만 발행 — 소유자 불일치는 거절
        if (versions[0].user_id && versions[0].user_id !== ownerUserId) return null;
        const latest = versions[versions.length - 1];
        const pubRepo = new ArtifactPublicationRepository(getPool());
        const pub = await pubRepo.upsert({
            sessionId,
            artifactId,
            ownerUserId: versions[0].user_id || ownerUserId || '',
            visibility: 'link',
            title: latest.title,
        });
        await exportPublicationViewer(pub, versions);
        // 감사 추적 — JWT /publish 라우트와 동일한 artifact_publish 이벤트 (Audit↔Alert SoT).
        // fire-and-forget: 감사 실패가 발행 자체를 막지 않게 한다.
        void import('./AuditService')
            .then((m) => m.getAuditService().logAudit({
                action: 'artifact_publish',
                userId: ownerUserId ?? undefined,
                details: {
                    publicationId: pub.publication_id,
                    artifactId,
                    visibility: 'link',
                    sharedVersion: null,
                    source: 'openai_compat_publish_artifacts',
                },
            }))
            .catch((e) => logger.warn(`artifact_publish 감사 기록 실패: ${e instanceof Error ? e.message : e}`));
        return composeShareUrl(pub);
    } catch (e) {
        logger.warn(`link 발행 실패 (graceful): sid=${sessionId} aid=${artifactId}: ${e instanceof Error ? e.message : e}`);
        return null;
    }
}

// ── 접근토큰 (authenticated/private) — HMAC, 쿠키 교차오리진 회피 ──

/**
 * 서명 키 존재 가드 — ARTIFACT_VIEWER_SIGNING_KEY·JWT_SECRET 둘 다 미설정이면 빈 키가 되는데,
 * 빈 키 HMAC 은 누구나 위조 가능하므로 발급/검증 모두 거부한다(fail-closed). 1회만 경고.
 */
let warnedEmptySigningKey = false;
function requireSigningKey(): boolean {
    if (ARTIFACT_VIEWER.signingKey) return true;
    if (!warnedEmptySigningKey) {
        warnedEmptySigningKey = true;
        logger.warn('ARTIFACT_VIEWER_SIGNING_KEY/JWT_SECRET 미설정 — 뷰어 접근토큰 발급/검증을 거부합니다 (빈 키 HMAC 위조 방지)');
    }
    return false;
}

/** `{pubId}.{expEpoch}.{sig}` 형식 단기 토큰. 앱이 쿠키인증 후 발급, nginx auth_request 가 검증. */
export function mintAccessToken(pubId: string): string {
    if (!requireSigningKey()) return '';
    const exp = Math.floor(Date.now() / 1000) + ARTIFACT_VIEWER.accessTokenTtlSec;
    const payload = `${pubId}.${exp}`;
    const sig = createHmac('sha256', ARTIFACT_VIEWER.signingKey).update(payload).digest('base64url');
    return `${payload}.${sig}`;
}

/** 접근토큰 검증 — pubId 일치 + 미만료 + 서명일치. */
export function verifyAccessToken(pubId: string, token: string): boolean {
    if (!requireSigningKey()) return false;
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const [tokPub, expStr, sig] = parts;
    if (tokPub !== pubId) return false;
    const exp = parseInt(expStr, 10);
    if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
    const expected = createHmac('sha256', ARTIFACT_VIEWER.signingKey).update(`${tokPub}.${expStr}`).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * 뷰어가 서빙하는 문서 주소는 이 둘뿐이다 — `/a/<pubId>/` 와 `/a/<pubId>/index.html`.
 * 그 밖의 꼴(`..`·`%2e`·`%2f`·역슬래시·이중 슬래시 등)은 뷰어가 다른 파일로 풀 수 있으므로 받지 않는다:
 * 인가한 게시물과 실제로 나가는 게시물이 달라지면 안 된다.
 */
const VIEWER_DOCUMENT_PATH = /^\/a\/([A-Za-z0-9-]+)\/(?:index\.html)?$/;

/**
 * 뷰어가 인가를 물을 때 넘긴 주소(`X-Original-URI`)에서 게시 id 와 접근토큰을 읽는다.
 * 문서 주소의 꼴이 아니면 null — 호출부는 거절한다.
 */
export function parseViewerRequest(originalUri: string): { pubId: string; token: string } | null {
    const queryAt = originalUri.indexOf('?');
    const path = queryAt === -1 ? originalUri : originalUri.slice(0, queryAt);
    const pubId = VIEWER_DOCUMENT_PATH.exec(path)?.[1];
    if (!pubId) return null;
    const query = queryAt === -1 ? '' : originalUri.slice(queryAt + 1);
    return { pubId, token: new URLSearchParams(query).get('k') ?? '' };
}

/**
 * 뷰어 접근 인가 판정 (nginx auth_request 백엔드용).
 * @returns 허용 여부
 */
export function authorizeViewer(opts: {
    visibility: ArtifactVisibility;
    shareToken: string | null;
    pubId: string;
    providedToken: string;
}): boolean {
    if (opts.visibility === 'link') {
        if (!opts.shareToken || !opts.providedToken) return false;
        // 상수시간 비교 — 인접 HMAC 경로(verifyAccessToken)와 대칭. 타이밍 사이드채널 차단.
        const a = Buffer.from(opts.providedToken);
        const b = Buffer.from(opts.shareToken);
        return a.length === b.length && timingSafeEqual(a, b);
    }
    // authenticated / private → 앱이 발급한 서명 접근토큰
    return verifyAccessToken(opts.pubId, opts.providedToken);
}
