/**
 * html 게시 문서의 보안 정책 자리 — 본문이 어떤 모양이든 CSP `<meta>` 가 문서 맨 앞에 오고 그 앞에 게시자의 내용이 없다.
 * 종전에는 본문에서 `<head>` 를 찾아 끼워, 주석 속 `<head>` 나 `<header>` 에 걸리면 정책이 사라졌다.
 */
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

async function publish(content: string, over: { title?: string; kind?: string } = {}): Promise<string> {
    await exportPublication({ pubId: 'p', kind: over.kind ?? 'html', lang: null, content, title: over.title ?? '제목', icon: null, author: 'tester', version: 1 });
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

it('템플릿 종류도 뷰어 주소를 함께 적고, eval 은 react 만 허용한다', async () => {
    expect(await publish('# 제목', { kind: 'markdown' })).toContain("script-src 'self' https://viewer.example.com https://");
    expect(await publish('export default () => null', { kind: 'react' })).toContain("script-src 'self' https://viewer.example.com 'unsafe-eval'");
});

it('제목의 $ 기호가 치환 문법으로 읽혀 본문이 끼어들지 않는다', async () => {
    const html = await publish('<head><title>t</title></head><p>본문</p>', { title: "가격 $' $` $&" });
    expect(html).toContain("<span class=\"t\">가격 $' $` $&amp;</span>");
    expect(html.match(/<p>본문<\/p>/g)).toHaveLength(1);
});
