/**
 * 불러온 스킬의 파일을 작업 공간에 놓기 — 저장소에서의 자리를 지키고, 스킬 폴더 밖으로 나가지 않는다.
 */
import { runWithToolMediaSink } from '../../../utils/tool-media-sink';
import { placeSkillFiles, skillPlace, type SkillFile } from '../skill-workspace';

const SKILL = { id: 'user-skill-0a1b2c3d-4e5f', name: 'Brainstorming: Ideas', updatedAt: new Date('2026-12-01T00:00:00Z'), manifestMeta: { gitPath: 'skills/brainstorming/SKILL.md' } };
const ROOT = '.skills/brainstorming-ideas-3d4e5f';
const MARKER = `${ROOT}/.placed`;
const VERSION = '2026-12-01T00:00:00.000Z';
const file = (path: string, text = path): SkillFile => ({ path, content: Buffer.from(text) });

function inWorkspace<T>(fn: () => Promise<T>, opts: { workspace?: boolean; failOn?: string; before?: Record<string, string> } = {}): Promise<{ out: T; written: Record<string, string> }> {
    const written: Record<string, string> = {};
    return runWithToolMediaSink({
        workspace: opts.workspace ?? true,
        read: async (p) => { const had = opts.before?.[p]; if (had === undefined) throw new Error('없음'); return had; },
        save: async (p, data) => { if (p === opts.failOn) throw new Error('workspace 디스크 쿼터 초과'); written[p] = data.toString('utf8'); },
    }, fn).then((out) => ({ out, written }));
}

it('스킬 폴더 기준 상대 경로 그대로 놓는다 — 번들의 다른 자리를 가리켜도', async () => {
    const { out, written } = await inWorkspace(() => placeSkillFiles(SKILL, async () => [file('scripts/start.sh', 'echo hi'), file('../../CONNECTORS.md')]));
    expect(out).toEqual({ root: ROOT, dir: `${ROOT}/skills/brainstorming` });
    expect(written).toEqual({
        '.skills/.gitignore': '*\n',
        [`${ROOT}/skills/brainstorming/scripts/start.sh`]: 'echo hi',
        [`${ROOT}/CONNECTORS.md`]: '../../CONNECTORS.md',
        [MARKER]: VERSION,
    });
    // 다 놓은 뒤에 적는다
    expect(Object.keys(written).pop()).toBe(MARKER);
});

it('`#!` 로 시작하는 파일은 실행 권한을 주어 놓는다', async () => {
    const executable: string[] = [];
    const plain: string[] = [];
    await runWithToolMediaSink({
        workspace: true, save: async (p) => { plain.push(p); }, saveExecutable: async (p) => { executable.push(p); },
    }, () => placeSkillFiles(SKILL, async () => [file('scripts/task-start', '#!/usr/bin/env bash\necho hi'), file('a.md', '# 제목'), file('empty', '')]));
    const dir = `${ROOT}/skills/brainstorming`;
    expect(executable).toEqual([`${dir}/scripts/task-start`]);
    expect(plain).toEqual(['.skills/.gitignore', `${dir}/a.md`, `${dir}/empty`, MARKER]);
});

it('이미 놓은 판이면 읽지도 다시 쓰지도 않는다 — 작업이 고친 파일을 덮어쓰지 않는다', async () => {
    const read = jest.fn(async () => [file('scripts/start.sh')]);
    const same = await inWorkspace(() => placeSkillFiles(SKILL, read), { before: { [MARKER]: VERSION } });
    expect(same).toEqual({ out: { root: ROOT, dir: `${ROOT}/skills/brainstorming` }, written: {} });
    expect(read).not.toHaveBeenCalled();
    // 스킬이 바뀌었으면 다시 놓는다
    const newer = await inWorkspace(() => placeSkillFiles({ ...SKILL, updatedAt: new Date('2026-12-02T00:00:00Z') }, read), { before: { [MARKER]: VERSION } });
    expect(Object.keys(newer.written)).toEqual(['.skills/.gitignore', `${ROOT}/skills/brainstorming/scripts/start.sh`, MARKER]);
    expect(newer.written[MARKER]).toBe('2026-12-02T00:00:00.000Z');
});

it('놓다가 실패한 것은 다 놓은 것으로 치지 않는다', async () => {
    const { written } = await inWorkspace(() => placeSkillFiles(SKILL, async () => [file('a.md'), file('b.md')]), { failOn: `${ROOT}/skills/brainstorming/b.md` });
    expect(written[MARKER]).toBeUndefined();
});

it('번들 폴더 밖을 가리키는 경로는 쓰지 않는다', async () => {
    const { written } = await inWorkspace(() => placeSkillFiles(SKILL, async () => [file('../../../other/x.sh'), file('../../../../../etc/passwd'), file('ok.md')]));
    expect(Object.keys(written)).toEqual(['.skills/.gitignore', `${ROOT}/skills/brainstorming/ok.md`, MARKER]);
});

it('딸린 파일이 없으면 아무것도 쓰지 않는다', async () => {
    const { out, written } = await inWorkspace(() => placeSkillFiles(SKILL, async () => []));
    expect([out, written]).toEqual([null, {}]);
});

it('작업 공간이 없으면(채팅·로컬 실행) 파일을 읽지도 않는다', async () => {
    const read = jest.fn(async () => [file('a.md')]);
    expect(await placeSkillFiles(SKILL, read)).toBeNull();
    expect((await inWorkspace(() => placeSkillFiles(SKILL, read), { workspace: false })).out).toBeNull();
    expect(read).not.toHaveBeenCalled();
});

it('놓다가 실패하면 null — 스킬 불러오기는 계속된다', async () => {
    const { out } = await inWorkspace(() => placeSkillFiles(SKILL, async () => [file('a.md'), file('b.md')]), { failOn: `${ROOT}/skills/brainstorming/b.md` });
    expect(out).toBeNull();
    expect((await inWorkspace(() => placeSkillFiles(SKILL, async () => { throw new Error('db down'); }))).out).toBeNull();
});

it('저장소 하위 폴더에 있는 플러그인은 그 폴더가 번들 폴더다', () => {
    const at = (manifestMeta: Record<string, unknown>) => skillPlace({ id: 'x-123456', name: 'doc', manifestMeta });
    expect(at({ gitPath: 'plugins/docs/commands/doc.md', bundleRoot: 'plugins/docs/' })).toEqual({ root: '.skills/doc-123456', dir: '.skills/doc-123456/commands' });
    // 그 폴더의 스킬이 아니면 쓰지 않는다
    for (const bundleRoot of ['plugins/other/', 3, undefined]) {
        expect(at({ gitPath: 'plugins/docs/commands/doc.md', bundleRoot }).dir).toBe('.skills/doc-123456/plugins/docs/commands');
    }
});

it('이름이 같은 스킬은 다른 자리에, 경로를 모르는 스킬은 자기 폴더 바로 아래에 놓는다', () => {
    expect(skillPlace({ ...SKILL, id: 'user-skill-ffffff' }).root).not.toBe(ROOT);
    expect(skillPlace({ id: 'x-123456', name: '보고서 작성' })).toEqual({ root: '.skills/skill-123456', dir: '.skills/skill-123456' });
    for (const gitPath of ['SKILL.md', '../../../x/SKILL.md', '../skill-1234567/SKILL.md', 3]) {
        expect(skillPlace({ id: 'x-123456', name: '보고서', manifestMeta: { gitPath } }).dir).toBe('.skills/skill-123456');
    }
});
