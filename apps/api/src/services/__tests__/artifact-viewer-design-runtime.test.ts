/**
 * 공유 뷰어의 디자인 시스템 런타임 — 디자인 시스템(Astryx)을 import 하는 react 게시 페이지만 vendor 의 런타임 CSS·JS 를
 * bootstrap.js 보다 먼저 싣는다(bootstrap 이 그 전역으로 그린다). 캐시 키는 bootstrap.js 처럼 서빙 중인 파일의 sha256 앞 12자.
 */
import { createHash } from 'crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

jest.mock('../../data/models/unified-database', () => ({ getPool: jest.fn() }));

type ViewerService = typeof import('../artifact-viewer-service');

const ORIG_DATA_DIR = process.env.ARTIFACT_VIEWER_DATA_DIR;
let dataDir = '';
let svc: ViewerService;

beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'viewer-design-runtime-'));
    process.env.ARTIFACT_VIEWER_DATA_DIR = dataDir;
    jest.isolateModules(() => { svc = require('../artifact-viewer-service'); });
});
afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
    if (ORIG_DATA_DIR === undefined) delete process.env.ARTIFACT_VIEWER_DATA_DIR; else process.env.ARTIFACT_VIEWER_DATA_DIR = ORIG_DATA_DIR;
});

const vendor = (files: Record<string, string>) => {
    mkdirSync(join(dataDir, 'vendor'), { recursive: true });
    for (const [f, body] of Object.entries(files)) writeFileSync(join(dataDir, 'vendor', f), body);
};
const key = (body: string) => createHash('sha256').update(body).digest('hex').slice(0, 12);
async function publish(pubId: string, kind: string, content: string, lang: string | null = null): Promise<string> {
    await svc.exportPublication({ pubId, kind, lang, content, title: '제목', icon: null, author: 'tester', version: 1 });
    return readFileSync(join(dataDir, 'a', pubId, 'index.html'), 'utf8');
}
const ASTRYX = 'import { Button } from "@astryxdesign/core";\nexport default function App(){ return <Button label="저장" /> }';
const PLAIN = 'export default function App(){ return <button>저장</button> }';

describe('뷰어 디자인 시스템 런타임', () => {
    it('디자인 시스템 react: 런타임 CSS·JS 를 캐시 키와 함께 bootstrap.js 앞에 싣는다', async () => {
        vendor({ 'bootstrap.js': 'b', 'astryx-runtime.js': 'js-1', 'astryx-runtime.css': 'css-1' });
        const html = await publish('pub-astryx', 'react', ASTRYX);
        const css = `<link rel="stylesheet" href="/vendor/astryx-runtime.css?v=${key('css-1')}">`;
        const js = `<script src="/vendor/astryx-runtime.js?v=${key('js-1')}"></script>`;
        const boot = `<script src="/vendor/bootstrap.js?v=${key('b')}"></script>`;
        expect(html).toContain(css);
        expect(html).toContain(js);
        expect(html.indexOf(css)).toBeLessThan(html.indexOf(boot));
        expect(html.indexOf(js)).toBeLessThan(html.indexOf(boot));
    });

    it('jsx·tsx 코드(렌더 종류 react)도 같다', async () => {
        vendor({ 'astryx-runtime.js': 'j', 'astryx-runtime.css': 'c' });
        expect(await publish('pub-tsx', 'code', ASTRYX, 'tsx')).toContain('/vendor/astryx-runtime.js?v=');
    });

    it('디자인 시스템을 쓰지 않는 react·다른 종류는 런타임을 싣지 않는다', async () => {
        vendor({ 'astryx-runtime.js': 'j', 'astryx-runtime.css': 'c' });
        expect(await publish('pub-plain', 'react', PLAIN)).not.toContain('astryx-runtime');
        expect(await publish('pub-md', 'markdown', '`@astryxdesign/core` 소개')).not.toContain('astryx-runtime');
    });

    it('vendor 에 런타임이 없으면 게시는 그대로 하고 ?v= 없이 둔다', async () => {
        const html = await publish('pub-none', 'react', ASTRYX);
        expect(html).toContain('<script src="/vendor/astryx-runtime.js"></script>');
        expect(html).toContain('<link rel="stylesheet" href="/vendor/astryx-runtime.css">');
    });
});
