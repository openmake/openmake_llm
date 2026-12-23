/**
 * curl 로 나가는 요청의 SSRF 검사 — 검사한 주소와 실제로 curl 이 가는 주소가 같은지.
 * python 은 받은 stdin 을 그대로 본문에 싣는 가짜 실행 파일로 대신한다.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const mockConfig = {
    IMPERSONATE_ENABLED: true, IMPERSONATE_WHITELIST: ['www.example.com'], PYTHON_BIN: '', IMPERSONATE_TARGET: 'chrome', IMPERSONATE_TIMEOUT_MS: 5000, IMPERSONATE_MAX_BYTES: 10_000,
};
jest.mock('../../config/web-scraper', () => ({ SCRAPER_CONFIG: mockConfig }));
const lookup = jest.fn();
jest.mock('node:dns/promises', () => ({ __esModule: true, default: { lookup: (...a: unknown[]) => lookup(...a) } }));

import { impersonateFetch } from '../impersonate-fetch';

let dir: string;
const PUBLIC = '93.184.216.34';
/** curl 에 넘긴 값 */
const sent = async (url: string) => { const r = await impersonateFetch(url); return r && JSON.parse(r.body) as { url: string; resolve: string }; };

beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imp-'));
    mockConfig.PYTHON_BIN = path.join(dir, 'python');
    fs.writeFileSync(mockConfig.PYTHON_BIN, `#!${process.execPath}\nlet s='';process.stdin.on('data',(d)=>s+=d).on('end',()=>console.log(JSON.stringify({status:200,body:s})));\n`, { mode: 0o755 });
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
beforeEach(() => lookup.mockReset().mockResolvedValue([{ address: PUBLIC, family: 4 }]));

it('검사한 주소의 정규형을 검사한 IP 로 고정해 보낸다', async () => {
    await expect(sent('https://www.example.com/a.json')).resolves.toMatchObject({ url: 'https://www.example.com/a.json', resolve: `www.example.com:443:${PUBLIC}` });
});

it.each([
    'https://www.example.com\\@127.0.0.1/x',
    'https://www.example.com\\@169.254.169.254/latest/meta-data',
    'https:\\\\www.example.com\\@127.0.0.1/',
])('파서마다 호스트를 다르게 읽는 주소(%s)도 검사한 호스트로만 나간다', async (url) => {
    const r = await sent(url);
    expect(r?.url).toMatch(/^https:\/\/www\.example\.com\/@/);
    expect(r?.url).not.toContain('\\');
});

it('DNS 가 준 주소 중 하나라도 내부 대역이면 나가지 않는다', async () => {
    lookup.mockResolvedValue([{ address: PUBLIC, family: 4 }, { address: '10.0.0.5', family: 4 }]);
    await expect(impersonateFetch('https://www.example.com/')).resolves.toBeNull();
});

it('허용 목록 밖 도메인은 나가지 않는다', async () => {
    await expect(impersonateFetch('https://www.example.com@evil.example/')).resolves.toBeNull();
    expect(lookup).not.toHaveBeenCalled();
});
