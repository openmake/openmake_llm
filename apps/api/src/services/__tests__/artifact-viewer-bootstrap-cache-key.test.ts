/**
 * 아티팩트 뷰어 bootstrap.js 캐시 키 — 게시 페이지(index.html)는 /vendor/bootstrap.js?v=<지금 서빙 중인 파일의 sha256 앞
 * 12자> 를 부른다. /vendor 는 7일 캐시라 bootstrap.js(라이브러리 캐시 키를 fetch-vendor.sh 가 채운 것)가 바뀌면 주소가
 * 바뀌어야 이미 본 브라우저도 새 렌더러·새 라이브러리를 받는다. 손으로 올리던 BOOTSTRAP_VERSION 을 대신한다.
 */
import { createHash } from 'crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

jest.mock('../../data/models/unified-database', () => ({ getPool: jest.fn() }));

type ViewerService = typeof import('../artifact-viewer-service');

const ORIG_DATA_DIR = process.env.ARTIFACT_VIEWER_DATA_DIR;
let dataDir = '';
let svc: ViewerService;

beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'viewer-bootstrap-'));
    process.env.ARTIFACT_VIEWER_DATA_DIR = dataDir;
    jest.isolateModules(() => { svc = require('../artifact-viewer-service'); });
});
afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
    if (ORIG_DATA_DIR === undefined) delete process.env.ARTIFACT_VIEWER_DATA_DIR; else process.env.ARTIFACT_VIEWER_DATA_DIR = ORIG_DATA_DIR;
});

const vendorBootstrap = (body: string) => {
    mkdirSync(join(dataDir, 'vendor'), { recursive: true });
    writeFileSync(join(dataDir, 'vendor', 'bootstrap.js'), body);
};
const cacheKey = (body: string) => createHash('sha256').update(body).digest('hex').slice(0, 12);

async function publish(pubId: string, kind: string, lang: string | null = null): Promise<string> {
    await svc.exportPublication({ pubId, kind, lang, content: '# 제목', title: '제목', icon: null, author: 'tester', version: 1 });
    return readFileSync(join(dataDir, 'a', pubId, 'index.html'), 'utf8');
}
const bootstrapTags = (html: string) => html.match(/<script src="[^"]*bootstrap\.js[^"]*"><\/script>/g) ?? [];

describe('뷰어 bootstrap.js 캐시 키', () => {
    it('지금 vendor 에 있는 bootstrap.js 의 sha256 앞 12자를 ?v= 로 붙인다', async () => {
        const body = 'var VENDOR_V = {"marked.min.js":"2d711642b726"};';
        vendorBootstrap(body);
        expect(bootstrapTags(await publish('pub-1', 'markdown'))).toEqual([`<script src="/vendor/bootstrap.js?v=${cacheKey(body)}"></script>`]);
    });

    it('vendor 의 bootstrap.js 가 바뀌면(라이브러리 판을 올림 등) 새로 게시하는 페이지의 주소도 바뀐다', async () => {
        vendorBootstrap('var VENDOR_V = {"mermaid.min.js":"581ed7d74bd9"};');
        const before = bootstrapTags(await publish('pub-a', 'mermaid'));
        vendorBootstrap('var VENDOR_V = {"mermaid.min.js":"0123456789ab"};');
        const after = bootstrapTags(await publish('pub-b', 'mermaid'));
        expect(after).toHaveLength(1);
        expect(after).not.toEqual(before);
        expect(after[0]).toContain(`?v=${cacheKey('var VENDOR_V = {"mermaid.min.js":"0123456789ab"};')}`);
    });

    it('같은 파일이면 같은 주소 — 판이 그대로인데 브라우저 캐시를 깨지 않는다', async () => {
        vendorBootstrap('same');
        expect(bootstrapTags(await publish('pub-x', 'chart'))).toEqual(bootstrapTags(await publish('pub-y', 'csv')));
    });

    it('vendor 가 준비되지 않았으면 게시는 그대로 하고 ?v= 없이 둔다', async () => {
        expect(existsSync(join(dataDir, 'vendor'))).toBe(false);
        expect(bootstrapTags(await publish('pub-none', 'markdown'))).toEqual(['<script src="/vendor/bootstrap.js"></script>']);
    });

    it('code 종류도 렌더 종류(jsx → react)로 같은 bootstrap 을 부르고, html 종류는 bootstrap 을 쓰지 않는다', async () => {
        vendorBootstrap('b');
        expect(bootstrapTags(await publish('pub-jsx', 'code', 'jsx'))).toEqual([`<script src="/vendor/bootstrap.js?v=${cacheKey('b')}"></script>`]);
        expect(bootstrapTags(await publish('pub-html', 'html'))).toEqual([]);
    });
});
