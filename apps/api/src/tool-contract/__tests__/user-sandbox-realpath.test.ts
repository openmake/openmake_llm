/** UserSandbox.validatePath 심링크 탈출 차단 (2026-09-02 보안 리뷰 B5 NV 후속) */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omk-sandbox-'));
jest.mock('../../config/env', () => ({ getConfig: () => ({ userDataPath: root }) }));

import { UserSandbox } from '../user-sandbox';

describe('UserSandbox.validatePath realpath', () => {
    const userRoot = path.join(root, 'u1');
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'omk-outside-'));
    beforeAll(() => {
        fs.mkdirSync(path.join(userRoot, 'workspace'), { recursive: true });
        fs.writeFileSync(path.join(userRoot, 'workspace', 'ok.txt'), 'x');
        fs.writeFileSync(path.join(outside, 'secret.txt'), 's');
        fs.symlinkSync(outside, path.join(userRoot, 'workspace', 'escape'));
        // 대상이 없는(dangling) 심링크 — existsSync 는 false 라 부모만 검사하고 통과시키던 갭
        fs.symlinkSync(path.join(outside, 'not-yet.txt'), path.join(userRoot, 'workspace', 'dangling'));
        // 링크 대상에 `..` 가 든 심링크 사슬 — 커널은 chain-out 을 outside 로, chain-in 을 workspace/sub 로 푼다.
        // Node 26.14 이전의 JS fs.realpathSync 는 `..` 를 글자로 먼저 접어 둘 다 workspace 로 풀었다.
        fs.mkdirSync(path.join(outside, 'deep'));
        fs.symlinkSync(path.join(outside, 'deep'), path.join(userRoot, 'workspace', 'hop-out'));
        fs.symlinkSync('hop-out/..', path.join(userRoot, 'workspace', 'chain-out'));
        fs.mkdirSync(path.join(userRoot, 'workspace', 'sub', 'deep'), { recursive: true });
        fs.writeFileSync(path.join(userRoot, 'workspace', 'sub', 'a.txt'), 'a');
        fs.symlinkSync(path.join(userRoot, 'workspace', 'sub', 'deep'), path.join(userRoot, 'workspace', 'hop-in'));
        fs.symlinkSync('hop-in/..', path.join(userRoot, 'workspace', 'chain-in'));
    });
    afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); });

    it('루트 안 실재 파일은 허용', () => {
        expect(UserSandbox.validatePath('u1', path.join(userRoot, 'workspace', 'ok.txt'))).toBe(true);
    });
    it('아직 없는 하위 경로도 허용(조상만 검사)', () => {
        expect(UserSandbox.validatePath('u1', path.join(userRoot, 'workspace', 'new', 'file.txt'))).toBe(true);
    });
    it('어휘적으로는 루트 안이지만 심링크가 밖을 가리키면 거부', () => {
        expect(UserSandbox.validatePath('u1', path.join(userRoot, 'workspace', 'escape', 'secret.txt'))).toBe(false);
        expect(UserSandbox.validatePath('u1', path.join(userRoot, 'workspace', 'escape'))).toBe(false);
    });
    it('대상이 없는 심링크(dangling)도 거부 — 쓰기가 링크를 따라 밖에 파일을 만드는 경로', () => {
        expect(UserSandbox.validatePath('u1', path.join(userRoot, 'workspace', 'dangling'))).toBe(false);
    });
    it('어휘적 탈출(..)은 종전대로 거부', () => {
        expect(UserSandbox.validatePath('u1', path.join(userRoot, '..', 'u2', 'x'))).toBe(false);
    });
    it('링크 대상에 .. 가 든 심링크 사슬이 밖을 가리키면 거부 — 커널 기준, Node 판과 무관 (2026-12-08)', () => {
        expect(UserSandbox.validatePath('u1', path.join(userRoot, 'workspace', 'chain-out', 'new.txt'))).toBe(false);
        expect(UserSandbox.validatePath('u1', path.join(userRoot, 'workspace', 'chain-out'))).toBe(false);
    });
    it('같은 꼴의 사슬이 안쪽을 가리키면 허용', () => {
        expect(UserSandbox.validatePath('u1', path.join(userRoot, 'workspace', 'chain-in', 'a.txt'))).toBe(true);
    });
    it('판정은 JS 판 fs.realpathSync 에 기대지 않는다 — 그것이 링크를 풀지 않아도 밖을 가리키는 링크는 거부', () => {
        // 서버 Node 판마다 JS 판의 결과가 다르므로(26.14 에서 바뀜) 커널 판(.native)만 써야 한다. JS 판을 링크를 풀지
        // 않는 가짜로 바꿔도 판정이 그대로인지 본다 — JS 판으로 되돌리면 어느 Node 에서든 여기서 걸린다.
        const nodeFs = require('fs') as typeof import('fs');
        const native = nodeFs.realpathSync.native;
        const spy = jest.spyOn(nodeFs, 'realpathSync').mockImplementation(((p: string) => p) as never);
        Object.assign(nodeFs.realpathSync, { native });
        try {
            expect(UserSandbox.validatePath('u1', path.join(userRoot, 'workspace', 'escape', 'secret.txt'))).toBe(false);
            expect(UserSandbox.validatePath('u1', path.join(userRoot, 'workspace', 'chain-out', 'new.txt'))).toBe(false);
        } finally { spy.mockRestore(); }
    });
});
