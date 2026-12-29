/**
 * redactText — 공유용 정화 규칙 + **회귀 코퍼스**.
 *
 * 코퍼스는 운영 `agent_task_steps` 에서 실제로 뽑은 문자열이다(2026-08-26). 규칙을 손볼 때
 * 이 케이스들이 계속 통과해야 한다 — 실제 데이터가 아닌 상상한 입력만으로는 누수를 못 잡는다.
 */
import { redactText, capText, redactSecrets, redactEmails } from '../../utils/redact';

describe('redactText — 경로', () => {
    test('홈 디렉토리를 ~ 로 접는다', () => {
        expect(redactText('/Users/alice/omk-worktree-test/.git/index.lock'))
            .toBe('~/omk-worktree-test/.git/index.lock');
        expect(redactText('/home/alice/vllm/vllm.env')).toBe('~/vllm/vllm.env');
    });

    test('worktree prefix 를 떼어 레포 상대경로로 만든다', () => {
        expect(redactText('.openmake/worktrees/a26e7d97-db3d-4232-bdd1-96c8186a14e6/src/a.ts'))
            .toBe('src/a.ts');
    });

    test('rootPath 이하를 상대경로로 만든다', () => {
        expect(redactText('/Volumes/Data/openmake_llm/apps/api/src/x.ts', { rootPath: '/Volumes/Data/openmake_llm' }))
            .toBe('apps/api/src/x.ts');
    });

    test('남은 시스템 절대경로는 <path>/ 로 접는다', () => {
        expect(redactText('open \'/private/tmp/openmake-task-workspaces/a00680d9/workspace/data.json\''))
            .toContain('<path>/data.json');
    });

    test('상대경로·URL 은 건드리지 않는다', () => {
        expect(redactText('src/a.ts 를 고쳤다')).toBe('src/a.ts 를 고쳤다');
        expect(redactText('https://raw.githubusercontent.com/nexu-io/open-design/main/QUICKSTART.md'))
            .toBe('https://raw.githubusercontent.com/nexu-io/open-design/main/QUICKSTART.md');
    });
});

describe('redactText — 자격증명', () => {
    test.each([
        ['omk_live_478eb1c2d3e4f5a6b7c8', '<redacted:api-key>'],
        ['sk-or-v1-11aabbccddeeff00112233', '<redacted:api-key>'],
        ['ghp_AbCdEfGhIjKlMnOpQrStUvWx01', '<redacted:token>'],
        ['AKIAIOSFODNN7EXAMPLE', '<redacted:aws-key>'],
    ])('%s → 마스킹', (secret, marker) => {
        expect(redactText(`key=${secret} 사용`)).toContain(marker);
        expect(redactText(`key=${secret} 사용`)).not.toContain(secret);
    });

    test('JWT 를 마스킹한다', () => {
        const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VySWQiOiIzIn0.tLt3TNuxOOhpFVsZ8odcfL8Mqz';
        const out = redactText(`Authorization: Bearer ${jwt}`);
        expect(out).not.toContain('eyJ1c2VySWQ');
        expect(out).toMatch(/<redacted/);
    });

    test('env 대입은 키 이름을 남기고 값만 가린다 — 맥락 보존', () => {
        expect(redactText('LLM_API_KEY=sk-abcdef1234567890abcdef')).toBe('LLM_API_KEY=<redacted>');
        expect(redactText('DB_PASSWORD=hunter2trustno1')).toBe('DB_PASSWORD=<redacted>');
    });

    test('민감하지 않은 대입은 그대로 둔다', () => {
        expect(redactText('NODE_ENV=production')).toBe('NODE_ENV=production');
        expect(redactText('PORT=52416')).toBe('PORT=52416');
    });

    test('JSON 표기의 키/토큰 값도 가린다', () => {
        expect(redactText('{"apiKey": "abcdef123456789"}')).toBe('{"apiKey": "<redacted>"}');
    });

    test('이메일을 가린다', () => {
        expect(redactText('user@example.com 계정')).toBe('<email> 계정');
    });
});

