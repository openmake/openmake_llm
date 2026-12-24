/**
 * html 게시 문서의 보안 정책 자리 — 본문이 어떤 모양이든 CSP `<meta>` 가 문서 맨 앞에 오고 그 앞에 게시자의 내용이 없다.
 * 종전에는 본문에서 `<head>` 를 찾아 끼워, 주석 속 `<head>` 나 `<header>` 에 걸리면 정책이 사라졌다.
 */
import { createHash } from 'crypto';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

jest.mock('../../data/models/unified-database', () => ({ getPool: jest.fn() }));

const dataDir = mkdtempSync(join(tmpdir(), 'viewer-html-csp-'));
const before = { dir: process.env.ARTIFACT_VIEWER_DATA_DIR, origin: process.env.ARTIFACT_VIEWER_ORIGIN };
process.env.ARTIFACT_VIEWER_DATA_DIR = dataDir;
process.env.ARTIFACT_VIEWER_ORIGIN = 'https://viewer.example.com';
import { exportPublication } from '../artifact-viewer-service';

afterAll(() => {
    rmSync(dataDir, { recursive: true, force: true });
    if (before.dir === undefined) delete process.env.ARTIFACT_VIEWER_DATA_DIR; else process.env.ARTIFACT_VIEWER_DATA_DIR = before.dir;
    if (before.origin === undefined) delete process.env.ARTIFACT_VIEWER_ORIGIN; else process.env.ARTIFACT_VIEWER_ORIGIN = before.origin;
});

async function publish(content: string, over: { title?: string; kind?: string; lang?: string } = {}): Promise<string> {
    await exportPublication({ pubId: 'p', kind: over.kind ?? 'html', lang: over.lang ?? null, content, title: over.title ?? '제목', icon: null, version: 1 });
    return readFileSync(join(dataDir, 'a', 'p', 'index.html'), 'utf8');
}

const PROLOGUE = /^<!doctype html>\n<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="([^"]+)">\n<style>/;

it.each([
    ['온전한 문서', '<!DOCTYPE html>\n<html><head><title>t</title></head><body><p>본문</p></body></html>'],
    ['주석 속 head', '<!-- <head> --><html><body><p>본문</p></body></html>'],
    ['주석 속 html', '<!-- <html> --><p>본문</p>'],
    ['header 요소', '<header>머리</header><p>본문</p>'],
    ['doctype 앞 주석', '<!-- x --><!doctype html><html><head></head><body><p>본문</p></body></html>'],
    ['BOM 과 옛 doctype', '\uFEFF  <!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd"><p>본문</p>'],
    ['조각', '<p>본문</p>'],
    ['스크립트가 먼저', '<script>evil()</script><head></head><p>본문</p>'],
])('%s — 정책이 게시자의 내용보다 앞에 온다', async (_label, content) => {
    const html = await publish(content);
    const csp = PROLOGUE.exec(html)?.[1] ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'none'");
    expect(html).toContain('<p>본문</p>');
    // 앞에 붙인 doctype 하나만 남는다(본문 맨 앞의 것은 뗀다 — 주석 뒤의 것은 브라우저가 무시한다)
    if (!content.startsWith('<!-- x')) expect(html.match(/<!doctype/gi)).toHaveLength(1);
    expect(html).not.toContain('\uFEFF');
    expect(html).toContain('id="__av_bar"');
});

it('인라인 스크립트는 해시로만 허용하고, 샌드박스 문서에서도 맞게 뷰어 주소를 함께 적는다', async () => {
    const csp = PROLOGUE.exec(await publish('<script>run()</script><p>본문</p>'))?.[1] ?? '';
    const scriptSrc = csp.split('; ').find((directive) => directive.startsWith('script-src')) ?? '';
    expect(scriptSrc).toMatch(/^script-src 'self' https:\/\/viewer\.example\.com 'sha256-[A-Za-z0-9+/=]+'/);
    expect(scriptSrc).not.toContain('unsafe');
    for (const name of ['style-src', 'img-src', 'font-src']) expect(csp).toContain(`${name} 'self' https://viewer.example.com `);
});

