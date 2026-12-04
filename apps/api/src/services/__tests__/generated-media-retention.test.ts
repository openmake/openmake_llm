/**
 * 생성 미디어 보존 스윕(reapStaleGeneratedMedia) — 실제 임시 디렉토리, 소유 레코드 저장소만 대역.
 *  - TTL 이 지난 파일은 지우고 삭제 표시(markDeleted)한다
 *  - TTL 안이라도 삭제 표시된 행의 파일은 지운다(계정 삭제 때 바로 지우지 못한 파일의 뒤처리) — 살아 있는 파일·레코드 없는 파일은 둔다
 *  - 하위 디렉토리(reports/ 예약 리포트 게시)는 건드리지 않는다
 *  - DB 조회가 실패해도 던지지 않는다(다음 주기 재시도)
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
const mockDeleted = new Set<string>();
const mockMarked: string[][] = [];
let mockLookupFails = false;
jest.mock('../../data/repositories/generated-artifacts-repo', () => ({
    GeneratedArtifactsRepository: class {
        async markDeleted(names: string[]) { mockMarked.push(names); return names.length; }
        async listDeletedAmong(names: string[]) {
            if (mockLookupFails) throw new Error('db down');
            return names.filter((n) => mockDeleted.has(n));
        }
    },
}));

import { reapStaleGeneratedMedia } from '../generated-media-retention';
import { GENERATED_MEDIA_RETENTION } from '../../config/capabilities';

let scratch: string;
let publicDir: string;
let privateDir: string;
const prevPrivateDir = process.env.GENERATED_PRIVATE_DIR;

const put = (dir: string, name: string, ageMs = 0) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, name);
    if (ageMs > 0) { const t = (Date.now() - ageMs) / 1000; fs.utimesSync(p, t, t); }
};
const has = (dir: string, name: string) => fs.existsSync(path.join(dir, name));

beforeEach(() => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'gen-retention-test-'));
    publicDir = path.join(scratch, 'public');
    privateDir = path.join(scratch, 'private');
    fs.mkdirSync(publicDir); fs.mkdirSync(privateDir);
    process.env.GENERATED_PRIVATE_DIR = privateDir; // removeGeneratedFiles(locateGeneratedFile)가 같은 비공개 디렉토리를 본다
    mockDeleted.clear(); mockMarked.length = 0; mockLookupFails = false;
});

afterEach(() => {
    fs.rmSync(scratch, { recursive: true, force: true });
    if (prevPrivateDir === undefined) delete process.env.GENERATED_PRIVATE_DIR; else process.env.GENERATED_PRIVATE_DIR = prevPrivateDir;
});

describe('reapStaleGeneratedMedia', () => {
    it('TTL 이 지난 파일은 지우고 삭제 표시한다 — 하위 디렉토리(reports/)는 건드리지 않는다', async () => {
        put(privateDir, 'old.png', GENERATED_MEDIA_RETENTION.TTL_MS + 60_000);
        put(privateDir, 'new.png');
        fs.mkdirSync(path.join(publicDir, 'reports', 'daily'), { recursive: true });
        fs.writeFileSync(path.join(publicDir, 'reports', 'daily', 'latest.html'), 'r');

        const r = reapStaleGeneratedMedia(Date.now(), publicDir, privateDir);
        expect({ scanned: r.scanned, removed: r.removed }).toEqual({ scanned: 2, removed: 1 });
        await r.settled;
        expect({ old: has(privateDir, 'old.png'), fresh: has(privateDir, 'new.png') }).toEqual({ old: false, fresh: true });
        expect(mockMarked).toEqual([['old.png']]);
        expect(fs.existsSync(path.join(publicDir, 'reports', 'daily', 'latest.html'))).toBe(true);
    });

    it('TTL 안이라도 삭제 표시된 행의 파일은 지운다 — 살아 있는 파일은 둔다', async () => {
        put(privateDir, 'deleted-account.png');
        put(privateDir, 'live.png');
        mockDeleted.add('deleted-account.png');

        const r = reapStaleGeneratedMedia(Date.now(), publicDir, privateDir);
        expect(r.removed).toBe(0);
        await r.settled;
        expect({ deleted: has(privateDir, 'deleted-account.png'), live: has(privateDir, 'live.png') }).toEqual({ deleted: false, live: true });
        expect(mockMarked).toEqual([]);
    });

    it('삭제 표시 조회가 실패해도 던지지 않고 파일은 그대로(다음 주기 재시도)', async () => {
        put(privateDir, 'deleted-account.png');
        mockDeleted.add('deleted-account.png');
        mockLookupFails = true;

        const r = reapStaleGeneratedMedia(Date.now(), publicDir, privateDir);
        await expect(r.settled).resolves.toBeUndefined();
        expect(has(privateDir, 'deleted-account.png')).toBe(true);
    });
});