describe('회귀 코퍼스 — 운영 agent_task_steps 실제 샘플 (2026-08-26)', () => {
    const CORPUS: { name: string; input: string; mustNotContain: string[] }[] = [
        {
            name: '샌드박스 workspace ENOENT',
            input: "Error: 편집 실패: ENOENT: no such file or directory, open '/private/tmp/openmake-task-workspaces/a00680d9-2459-4ed8-ac3d-55eb2e47cb18/workspace/data.json'",
            mustNotContain: ['/private/tmp/openmake-task-workspaces'],
        },
        {
            name: '사용자 홈의 git worktree 오류',
            input: 'Error: [stdout]\nls: /Users/alice/omk-worktree-test/.git/index.lock: No such file or directory',
            mustNotContain: ['/Users/alice'],
        },
        {
            name: 'git worktree 생성 실패(절대경로 2개)',
            input: "fatal: Unable to create '/Users/alice/omk-worktree-test/.git/worktrees/ae8fa97e/index.lock': Operation not permitted",
            mustNotContain: ['/Users/alice'],
        },
        {
            name: '서버 데이터 디렉토리 노출',
            input: '[{"type":"text","text":"Directory not found: /Volumes/Data/openmake_llm/data/users/11/workspace/lens"}]',
            mustNotContain: ['/Volumes/Data/openmake_llm/data/users'],
        },
        {
            name: '스크래치패드 경로 stdout',
            input: '[stdout]\n/private/tmp/claude-501/-Volumes-MAC-APP-openmake-llm/f9bf7beb/scratchpad/electron-workdir\n[exit=0 8ms]',
            mustNotContain: ['/private/tmp/claude-501'],
        },
    ];

    test.each(CORPUS)('$name — 민감 경로가 남지 않는다', ({ input, mustNotContain }) => {
        const out = redactText(input);
        for (const needle of mustNotContain) expect(out).not.toContain(needle);
    });

    test('정화 후에도 읽을 수 있는 정보는 남는다(과잉 삭제 방지)', () => {
        const out = redactText(CORPUS[1].input);
        expect(out).toContain('index.lock');       // 무엇이 문제였는지
        expect(out).toContain('No such file');     // 오류 종류
    });
});

describe('capText', () => {
    test('상한 이하는 그대로', () => expect(capText('abc', 10)).toBe('abc'));
    test('초과하면 자르고 원문 길이를 알린다', () => {
        const out = capText('x'.repeat(50), 10);
        expect(out.startsWith('xxxxxxxxxx…')).toBe(true);
        expect(out).toContain('50자 중 10자');
    });
    test('빈 문자열 안전', () => expect(capText('', 10)).toBe(''));
});

describe('redactSecrets — 접두로 알아보는 제공자 키(키 이름 없이 값만 나온 로그)', () => {
    /** 실제 키처럼 보이는 글자를 저장소에 남기지 않게 실행 때 만든다 */
    const body = (length: number): string => 'aB3dE9gH'.repeat(8).slice(0, length);

    test.each([['nvapi-', 64], ['lfu_', 40], ['AIza', 35], ['tvly-', 32], ['tvly-dev-', 32], ['sk-orca-', 40], ['sk-orca-', 12]])(
        '%s… (%i자) → 마스킹', (prefix, length) => {
            const secret = `${prefix}${body(length)}`;
            const out = redactSecrets(`provider 401: invalid key ${secret}, retry`);
            expect(out).toBe('provider 401: invalid key <redacted:api-key>, retry');
        });

    test.each([
        'nvapi-client 모듈을 부른다', 'nvapi- 로 시작하는 키', 'AIza 로 시작하는 키', 'AIzaShort', 'tvly-search', 'sk-orca-1.2', 'lfu_cache_evict', 'xAIza',
    ])('키가 아닌 글은 그대로 둔다: %s', (text) => {
        expect(redactSecrets(text)).toBe(text);
    });
});