/** 게시 문서의 script-src 소스 목록 */
async function scriptSources(content: string, over: { kind?: string } = {}): Promise<string[]> {
    const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(await publish(content, over))?.[1] ?? '';
    return (csp.split('; ').find((directive) => directive.startsWith('script-src ')) ?? '').split(' ').slice(1);
}
/** 브라우저가 재는 해시 — 시험이 구현의 함수를 되쓰지 않게 따로 계산한다 */
const sha256 = (code: string): string => `'sha256-${createHash('sha256').update(code, 'utf8').digest('base64')}'`;

it('태그에 적힌 이벤트 핸들러는 그 글자의 해시로만 허용한다 — unsafe-inline 을 열지 않는다', async () => {
    const sources = await scriptSources('<button onclick="go(&quot;a&quot;)">a</button><select onchange=\'pick()\'></select>');
    expect(sources).toEqual(expect.arrayContaining(["'unsafe-hashes'", sha256('go("a")'), sha256('pick()')]));
    expect(sources).not.toContain("'unsafe-inline'");
    expect(sources).not.toContain("'unsafe-eval'");
});

it('핸들러가 없으면 unsafe-hashes 를 넣지 않는다', async () => {
    expect(await scriptSources('<button id="b">a</button><script>b.onclick = () => go()</script>')).not.toContain("'unsafe-hashes'");
});

it('svg 도 적힌 핸들러를 허용하고, markdown 은 허용하지 않는다', async () => {
    const svg = '<svg viewBox="0 0 1 1"><rect onclick="go()"/></svg>';
    expect(await scriptSources(svg, { kind: 'svg' })).toEqual(expect.arrayContaining(["'unsafe-hashes'", sha256('go()')]));
    expect(await scriptSources(svg, { kind: 'markdown' })).not.toContain("'unsafe-hashes'");
});

it('CRLF 문서의 스크립트·핸들러는 브라우저가 읽는 대로 LF 로 바꿔 해시한다', async () => {
    const sources = await scriptSources('<button onclick="a();\r\nb()">a</button>\r\n<script>\r\nrun()\r\n</script>');
    expect(sources).toEqual(expect.arrayContaining([sha256('a();\nb()'), sha256('\nrun()\n')]));
});

it('<meta> 로 주면 무시되는 frame-ancestors·sandbox 는 문서에 넣지 않는다(nginx 응답 헤더가 준다)', async () => {
    for (const kind of ['html', 'markdown']) expect(await publish('<p>본문</p>', { kind })).not.toMatch(/frame-ancestors|sandbox/);
});

it.each([
    ['html', 'html', '· html · v1'],
    ['svg', 'SVG', '· svg · v1'],
    ['code', 'html', '· code·html · v1'],
    ['code', 'python', '· code·python · v1'],
])('제목 바의 형식 — 종류 %s, 언어 %s', async (kind, lang, label) => {
    expect(await publish('<p>본문</p>', { kind, lang })).toContain(`<span class="m">${label}</span>`);
});

it('템플릿 종류도 뷰어 주소를 함께 적고, eval 은 react 만 허용한다', async () => {
    expect(await publish('# 제목', { kind: 'markdown' })).toContain("script-src 'self' https://viewer.example.com https://");
    expect(await publish('export default () => null', { kind: 'react' })).toContain("script-src 'self' https://viewer.example.com 'unsafe-eval'");
});

it('제목의 $ 기호가 치환 문법으로 읽혀 본문이 끼어들지 않는다', async () => {
    const html = await publish('<head><title>t</title></head><p>본문</p>', { title: "가격 $' $` $&" });
    expect(html).toContain("<span class=\"t\">가격 $' $` $&amp;</span>");
    expect(html.match(/<p>본문<\/p>/g)).toHaveLength(1);
});
