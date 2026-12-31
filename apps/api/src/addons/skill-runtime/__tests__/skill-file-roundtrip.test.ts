/**
 * 내보낸 스킬 파일과 게시 묶음을 이 서버의 설치가 다시 읽는다 — 저장된 머리말이 왕복에서 남는지 본다.
 */
jest.mock('../skill-manager', () => ({ getSkillManager: jest.fn() }));
jest.mock('../../../runtime-ports/tool-runtime', () => ({
    getToolRuntime: () => ({ listLLMTools: async () => TOOLS.map((name) => ({ function: { name } })) }),
}));

import { exportSkill } from '../routes/skills-export';
import { getSkillManager } from '../skill-manager';
import { parseManifestTriggers } from '../../../agents/manifest-triggers';
import type { ExportSkill } from '../../../runtime-ports/component-stores';
import { frontmatter } from '../../../runtime-ports/skill-file';
import { buildPluginBundle } from '../../../services/marketplace/plugin-bundle-builder';
import { prepareSkillContent } from '../../../install/skill-content';

const TOOLS = ['web_search', 'notes::write', 'run_code'];

const BODY = '# 절차\n\n입력을 읽고 표로 정리한 뒤 결과를 알린다.';
const row = (over: Partial<ExportSkill> = {}): ExportSkill =>
    ({ id: 's1', name: '표 정리', description: '표를 정리한다', content: BODY, category: 'data', manifest_meta: null, version: null, tool_bindings: [], ...over });

/** GET /:skillId/export 가 내려주는 글 — viewer 는 받는 사람(소유자는 3) */
async function exported(s: ExportSkill, viewer = { id: '3', role: 'user' }): Promise<string> {
    (getSkillManager as jest.Mock).mockReturnValue({ getSkillById: async () => ({
        id: s.id, name: s.name, description: s.description ?? '', content: s.content, category: s.category ?? 'general',
        createdBy: '3', isPublic: true, manifestMeta: s.manifest_meta ?? undefined,
    }), getFileRecord: async () => ({ version: s.version, tool_bindings: s.tool_bindings }) });
    let sent = '';
    const res = { setHeader: () => res, send: (b: string) => { sent = b; return res; } };
    await exportSkill({ params: { skillId: s.id }, user: viewer } as never, res as never);
    return sent;
}
function published(s: ExportSkill): string {
    const { files } = buildPluginBundle({ pluginName: 'pack', skills: [s], assets: [], agents: [], mcpServers: [] });
    return String(files.find((f) => f.path.endsWith('/SKILL.md'))!.content);
}
/** 설치가 읽어 저장할 것 */
async function installed(file: string) {
    const warnings: string[] = [];
    const { validation, adapted } = await prepareSkillContent(file, 'SKILL.md', 'pack', warnings, '3');
    return { manifest: validation.manifest, front: validation.raw_frontmatter, body: validation.prompt_md, content: adapted.content, modelInvocation: adapted.modelInvocation, warnings };
}
const WAYS: Array<[string, (s: ExportSkill) => Promise<string>]> = [['내보내기', exported], ['게시 묶음', async (s) => published(s)]];