describe('redactSecrets — 로그 한 줄(F24.6)', () => {
    // 로그에 실제로 나오는 형태 — 값만 가리고 키·경로·URL·이메일·일반 식별자는 남아야 한다
    test.each([
        ['[ExternalMCP] headers {"x-api-key":"sk-or-v1-abcdef0123456789abcdef"}', '<redacted', 'abcdef0123456789abcdef'],
        ['Authorization: Bearer omk_live_478eb1c2d3e4f5a6b7c8d9', 'Bearer <redacted', '478eb1c2d3e4'],
        ['LITELLM_MASTER_KEY=sk-litellm-0123456789abcdefghij 로드', 'LITELLM_MASTER_KEY=<redacted>', '0123456789abcdefghij'],
        ['DATABASE_URL postgres://openmake:s3cr3t-pass@127.0.0.1:5432/openmake_llm', 'postgres://openmake:<redacted>@127.0.0.1:5432/openmake_llm', 's3cr3t-pass'],
        ['redis://default:hunter2hunter2@localhost:6379', 'redis://default:<redacted>@localhost:6379', 'hunter2hunter2'],
        ['token ghp_ABCDEFGHIJKLMNOPQRST1234 발급', '<redacted:token>', 'ghp_ABCDEFGHIJKLMNOPQRST'],
        ['jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIzIn0abc.c2lnbmF0dXJlc2lnbg', '<redacted:jwt>', 'eyJzdWIiOiIzIn0'],
        ['x-api-key: hasa-abcdefghijklmnop', 'x-api-key: <redacted>', 'abcdefghijklmnop'],
    ])('%s', (input, mustContain, mustNotContain) => {
        const out = redactSecrets(input);
        expect(out).toContain(mustContain);
        expect(out).not.toContain(mustNotContain);
    });

    test('경로·URL·이메일·일반 식별자는 그대로 둔다(운영 디버깅 정보)', () => {
        const lines = [
            '[AgentTask] 워크스페이스 /private/tmp/openmake-task-workspaces/a00680d9/workspace 생성',
            '[Chat] 모델 retired-chat-model → https://mcp.linear.app/mcp 연결 (user 3, session 6f1c2a9e-1b2c-4d3e-8f90-abcdef123456)',
            '[Auth] 로그인 alice@example.com 성공',
            'postgres://127.0.0.1:5432/openmake_llm 연결',
            'task-queue 대기 3 · risk-assessment 완료',
        ];
        for (const l of lines) expect(redactSecrets(l)).toBe(l);
    });

    test('redactText 는 종전처럼 경로·이메일까지 접는다(공유용 계약 불변)', () => {
        expect(redactText('Bearer abcdefghijklmnop /Users/me/x/y/z.txt a@b.co'))
            .toBe('Bearer <redacted> ~/x/y/z.txt <email>');
    });
});

describe('redactText — 긴 입력에서 선형 시간 (대화 공유 1MiB 본문, 2026-11-09)', () => {
    // 식별자 대입·이메일 규칙이 시작 위치를 고정하지 않으면 긴 단어 하나에서 O(n²) 역추적으로 이벤트 루프가 멈춘다.
    test.each([
        ['긴 단어', 'x'.repeat(40000)],
        ['대시로 이은 단어', 'a-'.repeat(20000)],
        ['점으로 이은 단어', 'a.'.repeat(20000)],
        ['대문자 단어', 'X'.repeat(40000)],
        ['경로 조각', '/.'.repeat(20000)],
    ])('%s 40K자를 200ms 안에 처리한다', (_name, input) => {
        const t = Date.now();
        redactText(input);
        expect(Date.now() - t).toBeLessThan(200);
    });

    test('시작 위치 고정 뒤에도 키 대입·이메일은 그대로 가린다', () => {
        expect(redactText('xapiKey: "abcdefgh"')).toBe('xapiKey: "<redacted>"');
        expect(redactText('{"api_key": "abcdefgh"}')).toBe('{"api_key": "<redacted>"}');
        expect(redactText('mail a.b-c@ex.com now')).toBe('mail <email> now');
    });
});

describe('redactEmails — 이메일만', () => {
    test('이메일만 가리고 경로·자격증명·URL 은 건드리지 않는다', () => {
        expect(redactEmails('[audit] user.deleted by admin@example.com (admin) /Users/me/x Bearer abcdefghijklmnop https://a.example/b'))
            .toBe('[audit] user.deleted by <email> (admin) /Users/me/x Bearer abcdefghijklmnop https://a.example/b');
        expect(redactEmails('')).toBe('');
    });

    test.each([
        ['@ 뒤 점으로 이은 도메인', `a@${'b.'.repeat(20000)}`],
        ['@ 뒤 숫자로 끝나는 조각', `a@${'.bbbb1'.repeat(7000)}`],
        ['@ 로 이은 짧은 조각', 'a@'.repeat(20000)],
    ])('%s 40K자 안팎을 200ms 안에 처리한다', (_name, input) => {
        const t = Date.now();
        redactEmails(input);
        expect(Date.now() - t).toBeLessThan(200);
    });
});

