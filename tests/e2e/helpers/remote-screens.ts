/** 폰 화면(/remote)의 브라우저 시험이 쓰는 것 — 화면만 그려 주는 서버, 크기를 재는 함수, 스타일을 붙들어 두는 중간 서버. */
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';

const ROOT = resolve(__dirname, '../../..');
const WEB = join(ROOT, 'apps/web');

const listen = async (server: Server) => {
    await new Promise<void>((ready) => { server.listen(0, '127.0.0.1', ready); });
    return {
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        close: () => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections(); }),
    };
};

/** 화면의 부품과 스타일을 묶어 내준다. API 도 웹 서버도 띄우지 않는다. */
export async function serveScreens() {
    const { outputFiles: [script] } = await build({
        entryPoints: [join(__dirname, 'remote-screens-app.tsx')], bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic',
        tsconfig: join(WEB, 'tsconfig.json'), nodePaths: [join(WEB, 'node_modules'), join(ROOT, 'node_modules')], define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
        plugins: [{ name: 'fake-link', setup: (b) => { b.onResolve({ filter: /^\.\/link$/ }, () => ({ path: join(__dirname, 'remote-fake-link.ts') })); } }],
    });
    // 웹이 쓰는 tailwind 와 그것이 쓰는 postcss 를 그대로 쓴다
    const fromWeb = createRequire(join(WEB, 'package.json'));
    const tailwind = fromWeb('@tailwindcss/postcss');
    const postcss = createRequire(fromWeb.resolve('@tailwindcss/postcss'))('postcss');
    const globals = join(WEB, 'app/globals.css');
    const { css } = await postcss([tailwind({ base: WEB })]).process(readFileSync(globals, 'utf8'), { from: globals });
    const files: Record<string, [type: string, body: string]> = {
        '/app.js': ['text/javascript', script.text],
        '/app.css': ['text/css', `${css}\n${readFileSync(join(WEB, 'app/remote/remote.css'), 'utf8')}`],
    };
    const html = '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">'
        + '<link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>';
    return listen(createServer((req, res) => {
        const [type, body] = files[req.url ?? ''] ?? ['text/html', html];
        res.writeHead(200, { 'content-type': `${type}; charset=utf-8` }).end(body);
    }));
}

export interface Measured { screen: string; isBlank: boolean; problems: string[] }

/** 브라우저 안에서 돈다 — 상태마다 그 크기의 틀에 그려 넘침·잘림·작은 단추·좁은 칸을 찾는다. 바깥의 것을 쓰지 않는다. */
export async function measureScreens({ names, lang, sizes }: { names: string[]; lang: string; sizes: [width: number, height: number][] }): Promise<Measured[]> {
    const wait = (ms: number) => new Promise((done) => { setTimeout(done, ms); });
    const one = async (name: string, width: number, height: number): Promise<Measured> => {
        const frame = document.createElement('iframe');
        frame.style.cssText = `width:${width}px;height:${height}px;border:0;position:absolute;left:0;top:0`;
        frame.src = `/?s=${name}&lang=${lang}`;
        const loaded = new Promise((done) => { frame.onload = done; });
        document.body.append(frame);
        await loaded;
        const doc = frame.contentDocument!;
        const win = frame.contentWindow as Window & typeof globalThis & { problems: string[] };
        for (let i = 0; i < 100 && !doc.querySelector('.body > *'); i++) await wait(20);
        await wait(name.endsWith('-opened') ? 150 : 30);
        const problems = [...win.problems];
        const all = (selector: string) => [...doc.querySelectorAll<HTMLElement>(selector)];
        const textBox = (e: Element) => { const range = doc.createRange(); range.selectNodeContents(e); return range; };
        const bad = (what: string, e: Element) => problems.push(`${what} ${e.tagName.toLowerCase()}.${e.className} "${(e.textContent ?? '').slice(0, 36)}"`);
        if (win.innerWidth !== width) problems.push(`폭이 ${win.innerWidth}`);
        for (const e of all('html, .omk-remote, .body')) if (e.scrollWidth > e.clientWidth) bad(`가로로 넘침 ${e.scrollWidth}>${e.clientWidth}`, e);
        for (const e of all('.omk-remote *')) {
            const box = e.getBoundingClientRect();
            const style = win.getComputedStyle(e);
            if (!box.width) continue;
            // `.wide` 안은 그 안에서 옆으로 굴려 본다
            if (!e.closest('.wide') && (box.right > width + 0.5 || box.left < -0.5)) bad(`화면 밖 ${Math.round(box.left)}..${Math.round(box.right)}`, e);
            // 접힌 도구 줄의 긴 경로는 줄여 보인다 — 펼치면 모두 보인다
            const isFolded = e.matches('.row > button[aria-expanded="false"] .t');
            if (!isFolded && /hidden|clip/.test(style.overflowX) && e.scrollWidth > e.clientWidth + 1) bad('잘림', e);
            if (e.tagName === 'BUTTON') {
                if (box.height < 44) bad(`낮은 단추 ${box.height}`, e);
                const lines = new Set([...textBox(e).getClientRects()].map((r) => Math.round(r.top))).size;
                if (!e.closest('.row') && lines > 1) bad(`단추 글이 ${lines}줄`, e);
            }
            if (e.matches('.k') && textBox(e).getBoundingClientRect().width > box.width + 0.5) bad('칸을 넘는 글', e);
            if (e.matches('.t, .nm, dd') && box.width < 90) bad(`좁은 칸 ${Math.round(box.width)}`, e);
            if (e.matches('.digits') && textBox(e).getBoundingClientRect().height > 70) bad('숫자가 두 줄', e);
        }
        const isBlank = !doc.querySelector('.body > *');
        frame.remove();
        return { screen: `${name} ${lang} ${width}`, isBlank, problems };
    };
    return Promise.all(names.flatMap((name) => sizes.map(([width, height]) => one(name, width, height))));
}

/** `target` 을 그대로 전하되 스타일은 `release` 할 때까지 붙들어 둔다. `asked` 는 스타일을 처음 물은 때다. */
export async function holdStyles(target: string) {
    let asked!: () => void, release!: () => void;
    const isAsked = new Promise<void>((done) => { asked = done; });
    const isReleased = new Promise<void>((done) => { release = done; });
    const server = await listen(createServer((req, res) => {
        void (async () => {
            const got = await fetch(new URL(req.url ?? '/', target), { headers: { accept: req.headers.accept ?? '*/*' } });
            const body = Buffer.from(await got.arrayBuffer());
            if (got.headers.get('content-type')?.includes('text/css')) { asked(); await isReleased; }
            res.writeHead(got.status, Object.fromEntries([...got.headers].filter(([name]) => !/encoding|length|connection|keep-alive/.test(name)))).end(body);
        })().catch(() => res.destroy());
    }));
    return { ...server, asked: isAsked, release };
}