describe.each(WAYS)('%s → 설치', (_way, write) => {
    it('이름·설명·분류·본문이 그대로 돌아온다', async () => {
        const back = await installed(await write(row()));
        expect(back.manifest).toMatchObject({ name: '표 정리', description: '표를 정리한다', category: 'data' });
        expect(back).toMatchObject({ body: BODY, modelInvocation: 'enabled', warnings: [] });
        expect(back.front).not.toHaveProperty('disable-model-invocation');
    });

    it('사용자만 부르는 스킬은 왕복 뒤에도 사용자만 부른다 — 새 자리와 옛 자리', async () => {
        for (const manifest_meta of [{ modelInvocation: 'disabled' }, { compat: { upstreamFrontmatter: { 'disable-model-invocation': 'true' } } }]) {
            expect((await installed(await write(row({ manifest_meta })))).modelInvocation).toBe('disabled');
        }
    });

    it('저장된 호환 필드·태그·적용 상황이 남고, 훅과 모르는 필드는 옮기지 않는다', async () => {
        const upstreamFrontmatter = { 'allowed-tools': 'Read, Bash(git:*)', 'argument-hint': '[파일]', license: 'MIT', hooks: { PreToolUse: [] }, 'x-internal': 'v' };
        const { front } = await installed(await write(row({ manifest_meta: { tags: ['표', 7], triggers: ['정리', ' 표 '], compat: { upstreamFrontmatter } } })));
        expect(front).toEqual({
            name: '표 정리', description: '표를 정리한다', category: 'data', version: '1.0.0',
            'allowed-tools': 'Read, Bash(git:*)', 'argument-hint': '[파일]', license: 'MIT', tags: ['표'], triggers: ['정리', '표'],
        });
        expect(parseManifestTriggers(frontmatter(front))).toEqual(['정리', '표']);
    });

    it('설치 때 붙인 안내는 빼고 내보내, 다시 설치해도 하나만 붙는다', async () => {
        const upstream = `---\nname: a\ndescription: 설명\nallowed-tools: Read\n---\n${BODY}`;
        const first = await prepareSkillContent(upstream, 'SKILL.md', 'pack', [], '3');
        expect(first.adapted.compat?.note).toBeTruthy();
        const back = await installed(await write(row({ content: first.adapted.content, manifest_meta: { compat: first.adapted.compat } })));
        expect(back).toMatchObject({ body: BODY, content: first.adapted.content });
    });

    it('빈 설명·긴 이름과 분류·본문에 남은 머리말도 읽을 수 있는 파일이 된다', async () => {
        const back = await installed(await write(row({ name: 'ㄱ'.repeat(200), description: ' ', category: 'c'.repeat(100), content: `---\nname: old\n---\n${BODY}` })));
        expect(back.manifest.name).toBe('ㄱ'.repeat(128));
        expect(back.manifest).toMatchObject({ description: 'ㄱ'.repeat(200), category: 'c'.repeat(64) });
        expect(back.body).toBe(BODY);
    });

    it.each([
        ['글', '---\n첫 단락이다.\n---\n끝'], ['목록', '---\n- a\n- b\n---\n끝'], ['날짜', '---\n2026-01-01\n---\n끝맺는다'],
        ['콜론이 든 글', '---\n주의: 입력을 먼저 본다\n---\n끝'], ['YAML 이 아닌 글', '---\na: [\n---\n끝맺는다'],
    ])('가로줄로 시작하는 본문은 깎지 않는다 — %s', async (_what, content) => {
        expect((await installed(await write(row({ content })))).body).toBe(content);
    });

    it.each(['name: old', 'description: 옛 설명', 'allowed-tools: Read\ntitle: x', 'triggers: [a]'])('본문에 남은 옛 머리말은 벗긴다 — %s', async (old) => {
        expect((await installed(await write(row({ content: `---\n${old}\n---\n${BODY}` })))).body).toBe(BODY);
    });

    it.each([
        ['닫는 줄 뒤에 글이 이어진다', '---\nname: 예시\n---이하 설명이 이어진다'],
        ['닫는 줄 뒤에 아무것도 없다', '---\nname: 예시\n---'],
        ['닫는 줄이 네 개다', '---\nname: 예시\n----\n이어지는 설명'],
        ['닫는 줄이 없다', '---\nname: 예시\n이어지는 설명'],
        ['머리말이 첫 줄이 아니다', '첫 줄\n---\nname: 예시\n---\n설명'],
        ['가로줄로 시작하고 끝난다', '---\n\n첫 단락\n\n---\n\n끝 단락\n\n---'],
        ['목록', '- name: a\n- name: b\n\n---\n끝'],
        ['CRLF 가로줄', '---\r\n- a\r\n---\r\n끝맺는다'],
        ['CRLF, 닫는 줄 뒤에 글', '---\r\nname: 예시\r\n---이하 설명'],
    ])('설치가 머리말로 읽지 않는 본문은 앞뒤 빈 줄이 있어도 그대로다 — %s', async (_what, content) => {
        for (const stored of [content, `\n\n${content}\n\n`, `\r\n${content}\r\n`, `\uFEFF${content}`]) {
            const back = await installed(await write(row({ content: stored })));
            expect(back).toMatchObject({ body: content, manifest: { name: '표 정리', description: '표를 정리한다' } });
        }
    });

    it.each([['LF', '\n'], ['CRLF', '\r\n']])('앞에 빈 줄이 있는 옛 머리말도 벗겨 머리말은 하나다 — %s', async (_what, eol) => {
        const old = ['---', 'name: old', '---', '첫 줄이다. 그리고', '둘째 줄이다.'].join(eol);
        for (const lead of ['', eol, eol + eol, ` ${eol}`, '\uFEFF']) {
            const file = await write(row({ content: lead + old + eol }));
            expect((await installed(file)).body).toBe(`첫 줄이다. 그리고${eol}둘째 줄이다.`);
            expect(file).not.toContain('name: old');
        }
    });

    it('설치 안내는 맨 앞의 것만 뗀다 — 본문 가운데의 같은 글은 인용이다', async () => {
        const note = '> 호환 안내: $& 도구를 바꿔 부른다';
        const meta = { compat: { note } };
        const quoted = `# 절차\n\n${note}\n\n위의 글을 인용했다.`;
        const sameLength = `${'가'.repeat(note.length)}\n\n${note}\n\n끝`;
        const cases: Array<[string, string]> = [
            [sameLength, sameLength], [quoted, quoted], [`${note}\n\n${quoted}`, quoted], [`\n${note}\n\n\n${quoted}\n`, quoted],
            [`${note}\n\n---\nname: old\n---\n${quoted}`, quoted], [`${note} 뒤에 글이 이어진다`, `${note} 뒤에 글이 이어진다`],
        ];
        for (const [content, body] of cases) {
            expect((await installed(await write(row({ content, manifest_meta: meta })))).body).toBe(body);
        }
    });

    it('줄 끝이 CRLF 로 바뀐 본문에서도 맨 앞의 설치 안내를 뗀다', async () => {
        const note = '> 호환 안내\n> 도구를 바꿔 부른다';
        const crlf = (s: string) => s.replaceAll('\n', '\r\n');
        for (const content of [`${note}\r\n\r\n${BODY}`, `${crlf(note)}\r\n\r\n${BODY}`, crlf(`${note}\n\n${BODY}`)]) {
            const { body } = await installed(await write(row({ content, manifest_meta: { compat: { note } } })));
            expect(body.replaceAll('\r\n', '\n')).toBe(BODY);
        }
    });

    it('본문이 설치 안내뿐이면 안내를 싣지 않는다', async () => {
        const note = '> 호환 안내: 도구를 바꿔 부른다';
        for (const content of [note, `${note}\n\n`, `\r\n${note}\r\n\r\n`]) {
            const file = await write(row({ content, manifest_meta: { compat: { note } } }));
            expect(file).not.toContain('호환 안내');
            expect(file).toMatch(/\n---\n\s*$/);
        }
    });

    it('목록의 항목은 YAML 로 읽어도, 실행 때의 읽기로 읽어도 같다', async () => {
        const items = ['보고서\n작성', '요약', '콜론: 값', "it's", "it's: x", 'a "b"', '"통째"', "'작은'", '끝"', '#해시', '- 대시', '[x], y', 'a #b', 'yes', '123', '역\\n빗금', '탭\t값', '\u2028x\r\n', '👍', ' \n '];
        const want = ['보고서 작성', '요약', '콜론: 값', "it's", "it's: x", 'a "b"', '"통째"', "'작은'", '끝"', '#해시', '- 대시', '[x], y', 'a #b', 'yes', '123', '역\\n빗금', '탭 값', 'x', '👍'];
        const file = await write(row({ manifest_meta: { triggers: items, tags: items, compat: { upstreamFrontmatter: { 'allowed-tools': items } } } }));
        const { front } = await installed(file);
        expect(front).toMatchObject({ triggers: want, tags: want, 'allowed-tools': want });
        expect(parseManifestTriggers(file)).toEqual(want);
    });

    it('어느 따옴표로도 쓸 수 없는 항목은 작은따옴표만 바꿔 둘이 같게 읽는다', async () => {
        const file = await write(row({ manifest_meta: { triggers: [`it's "x": y`, '다음'] } }));
        const want = ['it’s "x": y', '다음'];
        expect((await installed(file)).front.triggers).toEqual(want);
        expect(parseManifestTriggers(file)).toEqual(want);
    });

    it('도구 사용 규칙이 그대로 돌아온다 — 쓰지 않는 도구와 인자 모양까지', async () => {
        const argsSchema = { type: 'object', properties: { q: { description: '첫 줄\n---\ntriggers:\n  - x' } } };
        const file = await write(row({ tool_bindings: [
            { toolName: 'notes::write', mode: 'denied', argsSchema: null },
            { toolName: 'run_code', mode: 'allowed', argsSchema: null },
            { toolName: 'web_search', mode: 'required', argsSchema },
        ] }));
        const back = await installed(file);
        expect(back.manifest.tool_bindings).toEqual([
            { tool_name: 'notes::write', mode: 'denied' },
            { tool_name: 'run_code', mode: 'allowed' },
            { tool_name: 'web_search', mode: 'required', args_schema: argsSchema },
        ]);
        expect(back.body).toBe(BODY);
        expect(parseManifestTriggers(file)).toEqual([]);
    });

    it('도구 사용 규칙이 없으면 필드를 쓰지 않는다', async () => {
        expect((await installed(await write(row()))).front).not.toHaveProperty('tool_bindings');
    });

    it.each([['0.45.0-dev.0', '0.45.0-dev.0'], ['2.1.0+b7', '2.1.0+b7'], ['3.0.1', '3.0.1'], ['v2', '1.0.0'], ['2', '1.0.0'], [null, '1.0.0']])('판 번호 %s → %s', async (version, want) => {
        expect((await installed(await write(row({ version, manifest_meta: { version: '1.0' } })))).manifest.version).toBe(want);
    });
});

