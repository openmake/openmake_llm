/** 카탈로그 템플릿 → 설치할 서버 — 실행 인자 렌더·입력 칸. DB 없이. */
import type { StoreDb } from '../../../../runtime-ports/component-stores';
import { renderServerTemplate } from '../../data/mcp-server-template';

const template = (over: Record<string, unknown> = {}) => ({
    id: 'mcp-docs', display_name: 'Docs', description: '문서', transport_type: 'stdio', command_template: 'npx -y docs-mcp@1.0.0',
    args_schema: { required: ['region'], properties: { region: { type: 'string' }, verbose: { type: 'boolean' } } },
    env_schema: { required: ['DOCS_KEY'], properties: { DOCS_KEY: { secret: true, title: '키' }, HOME: { default: '/cache' }, NODE_OPTIONS: { default: '-r /x' } } },
    is_enabled: true, ...over,
});
const render = (row: object | null, args: Record<string, string> = {}) =>
    renderServerTemplate({ query: async () => ({ rows: row ? [row] : [] }) } as unknown as StoreDb, 'mcp-docs', args);

it('명령의 첫 토큰은 실행기, 나머지와 사용자 인자(--k=v)는 인자가 된다', async () => {
    expect(await render(template(), { region: 'kr', verbose: 'true' })).toMatchObject({
        id: 'mcp-docs', transport: 'stdio', command: 'npx', args: ['-y', 'docs-mcp@1.0.0', '--region=kr', '--verbose=true'], url: null,
    });
});

it('접속 값 칸 — 비밀·필수·기본값, 실행 환경을 바꾸는 키는 뺀다', async () => {
    expect((await render(template(), { region: 'kr' }))!.inputs).toEqual([
        { key: 'DOCS_KEY', title: '키', sensitive: true, required: true },
        { key: 'HOME', sensitive: false, required: false, defaultValue: '/cache' },
    ]);
});

it('원격 — 주소의 자리를 채우고 명령·인자는 없다', async () => {
    const row = template({ transport_type: 'streamable-http', command_template: null, url_template: 'https://{region}.example.com/mcp', env_schema: {} });
    expect(await render(row, { region: 'a b' })).toMatchObject({ transport: 'streamable-http', command: null, args: [], url: 'https://a%20b.example.com/mcp', inputs: [] });
});

it('없거나 꺼진 항목은 null', async () => {
    expect(await render(null)).toBeNull();
});

it.each([
    ['선언하지 않은 인자', { region: 'kr', eval: 'x' }, /eval/],
    ['필수 인자 누락', {}, /region/],
    ['옵션처럼 보이는 값', { region: '-x' }, /region/],
    ['공백이 든 값', { region: 'a b' }, /region/],
])('%s 은 거절한다', async (_title, args, message) => {
    const e = await render(template(), args as Record<string, string>).catch((x: unknown) => x as Error);
    expect(e).toMatchObject({ name: 'McpCatalogInputError', message: expect.stringMatching(message) });
});
