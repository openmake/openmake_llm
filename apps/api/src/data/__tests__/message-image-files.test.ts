/**
 * 사용자 메시지 첨부 이미지(225) 파일 계층 — 디코드(바이트로 형식 확인)·경로 안전·쓰기·링크·삭제. 임시 디렉토리만 쓴다.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
    decodeStorableImage, linkSessionImageFiles, listImageFilesOlderThan, maxStoredImageBytes, removeEmptyOwnerDirs,
    removeSessionImageDir, removeUserImageDir, resolveMessageImagesRoot, resolveSessionImageFile, sessionImageDir, writeSessionImageFiles,
} from '../message-image-files';
import { FILE_ATTACH_LIMITS } from '../../config/runtime-limits';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const GIF = Buffer.from('GIF89a\x01\x00', 'latin1');
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([4, 0, 0, 0]), Buffer.from('WEBPVP8 ')]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
const dataUrl = (mime: string, b: Buffer) => `data:${mime};base64,${b.toString('base64')}`;

let root: string;
const prev = process.env.CHAT_MESSAGE_IMAGES_DIR;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'omk-msgimg-files-'));
    process.env.CHAT_MESSAGE_IMAGES_DIR = root;
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
afterAll(() => { if (prev === undefined) delete process.env.CHAT_MESSAGE_IMAGES_DIR; else process.env.CHAT_MESSAGE_IMAGES_DIR = prev; });

describe('decodeStorableImage', () => {
    it('png·jpeg·gif·webp 만 받고 형식은 선언이 아니라 바이트로 정한다', () => {
        expect(decodeStorableImage(dataUrl('image/png', PNG))).toMatchObject({ mime: 'image/png', ext: 'png' });
        expect(decodeStorableImage(dataUrl('image/png', JPEG))).toMatchObject({ mime: 'image/jpeg', ext: 'jpg' });
        expect(decodeStorableImage(GIF.toString('base64'))).toMatchObject({ mime: 'image/gif', ext: 'gif' });
        expect(decodeStorableImage(dataUrl('image/webp', WEBP))).toMatchObject({ mime: 'image/webp', ext: 'webp' });
        expect(decodeStorableImage(dataUrl('image/png', PNG))?.bytes).toEqual(PNG);
    });

    it('svg·base64 아닌 data URL·주소·빈 값은 저장하지 않는다', () => {
        expect(decodeStorableImage(dataUrl('image/svg+xml', SVG))).toBeNull();
        expect(decodeStorableImage(dataUrl('image/png', SVG))).toBeNull();
        expect(decodeStorableImage('data:image/png,%89PNG')).toBeNull();
        expect(decodeStorableImage('data:image/png;base64')).toBeNull();
        expect(decodeStorableImage('https://example.com/a.png')).toBeNull();
        expect(decodeStorableImage('/api/chat/sessions/s/messages/1/images/0')).toBeNull();
        expect(decodeStorableImage('')).toBeNull();
    });

    it('원본 상한은 첨부 dataURL 상한(MAX_IMAGE_DATAURL_CHARS)의 3/4 — 넘으면 디코드 전에 거른다', () => {
        expect(maxStoredImageBytes()).toBe(Math.floor(FILE_ATTACH_LIMITS.MAX_IMAGE_DATAURL_CHARS * 3 / 4));
        const fromSpy = jest.spyOn(Buffer, 'from');
        const tooLong = 'A'.repeat(Math.ceil((maxStoredImageBytes() + 16) / 3) * 4);
        expect(decodeStorableImage(tooLong)).toBeNull();
        expect(fromSpy).not.toHaveBeenCalledWith(tooLong, 'base64');
        fromSpy.mockRestore();
    });
});

describe('경로 안전', () => {
    it('루트는 설정값, 소유자·세션 id 는 좁은 이름만 — 소유자 없음(익명)도 null', () => {
        expect(resolveMessageImagesRoot()).toBe(path.resolve(root));
        expect(sessionImageDir('u1', 'sess-1')).toBe(path.join(root, 'u1', 'sess-1'));
        for (const [o, s] of [[null, 's'], [undefined, 's'], ['', 's'], ['..', 's'], ['u/1', 's'], ['u1', '../x'], ['u1', 'a.b'], ['u1', '']] as const) {
            expect(sessionImageDir(o, s)).toBeNull();
        }
    });

    it('읽을 파일은 이름 패턴·디렉토리 안·일반 파일이어야 한다 — 심링크로 밖을 가리키면 거부', async () => {
        const dir = sessionImageDir('u1', 's1')!;
        const [ref] = await writeSessionImageFiles(dir, [decodeStorableImage(dataUrl('image/png', PNG))!]);
        expect(resolveSessionImageFile('u1', 's1', ref.file)).toBe(fs.realpathSync(path.join(dir, ref.file)));
        expect(resolveSessionImageFile('u2', 's1', ref.file)).toBeNull();
        expect(resolveSessionImageFile('u1', 's1', '../s2/x.png')).toBeNull();
        expect(resolveSessionImageFile('u1', 's1', `${'c'.repeat(32)}.png`)).toBeNull();

        const outside = path.join(root, 'secret.txt');
        fs.writeFileSync(outside, 'secret');
        const link = `${'d'.repeat(32)}.png`;
        fs.symlinkSync(outside, path.join(dir, link));
        expect(resolveSessionImageFile('u1', 's1', link)).toBeNull();
        fs.mkdirSync(path.join(dir, `${'e'.repeat(32)}.png`));
        expect(resolveSessionImageFile('u1', 's1', `${'e'.repeat(32)}.png`)).toBeNull();
    });
});

describe('쓰기·링크·삭제', () => {
    it('무작위 이름·0600 으로 쓰고 메타(크기·sha256)를 돌려준다', async () => {
        const dir = sessionImageDir('u1', 's1')!;
        const refs = await writeSessionImageFiles(dir, [decodeStorableImage(dataUrl('image/png', PNG))!, decodeStorableImage(JPEG.toString('base64'))!]);
        expect(refs.map((r) => r.mime)).toEqual(['image/png', 'image/jpeg']);
        expect(refs[0].file).toMatch(/^[a-f0-9]{32}\.png$/);
        expect(refs[0].sizeBytes).toBe(PNG.length);
        expect(refs[0].sha256).toMatch(/^[a-f0-9]{64}$/);
        expect(fs.statSync(path.join(dir, refs[0].file)).mode & 0o777).toBe(0o600);
        expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    });

    it('쓰다가 실패하면 이번에 쓴 파일을 지우고 던진다', async () => {
        const dir = sessionImageDir('u1', 's1')!;
        const good = decodeStorableImage(dataUrl('image/png', PNG))!;
        const realWrite = fs.promises.writeFile;
        let n = 0;
        const spy = jest.spyOn(fs.promises, 'writeFile').mockImplementation(async (...a: Parameters<typeof realWrite>) => {
            n += 1;
            if (n === 2) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
            return realWrite(...a);
        });
        await expect(writeSessionImageFiles(dir, [good, good])).rejects.toThrow('disk full');
        spy.mockRestore();
        expect(fs.readdirSync(dir)).toEqual([]);
    });

    it('복제 링크: 원본을 지워도 남고, 없는 원본은 missing, 이름이 틀린 것은 failed', async () => {
        const src = sessionImageDir('u1', 's1')!;
        const dst = sessionImageDir('u1', 's2')!;
        const [ref] = await writeSessionImageFiles(src, [decodeStorableImage(dataUrl('image/png', PNG))!]);
        const ghost = `${'f'.repeat(32)}.png`;
        const r = await linkSessionImageFiles(src, dst, [ref.file, ghost, '../x.png']);
        expect(r).toEqual({ linked: 1, missing: [ghost], failed: ['../x.png'] });
        expect(await linkSessionImageFiles(src, dst, [ref.file])).toEqual({ linked: 1, missing: [], failed: [] }); // 이미 있음(EEXIST)
        await removeSessionImageDir('u1', 's1');
        expect(fs.readFileSync(path.join(dst, ref.file))).toEqual(PNG);
    });

    it('세션·소유자 디렉토리 삭제는 안전한 이름일 때만', async () => {
        await writeSessionImageFiles(sessionImageDir('u1', 's1')!, [decodeStorableImage(dataUrl('image/png', PNG))!]);
        expect(await removeSessionImageDir(null, 's1')).toBe(false);
        expect(await removeSessionImageDir('u1', '..')).toBe(false);
        expect(fs.existsSync(path.join(root, 'u1', 's1'))).toBe(true);
        expect(await removeUserImageDir('..')).toBe(false);
        expect(await removeUserImageDir('u1')).toBe(true);
        expect(fs.existsSync(path.join(root, 'u1'))).toBe(false);
        expect(fs.existsSync(root)).toBe(true);
    });

    it('스윕 목록: cutoff 보다 오래된 저장 파일만, 빈 소유자 디렉토리는 cutoff 보다 오래됐을 때만 지운다', async () => {
        const dir = sessionImageDir('u1', 's1')!;
        const [ref] = await writeSessionImageFiles(dir, [decodeStorableImage(dataUrl('image/png', PNG))!]);
        fs.writeFileSync(path.join(dir, 'note.txt'), 'x');
        expect(listImageFilesOlderThan(dir, Date.now() - 60_000)).toEqual([]);
        expect(listImageFilesOlderThan(dir, Date.now() + 60_000)).toEqual([ref.file]);

        fs.mkdirSync(path.join(root, 'empty-owner'));
        removeEmptyOwnerDirs(Date.now() - 60_000);
        expect(fs.existsSync(path.join(root, 'empty-owner'))).toBe(true);
        removeEmptyOwnerDirs(Date.now() + 60_000);
        expect(fs.existsSync(path.join(root, 'empty-owner'))).toBe(false);
        expect(fs.existsSync(path.join(root, 'u1'))).toBe(true); // 비어 있지 않음
    });
});