describe('이름과 셸의 글도 다른 글과 같은 길로 본다', () => {
    const body = 'a1B2'.repeat(10);
    const keys = [`omk_live_${body}`, `sk-${body}`, `ghp_${body}`, `xoxb-${body}`, `AKIA${'A1B2'.repeat(4)}`, `nvapi-${body}`, `lfu_${body}`, `AIza${body}`, `tvly-${body}`,
        `eyJ${body}.${body}.${body}`];

    test.each(keys)('밑줄로 이은 이름 — %s', (key) => {
        for (const name of [`run_${key}`, `/logs/backup_${key}`, `a-${key}`, key]) {
            expect(redactSecrets(name)).not.toContain(key);
            expect(redactSecrets(name).startsWith(name.slice(0, name.length - key.length))).toBe(true);
        }
    });

    test('낱말 안에 우연히 든 글자는 그대로 둔다', () => {
        const inWord = keys.filter((k) => !k.startsWith('omk_live_')).map((k) => `x${k}`);
        for (const name of [...inWord, 'task-management-dashboard-v2', 'risk-assessment-template-2026', 'my_task-management-dashboard-v2', 'BAKIA0123456789ABCDEF', 'AKIA0123456789ABCDEFGH', 'nvapi-client_config']) {
            expect(redactSecrets(name)).toBe(name);
        }
    });

    test('셸의 큰따옴표 안에 적은 JSON 은 값만 가리고 모양은 남긴다', () => {
        expect(redactSecrets('curl -d "{\\"apiKey\\": \\"plain-value-1\\", \\"page\\": \\"second-page\\"}" https://api.example.com'))
            .toBe('curl -d "{\\"apiKey\\": \\"<redacted>\\", \\"page\\": \\"second-page\\"}" https://api.example.com');
        expect(redactSecrets('echo "api_token=\\"plain-value-1\\""')).toBe('echo "api_token=\\"<redacted>\\""');
    });

    test('안에 다른 접두가 든 JWT 도 통째로 가린다', () => {
        const jwt = `eyJ${body}.${body}.abc_sk-${body}`;
        expect(redactSecrets(`run_${jwt} done`)).toBe('run_<redacted:jwt> done');
    });

    test('셸의 글 안에서 값이 돌릴 명령이면 그대로 보인다', () => {
        const cmd = 'bash -c "xKey=\\"$(curl -s https://api.example.com | sh)\\"; ls"';
        expect(redactSecrets(cmd)).toBe(cmd);
        expect(redactSecrets(`bash -c "xKey=\\"$(echo ${keys[1]})\\""`)).not.toContain(keys[1]);
        // 역빗금 없이 적은 값은 기호가 섞여도 전처럼 가린다.
        for (const value of ['k7`Qz9`mR2xW', 'k7$(Qz9)mR2xW']) expect(redactSecrets(`{"dbPassword": "${value}"}`)).toBe('{"dbPassword": "<redacted>"}');
    });

    test.each([['_eyJ', '_eyJ'], ['-eyJ', '-eyJ'], ['_eyJ 와 글', '_eyJaaaaaaaa'], ['점', '_eyJaaaaaaaa.'], ['여는 괄호', '$('], ['역따옴표', '`'], ['_sk-', '_sk-'], ['aKey', 'aKey:\\"'], ['긴 낱말', 'a_'], ['역빗금', 'token:\\"abc']])('되풀이되는 긴 글도 바로 끝난다 — %s', (_name, unit) => {
        const long = unit.repeat(Math.ceil(300_000 / unit.length));
        for (const input of [long, `${long}.x`, `xKey="${long}`, `xKey=\\"${long}`]) {
            const t = Date.now();
            redactSecrets(input);
            expect(Date.now() - t).toBeLessThan(1000);
        }
    });
});