it('남의 공개 스킬을 받으면 어디서 왔는지는 빠지고, 사용자만 부른다는 표시는 남는다', async () => {
    const s = row({ manifest_meta: { tags: ['표'], compat: { upstreamFrontmatter: { author: '만든이', homepage: 'https://example.com', 'disable-model-invocation': true } } } });
    const { front, modelInvocation } = await installed(await exported(s, { id: '7', role: 'user' }));
    expect(modelInvocation).toBe('disabled');
    expect(Object.keys(front).sort()).toEqual(['category', 'description', 'disable-model-invocation', 'name', 'version']);
    expect((await installed(await exported(s))).front).toMatchObject({ author: '만든이', homepage: 'https://example.com', tags: ['표'] });
});

it('남의 공개 스킬을 받아도 설치 때 붙인 안내는 빠지고, 출처는 싣지 않는다', async () => {
    const upstream = `---\nname: a\ndescription: 설명\nallowed-tools: Read\nauthor: 만든이\n---\n${BODY}`;
    const { adapted } = await prepareSkillContent(upstream, 'SKILL.md', 'pack', [], '3');
    const file = await exported(row({ content: adapted.content, manifest_meta: { compat: adapted.compat } }), { id: '7', role: 'user' });
    expect(adapted.content).not.toBe(BODY);
    expect(await installed(file)).toMatchObject({ body: BODY, content: BODY });
    expect(file).not.toMatch(/만든이|allowed-tools|호환 안내/);
});

it('남의 공개 스킬을 받아도 도구 사용 규칙은 남는다', async () => {
    const file = await exported(row({ tool_bindings: [{ toolName: 'run_code', mode: 'denied', argsSchema: null }] }), { id: '7', role: 'user' });
    expect((await installed(file)).manifest.tool_bindings).toEqual([{ tool_name: 'run_code', mode: 'denied' }]);
});

it('판과 도구 사용 규칙을 읽지 못하면 파일을 주지 않는다', async () => {
    (getSkillManager as jest.Mock).mockReturnValue({
        getSkillById: async () => ({ id: 's1', name: 'a', description: 'd', content: BODY, category: 'general' }),
        getFileRecord: async () => { throw new Error('db'); },
    });
    const send = jest.fn();
    await expect(exportSkill({ params: { skillId: 's1' }, user: { id: '3', role: 'user' } } as never, { setHeader: jest.fn(), send } as never)).rejects.toThrow('db');
    expect(send).not.toHaveBeenCalled();
});
