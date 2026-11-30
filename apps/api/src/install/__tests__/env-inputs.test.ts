/**
 * 적어 둔 환경변수 값 → 입력 칸. 예시로 적은 값은 실제 값으로 쓰지 않고, 사용자가 넣은 실제 값은 건드리지 않는다.
 */
import { EXAMPLE_ARG_RE } from '../../config/install-source';
import { documentedEnv, pastedEnv } from '../env-inputs';

const asked = (value: string): boolean => 'K' in pastedEnv({ K: value }).userConfig;

describe('예시 값', () => {
    it.each([
        '', '  ', '<token>', '<your token>', '<당신의 키>', 'https://<your domain>/wiki', 'YOUR_API_KEY', 'your-api-key-here', 'your.email@company.com',
        'sk-xxxxxxxx', 'ntn_****', 'sk-...', '…', '...', '${MY_TOKEN}', '${env:MY_TOKEN}', '$MY_TOKEN', '%MY_TOKEN%', '{{ token }}',
        'https://api.example.com', 'placeholder', 'changeme', 'change-me', 'CHANGE_ME', 'REPLACE_ME', 'replace with your key', 'insert-key', 'paste key here', 'TODO',
    ])('%j 는 입력 칸이 된다', (value) => expect(asked(value)).toBe(true));

    it.each([
        'real-value-123', 'ghp_0aB1cD2eF3', 'sk-proj-Zx9', 'true', '0', 'info', 'replace', 'insert,update', 'todo,calendar', 'MODE:todo',
        'Acme <onboarding@acme.dev>', '/data/**', 'https://h.dev/%EA%B0%80', '$2b$10$abc', 'a<2,>1', '${CLAUDE_PLUGIN_DATA}', '${CLAUDE_PLUGIN_DATA}/db.sqlite',
        'postgresql://me:pw@db.acme.dev/app', 'https://yourcompany.dev', 'there', 'heredity',
    ])('%j 는 실제 값이다', (value) => expect(asked(value)).toBe(false));
});

describe('실행 인자·주소의 예시', () => {
    const found = (arg: string): string[] => [...arg.matchAll(EXAMPLE_ARG_RE)].map((m) => m[0]);
    it.each([
        ['--figma-api-key=YOUR-KEY', ['YOUR-KEY']], ['--project-ref=<project-ref>', ['<project-ref>']], ['https://mcp.acme.dev/mcp?key=<your key>', ['<your key>']],
        ['{{token}}', ['{{token}}']], ['...', ['...']], ['--key=xxxxx', ['xxxxx']], ['ntn_****', ['****']],
    ])('%s', (arg, expected) => expect(found(arg)).toEqual(expected));
    it.each([
        '-y', '@playwright/mcp@1.2.3', 'todo-mcp', 'mcp-server-example', '@acme/placeholder@1.0.0', 'mcp[cli]>=1.2,<2', 'foo<2,>=1', '--glob=**/*.ts', 'postgresql://localhost/db',
        '--from', 'https://mcp.acme.dev/mcp',
    ])('%s 는 예시가 아니다', (arg) => expect(found(arg)).toEqual([]));
});

describe('꼭 필요한 값', () => {
    const required = (r: ReturnType<typeof pastedEnv>): string[] => Object.keys(r.userConfig).filter((k) => r.userConfig[k].required);
    it.each([
        [{ API_KEY: '<key>', SITE: 'your-site' }, ['API_KEY']],
        [{ SITE: 'your-site', LOG: 'info' }, ['SITE']],
        [{ A_TOKEN: '<a>', B_TOKEN: '<b>' }, []],
        [{ SITE: 'your-site', HOST: 'your-host' }, []],
        [{ A_TOKEN: 'real-1', B_TOKEN: '<b>' }, ['B_TOKEN']],
    ])('%j → %j — 하나로 정해질 때만', (env, expected) => expect(required(pastedEnv(env))).toEqual(expected));
});

it('문서의 비밀 값 자리는 적힌 값과 상관없이 입력 칸이고, 비밀이 아닌 값은 적힌 대로다', () => {
    expect(documentedEnv({ API_KEY: 'abc123', LOG: 'info', SITE: 'your-site' })).toEqual({
        env: { API_KEY: '${user_config.API_KEY}', LOG: 'info', SITE: '${user_config.SITE}' },
        userConfig: { API_KEY: { title: 'API_KEY', sensitive: true, required: true }, SITE: { title: 'SITE', sensitive: false, required: false } },
    });
});

it('붙여 넣은 값은 예시만 입력 칸이 되고, 그 칸은 모두 비밀이다', () => {
    expect(pastedEnv({ API_KEY: 'abc123', SITE: 'your-site' })).toEqual({
        env: { API_KEY: 'abc123', SITE: '${user_config.SITE}' }, userConfig: { SITE: { title: 'SITE', sensitive: true, required: true } },
    });
    expect([pastedEnv(), documentedEnv(undefined)]).toEqual([{ env: {}, userConfig: {} }, { env: {}, userConfig: {} }]);
});
