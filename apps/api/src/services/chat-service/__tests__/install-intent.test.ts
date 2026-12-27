/**
 * 설치 요청 판정 — 어떤 문장에서 설치 도구를 보이고(expose)·그 주소로 먼저 부르고(calls)·그것으로 답을 끝내는가(only).
 */
import { buildExternalToolPlan } from '../external-tool-plan';
import { accessAnswer, choiceLabel, choicesAnswer } from '../../../install/answer';
import { INSTALL_PICK_MAX, INSTALL_TALK_LOOKBACK } from '../../../config/install-intent';
import { INSTALL_ADDRESS_MAX_CHARS, INSTALL_TOOL_NAME } from '../../../config/install';
import { detectInstallIntent, installTalkOf, picksAfterReading, withoutAnsweredChoices } from '../install-intent';
import { selectTurnTools } from '../chat-tool-selection';
import { __setChatTurnIntegrationsForTest, type ChatTurnIntegration } from '../turn-integrations';
import type { ChatMessageRequest } from '../../chat-service-types';

const tool = (name: string) => ({ type: 'function' as const, function: { name, description: name, parameters: { type: 'object' as const, properties: {} } } });
const plan = (message: string, names: string[], o: { history?: ChatMessageRequest['history']; toolCalling?: boolean } = {}) => buildExternalToolPlan({
    allowedTools: names.map(tool), req: { message, history: o.history } as ChatMessageRequest, toolCalling: o.toolCalling ?? true,
    orchestration: { contributedTools: [], taskDelegate: false },
});
const PW = 'https://github.com/microsoft/playwright-mcp';

describe('설치 하나뿐인 요청 — 모델을 거치지 않고 바로 부른다', () => {
    it.each([
        [`${PW} 설치해줘`, PW],
        [`${PW} 를 설치해 주세요.`, PW],
        [`${PW}를 설치해줘`, PW],
        [`${PW}설치해줘`, PW],
        [`이거 설치해줘 ${PW}`, PW],
        [`${PW}\n설치 부탁드립니다!`, PW],
        [`install ${PW}`, PW],
        [`Please install this MCP server: ${PW}`, PW],
        [`Can you install ${PW} for me?`, PW],
        [`github.com/obra/superpowers 스킬 설치해줘`, 'github.com/obra/superpowers'],
        [`https://github.com/anthropics/skills/tree/main/skills/pdf 이 스킬 깔아줘`, 'https://github.com/anthropics/skills/tree/main/skills/pdf'],
        [`https://mcp.notion.com/mcp 연결해줘 mcp 서버`, 'https://mcp.notion.com/mcp'],
        ['https://mcp.deepwiki.com/mcp 연결해줘', 'https://mcp.deepwiki.com/mcp'],
        ['https://mcp.linear.app/sse 추가해 주세요', 'https://mcp.linear.app/sse'],
        ['https://mcp.linear.app/sse 연결해 봐', 'https://mcp.linear.app/sse'],
        ['https://learn.microsoft.com/api/mcp 등록 부탁해요', 'https://learn.microsoft.com/api/mcp'],
        ['https://mcp.stripe.com 연동하자', 'https://mcp.stripe.com'],
        ['https://gmailmcp.googleapis.com/mcp/v1 연결해', 'https://gmailmcp.googleapis.com/mcp/v1'],
        ['connect to https://api.githubcopilot.com/mcp/', 'https://api.githubcopilot.com/mcp/'],
        ['Can you add https://huggingface.co/mcp for me', 'https://huggingface.co/mcp'],
        ['https://mcp.deepwiki.com/mcp に接続してください', 'https://mcp.deepwiki.com/mcp'],
        ['请连接 https://mcp.deepwiki.com/mcp', 'https://mcp.deepwiki.com/mcp'],
        ['Verbinde https://mcp.deepwiki.com/mcp', 'https://mcp.deepwiki.com/mcp'],
        [`anthropics/skills 스킬 설치해줘`, 'anthropics/skills'],
        ['@playwright/mcp 설치해줘', '@playwright/mcp'],
        ['npm:@upstash/context7-mcp 설치해줘', 'npm:@upstash/context7-mcp'],
        ['npx -y @playwright/mcp@latest 설치해줘', 'npx -y @playwright/mcp@latest'],
        ['`npx -y @playwright/mcp@latest` 를 설치해줘', 'npx -y @playwright/mcp@latest'],
        ['install npx -y @playwright/mcp@latest please', 'npx -y @playwright/mcp@latest'],
        ['com.notion/mcp 설치해줘', 'com.notion/mcp'],
        ['code-review@team-catalog 플러그인 설치해줘', 'code-review@team-catalog'],
        ['https://github.com/upstash/context7 をインストールしてください', 'https://github.com/upstash/context7'],
        ['请安装 https://github.com/upstash/context7', 'https://github.com/upstash/context7'],
        // 넓은 동사만 있어도 요청이 설치뿐이면 스스로 부른다
        ['https://github.com/anthropics/skills 스킬 가져와줘', 'https://github.com/anthropics/skills'],
        [`${PW} MCP 서버 추가해줘`, PW],
        ['https://example.org/tools MCP 서버 설치해줘', 'https://example.org/tools'],
        ['https://example.org/tools MCP 서버 연결해줘', 'https://example.org/tools'],
    ])('%s', (message, address) => {
        expect(detectInstallIntent(message)).toEqual({ expose: true, calls: [{ address }], only: true });
    });

    it('다른 도구의 설치 명령을 그대로 붙여 넣으면 명령이 곧 설치 요청이다', () => {
        for (const line of ['npx skills add vercel-labs/agent-skills', '/plugin marketplace add obra/superpowers-marketplace', 'claude mcp add playwright npx @playwright/mcp@latest']) {
            expect(detectInstallIntent(line)).toEqual({ expose: true, calls: [{ address: line }], only: true });
        }
    });

    it('붙여 넣은 설정은 설정 부분만 넘긴다', () => {
        const json = '{"mcpServers":{"pw":{"command":"npx","args":["-y","@playwright/mcp@0.0.80"]}}}';
        expect(detectInstallIntent(`이거 설치해줘\n\`\`\`json\n${json}\n\`\`\``).calls).toEqual([{ address: json }]);
        expect(detectInstallIntent(`${json} 설치해줘`).calls).toEqual([{ address: json }]);
    });
});

describe('다른 요청이 섞였거나 대상이 둘 이상이면 모델이 이어서 처리한다', () => {
    it.each([
        `install the playwright server from ${PW}`,
        `${PW} 설치해줘 그리고 캡처 하나 찍어줘`,
        `회사에서 쓸 건데 ${PW} 설치해줘`,
        `배경 제거 서버 ${PW} 설치해줘`,
        `${PW} 설치하고 예전 것은 삭제해줘`,
        `remove the old one and install ${PW}`,
        `install the error tracking server ${PW} today`,
    ])('주소를 먼저 읽는다: %s', (message) => {
        expect(detectInstallIntent(message)).toEqual({ expose: true, calls: [{ address: PW }], only: false });
    });

    it.each([
        `${PW} 설치 방법 알려주고 설치해줘`,
        `${PW} 설치해줘, 안전한지도 검토해줘`,
        `https://github.com/a/b 랑 https://github.com/c/d 설치해줘`,
        `https://example.org/tools 설치해줘`,
        'code-review@team-catalog 설치해줘',
        'playwright mcp 설치해줘',
        'context7 mcp をインストールして',
        '安装 context7 mcp',
        '请安装 superpowers 插件',
        'Installiere das Figma-Plugin',
        'please install the modelcontextprotocol filesystem mcp server',
        'How do I install the figma plugin?',
        'npx create-react-app my-app 으로 만든 다음 axios 설치해줘',
        `${PW} 설치하고 사용법 설명해줘`,
        `${PW} 설치해서 내 위치 알려줘`,
        `Install ${PW} and explain what it does`,
        '```json\n{"mcpServers":{"a":{"command":"npx"}}}\n```\n이 설정 봐줘',
        // 엔드포인트를 붙여 달라는 말에 다른 일이 섞이면 모델이 고른다
        'https://mcp.deepwiki.com/mcp 연결해서 이 저장소 위키를 써 봐',
        'https://mcp.deepwiki.com/mcp 연결해서 목차 알려줘',
        'add https://mcp.deepwiki.com/mcp to my README',
        // 넓은 동사라도 구성요소가 목적어면 설치 이야기다 — 다른 일이 섞여 도구만 보인다
        `Add this MCP server ${PW} and take a screenshot of example.com`,
        `Please add the plugin ${PW} to my workspace, then test it`,
        `Import the skill from ${PW} for our team`,
        `添加这个插件 ${PW} 然后测试一下`,
        `${PW} このプラグインを追加して、使ってみて`,
        `Bitte das Plugin ${PW} hinzufügen und testen`,
        `회사에서 쓸 건데 ${PW} 이 MCP 좀 추가해줘`,
        `${PW} 를 MCP 서버로 등록해줘 팀에서 쓸 거야`,
        // 구성요소와 동사 사이에 다른 말이 끼어도 설치 이야기다
        `${PW} 이 플러그인을 우리 팀 워크스페이스에 추가해줘`,
        `${PW} 이 MCP 서버 우리 계정에 연결해줘`,
        `Add ${PW} as an MCP server and test it`,
        `Add the Playwright MCP server ${PW} and take a screenshot`,
        `Connect the playwright MCP server from ${PW} and open example.com`,
        `Import these skills from ${PW} for our team`,
        `Please add this new plugin ${PW}, then test it`,
        `この MCP サーバーを追加して、テストして ${PW}`,
        // 설치하고 바로 써 보려는 요청 — 뒤의 도구·상태 표시 때문에 숨기지 않는다
        `${PW} MCP 서버 추가해주고 연결 확인해줘`,
        `${PW} MCP 서버 추가해주고 그 MCP 로 example.com 열어줘`,
        `Add the MCP server ${PW} and use the MCP to take a screenshot of example.com`,
        `Add this plugin ${PW}, I want to use the plugin for testing`,
        `${PW} 를 MCP 서버로 우리 팀에 추가해줘`,
        `검증용으로 ${PW} MCP 서버 추가해줘`,
        `帮我添加 ${PW} 这个插件,我想用插件截图`,
        // 도구로 쓰려는 목적을 먼저 말하고 설치를 부탁하면 숨기지 않는다
        `MCP 써서 화면을 캡처하고 싶은데 ${PW} 연결해줘`,
        `플러그인을 통해 테스트하려고 해요. ${PW} 등록해 주세요`,
        `MCP 활용해서 자동화할 거야! ${PW} 추가 부탁해`,
        `이 확장을 통해서 스크린샷을 찍고 싶어. ${PW} 연결해줘`,
        `MCP 이용해 브라우저를 다루고 싶은데 ${PW} 가져와서 추가해줘`,
        `Can you add the MCP server ${PW}? I will use the MCP tomorrow`,
        // 설치와 "표에 추가" 를 함께 말하면 설치 쪽을 놓치지 않는다
        `${PW} MCP 서버 추가해주고 결과는 표에 추가해줘`,
        `Add the MCP server ${PW} and add the result to my notes`,
        // 구성요소 자체를 추가해 달라는 말은 어디에든 설치일 수 있다
        `문서에 적힌 ${PW} 플러그인 추가해줘`,
        `Add this plugin ${PW} to my docs`,
        `${PW} MCP 추가하고 결과를 표에 추가해줘`,
        `${PW} 이 플러그인을 우리 노트에 추가해줘`,
        'https://mcp.example.com/mcp 를 문서에 추가해줘',
        `Please add ${PW} as a plugin to my docs`,
        `Can you add ${PW} MCP to my docs?`,
        `Add ${PW}, an MCP server, to my page builder`,
        `Add the data MCP server ${PW} to my docs`,
        'Add https://mcp.example.com/mcp to my docs',
        // MCP 서버일 수 있는 주소에 연결해 달라는 말
        'Register https://mcp.example.com/mcp for my spreadsheet work',
        'Connect the MCP to https://mcp.example.com/mcp and read the title',
        // 앞말만으로는 읽기인지 설치인지 알 수 없다
        'MCP 이용해 자료를 모으고 있어. https://example.com 연결해줘',
    ])('도구만 보인다: %s', (message) => {
        expect(detectInstallIntent(message)).toEqual({ expose: true, calls: [], only: false });
    });
});

describe('설치 요청이 아니다', () => {
    it.each([
        '',
        `${PW} 요약해줘`,
        `${PW} 설치된 거 어디 있어?`,
        `${PW} 설치했는데 왜 안 되지`,
        'https://github.com/microsoft/playwright-mcp/issues/12 설치 오류 해결해줘',
        'https://github.com/microsoft/playwright-mcp/pull/3 설치해줘',
        'user@example.com 으로 메일 보내줘',
        '우리 저장소에 기능 추가해줘',
        'npm install 이 실패해요',
        'アプリをインストールして',
        '安装 docker',
        'mcp とは',
        `${PW} 설치 방법 알려줘`,
        `${PW} 설치해도 안전해?`,
        `how do I install ${PW}`,
        'owner/repo 구조 설명해줘',
        `${PW} 설치 해제해줘`,
        `${PW} 제거해줘`,
        `uninstall ${PW}`,
        `${PW} 설치해 봤는데 어때?`,
        `${PW} 설치해놨어`,
        `${PW} 설치하고 나서 뭘 해야 해?`,
        `${PW} 깔아봤어`,
        `I tried to install ${PW}`,
        `install ${PW} failed`,
        `${PW} 설치가 안 돼`,
        'https://example.org/install.sh 이 스크립트 무슨 일을 해?',
        `run install.sh from ${PW}`,
        `write an install script for ${PW}`,
        `${PW} npm install 하는 법`,
        'https://mcp.deepwiki.com/mcp 요약해줘',
        'https://mcp.deepwiki.com/mcp 연결이 안 돼',
        'https://mcp.deepwiki.com/mcp 연결해 봤어',
        'https://mcp.deepwiki.com/mcp 연결해 봐도 안 나와',
        'https://mcp.deepwiki.com/mcp 연결하고 나서 뭘 해야 해?',
        "Why can't I connect https://mcp.deepwiki.com/mcp",
        // 문서 화면·일반 주소는 MCP 엔드포인트가 아니다
        'https://docs.example.com/mcp/guide 추가해줘',
        'https://docs.example.com/mcp/guide 가져와',
        'https://mcp.example.com/docs/intro 추가해줘',
        'https://example.org/tools 연결해줘',
        'https://docs.example.com/en/docs/mcp 가져와',
        // 이미 설치된 MCP로 페이지를 읽는 요청 — 넓은 동사(가져와·연결·add·connect)가 있어도 설치가 아니다
        'chrome-devtools MCP 서버 검증입니다. chrome-devtools 도구로 https://example.com 으로 이동해서 페이지 제목을 가져와 원문 그대로 인용해줘. 읽기 작업만 해줘.',
        'chrome-devtools MCP 서버 검증입니다. chrome-devtools 도구로 https://openmake.cc 로 이동해서 페이지 제목을 가져와 원문 그대로 인용해줘. 읽기 작업만 해줘.',
        '이 MCP 서버로 https://example.org 페이지 내용 가져와줘',
        `chrome-devtools MCP 로 ${PW} 열어서 README 제목 가져와줘`,
        'playwright MCP 로 https://example.com 에 연결해서 제목 읽어줘',
        'Use the chrome-devtools MCP to connect to https://example.com and read the page title',
        'With the playwright MCP open https://example.com and add the title to my notes',
        // 상태를 말하거나 구성요소를 도구로 쓰는 문장은 설치 이야기가 아니다
        'MCP 서버가 연결돼 있는지 보고 https://example.com 제목 가져와줘',
        'chrome-devtools MCP 연결 확인용이야. https://example.com 본문 가져와줘',
        'playwright 플러그인으로 https://example.com 열고 본문을 가져와',
        'Using the browser extension, import the table from https://example.com into a CSV',
        `context7 MCP 로 ${PW} 최신 업데이트 내용 가져와줘`,
        '확장 프로그램으로 https://example.com 접속해서 장바구니에 추가해줘',
        'MCP 로 https://example.com 가져와줘',
        '이 MCP 로 https://example.com 가져와줘',
        '확장 프로그램으로 https://example.com 가져와줘',
        'Update the server list in my notes with https://example.com using the notion MCP',
        'Use the github MCP to add a server section to the README at https://github.com/foo/bar',
        '用 playwright MCP 连接 https://example.com 并读取标题',
        'playwright MCP 連携確認です。https://example.com のタイトルを取得して',
        'MCP 서버에 연결해서 https://example.com 제목 가져와줘',
        '연결된 MCP 로 https://example.com 열고 제목 가져와줘',
        '노션 MCP 에서 https://example.com 링크가 있는 페이지 가져와줘',
        `github MCP 로 ${PW} 저장소의 스킬 목록 가져와줘`,
        'filesystem MCP 서버 업데이트 내역을 https://example.com/changelog 에서 가져와줘',
        'Using the playwright MCP, connect to https://example.com and get the title',
        'Use the MCP to import https://example.com',
        'MCP サーバーで https://example.com を開いてタイトルを追加して',
        // 써서·통해·이용해 도구로 읽는 요청 — 추가·등록·연결을 말하지 않으면 설치가 아니다
        'MCP 써서 https://example.com 가져와줘',
        'playwright MCP 서버를 통해 https://example.com 에 접속하고 제목을 가져와줘',
        `MCP 이용해 ${PW} 리드미 가져와줘`,
        // 추가할 곳이 표·노트이면 설치가 아니다
        'MCP를 이용해서 https://example.com 내용을 가져와서 표에 추가해줘',
        'MCP 통해 https://example.com 열어줘. 결과는 노트에 추가해줘',
        'Would you add the MCP result from https://example.com to the table?',
        'Can you add the plugin output of https://example.com to my notes?',
        // 설치된 도구를 웹 화면에 붙여 읽는 말
        'Could you connect the playwright MCP to https://example.com and get the title?',
        'Could you connect the MCP browser to https://example.com and read the heading?',
    ])('%s', (message) => {
        expect(detectInstallIntent(message)).toEqual({ expose: false, calls: [], only: false });
    });
});

it.each([`${PW} 설치해서 쓰고 있어`, `${PW} 설치해 둔 거 어디 있어`, `${PW} 깔아 놓은 거 열어봐`])('이미 설치한 이야기는 스스로 부르지 않는다: %s', (message) => {
    expect(detectInstallIntent(message)).toMatchObject({ calls: [], only: false });
});

describe('앞 답변의 후보 목록에서 고르는 턴', () => {
    const MARKET = 'https://github.com/o/market';
    const listOf = (names: string[], address = MARKET) => choicesAnswer(address, { name: 'market', choices: names.map((name) => ({ name })) }, 'ko');
    const offered = choicesAnswer(MARKET, { name: 'market', choices: [{ name: 'code-review', description: 'Reviews code' }, { name: 'plugins/deploy' }] }, 'ko');
    const card = (name = 'x') => `**${name}** 설치를 준비했습니다 — MCP 서버 1개. 내용을 확인하고 설치를 누르면 설치됩니다.\n\n[설치 확인](/install/11111111-2222-3333-4444-555555555555)`;
    /** 답변들이 차례로 오간 대화 — 답변 사이에는 사용자의 말이 있다 */
    const after = (...answers: string[]) => installTalkOf(answers.flatMap((content) => [{ role: 'user', content: '…' }, { role: 'assistant', content }]));
    const picked = (said: string, ...answers: string[]) => {
        const { expose, calls, only } = detectInstallIntent(said, after(...answers));
        // 고르는 말로 바로 부르는 것은 고르기뿐일 때다
        expect(only).toBe(calls.length > 0);
        return calls.length > 0 ? calls.map((c) => c.choice) : expose ? 'open' : 'none';
    };
    const NAMES = ['docs', 'containers', 'browser', 'dex', 'casb', 'blog'];
    const SIX = listOf(NAMES);

    it.each([
        ['1', 'code-review'],
        ['2번', 'plugins/deploy'],
        ['2번으로 설치해줘', 'plugins/deploy'],
        ['code-review', 'code-review'],
        ['deploy 설치해줘', 'plugins/deploy'],
        ['plugins/deploy', 'plugins/deploy'],
        ['`code-review` 로 해줘', 'code-review'],
        ['Code-Review 설치 부탁해', 'code-review'],
    ])('%s', (message, choice) => {
        expect(detectInstallIntent(message, after(offered))).toEqual({ expose: true, calls: [{ address: MARKET, choice }], only: true });
    });

    it('목록에 없는 답이면 도구만 보인다', () => {
        for (const said of ['9', '0', '2.5', '1.2.3', '둘 다 무슨 차이야?', 'code-review 는 무슨 일을 해?', 'my-code-review 설치해줘', 'deploy-tools', 'deploy-2', '1 또는 2', 'deploy 말고 다른 거', '설치해줘', '네, 그럼 설치할게요']) {
            expect([said, picked(said, offered)]).toEqual([said, 'open']);
        }
    });

    it('이름에 설치를 뜻하는 낱말·띄어쓰기·주소 모양이 있어도 고를 수 있다', () => {
        const names = ['skill-creator', 'install-helper', 'MCP Server', 'pdf', 'pdf forms', 'anthropics/pdf', 'owner/skill-x', '문서 도우미'];
        const list = listOf(names);
        for (const name of names) expect([name, picked(`${name} 설치해줘`, list), picked(name, list)]).toEqual([name, [name], [name]]);
        // 두 곳의 마지막 조각이 같으면 온전한 이름이 이긴다
        expect(picked('pdf', list)).toEqual(['pdf']);
        expect(picked('skill-x 로 설치해줘', list)).toEqual(['owner/skill-x']);
        // 질문은 고른 것이 아니다
        expect(picked('skill-creator?', list)).toBe('open');
        // 긴 이름 속의 짧은 이름을 또 고르지 않는다
        expect(picked('pdf, pdf forms', list)).toEqual(['pdf', 'pdf forms']);
        expect(picked('pdf forms', list)).toEqual(['pdf forms']);
        // 같은 조각으로 끝나는 이름이 둘이면 무엇인지 알 수 없다
        expect(picked('pdf', listOf(['a/pdf', 'b/pdf']))).toBe('open');
        expect(picked('a/pdf', listOf(['a/pdf', 'b/pdf']))).toEqual(['a/pdf']);
        expect(picked('b', listOf(['a/', 'b']))).toEqual(['b']);
    });

    it('잘려서 적힌 이름도 그대로 고를 수 있다', () => {
        const long = `plugins/${'a'.repeat(200)}`;
        const list = choicesAnswer('o/r', { name: 'r', choices: [{ name: long }, { name: 'b' }] }, 'ko');
        expect(detectInstallIntent('1', after(list)).calls).toEqual([{ address: 'o/r', choice: choiceLabel(long) }]);
    });

    it('고른 것이 아니면 새 주소로 본다', () => {
        expect(detectInstallIntent('https://github.com/o/code-review 설치해줘', after(offered)).calls).toEqual([{ address: 'https://github.com/o/code-review' }]);
    });

    it('새 주소를 주면 앞 목록을 보지 않는다', () => {
        expect(detectInstallIntent(`${PW} 설치해줘`, after(offered)).calls).toEqual([{ address: PW }]);
    });

    it.each([
        ['docs, blog', ['docs', 'blog']],
        ['blog, docs', ['blog', 'docs']],
        ['docs랑 blog 설치해줘', ['docs', 'blog']],
        ['docs와 blog를 설치해 주세요', ['docs', 'blog']],
        ['docs하고 blog 둘 다', ['docs', 'blog']],
        ['docs and blog please', ['docs', 'blog']],
        ['docs と blog をお願いします', ['docs', 'blog']],
        ['1, 6', ['docs', 'blog']],
        ['1,6', ['docs', 'blog']],
        ['1 6', ['docs', 'blog']],
        ['6번이랑 1번 설치해줘', ['blog', 'docs']],
        ['1번, 6번이요', ['docs', 'blog']],
        ['1 and 6', ['docs', 'blog']],
        ['1番と6番', ['docs', 'blog']],
        ['docsとblogをお願いします', ['docs', 'blog']],
        ['docs和blog', ['docs', 'blog']],
        ['1번이랑6번', ['docs', 'blog']],
        ['docs랑 6번', ['docs', 'blog']],
        ['1. docs', ['docs']],
        ['#2', ['containers']],
        ['第2个', ['containers']],
        ['2~4', ['containers', 'browser', 'dex']],
        ['2-4번', ['containers', 'browser', 'dex']],
        ['2번부터 4번까지 설치해줘', ['containers', 'browser', 'dex']],
        ['2 to 4', ['containers', 'browser', 'dex']],
        ['전부', NAMES],
        ['전부 다 설치해줘', NAMES],
        ['모두 깔아줘', NAMES],
        ['다 설치해줘', NAMES],
        ['install all', NAMES],
        ['all of them please', NAMES],
        ['全部', NAMES],
        ['docs, docs, 1번', ['docs']],
        ['네 docs로 할게요', ['docs']],
    ])('한 번에 고른다: %s', (said, choices) => {
        expect(picked(said, SIX)).toEqual(choices);
    });

    it.each([
        'docs 빼고 전부', '1번 빼고', 'docs 말고 blog', 'docs 또는 blog', '3개만 추천해줘', '1~9', '0~6', '4~2', 'docs, 4~2', '1번이랑 9번', '둘 다', '나머지도', '2배 빠른 걸로', '2024-03 이후 것', '1/6',
    ])('무엇을 골랐는지 분명하지 않으면 모델이 정한다: %s', (said) => {
        expect(picked(said, SIX)).toBe('open');
    });

    it('둘뿐인 목록은 "둘 다" 로 고른다. 다 보이지 않은 목록은 "전부" 로 고르지 않는다', () => {
        expect(picked('둘 다 설치해줘', offered)).toEqual(['code-review', 'plugins/deploy']);
        expect(picked('both', offered)).toEqual(['code-review', 'plugins/deploy']);
        const many = choicesAnswer(MARKET, { name: 'market', choices: Array.from({ length: 30 }, (_, i) => ({ name: `p${i + 1}` })) }, 'ko');
        expect(picked('전부', many)).toBe('open');
        expect(picked('3', many)).toEqual(['p3']);
    });

    it('한 번에 너무 많이 고르면 나눠서 처리하게 모델에 맡긴다', () => {
        const names = Array.from({ length: INSTALL_PICK_MAX + 1 }, (_, i) => `p${i + 1}`);
        expect(picked('전부', listOf(names))).toBe('open');
        expect(picked(`1~${INSTALL_PICK_MAX}`, listOf(names))).toEqual(names.slice(0, INSTALL_PICK_MAX));
    });

    it('하나를 고른 뒤 같은 목록에서 또 고른다 — 사이에 낀 것이 확인 카드뿐이면', () => {
        for (const talk of [[SIX, card()], [SIX, card('docs'), `준비했어요.\n\n${card()}\n\n${card('b')}`]]) {
            for (const [said, choices] of [['docs', ['docs']], ['docs도', ['docs']], ['docs도 설치해줘', ['docs']], ['1번도', ['docs']], ['1번도 같이 깔아줘', ['docs']], ['그리고 docs랑 blog도', ['docs', 'blog']]] as const) {
                expect([said, picked(said, ...talk)]).toEqual([said, choices]);
            }
            for (const said of ['나머지도 설치해줘', '나머지도', '마지막 것도', 'docs 는 뭐야?', '그것도 설치해줘', 'dex 말고 다른 거']) expect([said, picked(said, ...talk)]).toEqual([said, 'open']);
            for (const said of ['고마워', '이제 뭐 하면 돼?', '3개월 뒤 날씨 알려줘', '9', 'docs-search 는 뭐야?', 'docs.example.com 은 어떤 곳이야?']) expect([said, picked(said, ...talk)]).toEqual([said, 'none']);
        }
        // 한도에 걸려 설치 화면을 안내한 답도 낀 것이 아니다
        expect(picked('2', SIX, accessAnswer(MARKET, 'GITHUB_RATE_LIMITED', 'ko'))).toEqual(['containers']);
        // 답을 받지 못한 말이 남아 있어도 같다
        expect(detectInstallIntent('2', installTalkOf([{ role: 'assistant', content: SIX }, { role: 'user', content: '1' }])).calls).toEqual([{ address: MARKET, choice: 'containers' }]);
    });

    it('다른 답변이 끼면 이름을 대며 설치해 달라고 할 때만 바로 부른다 — 번호는 그 답변의 것일 수 있다', () => {
        const said = '둘 다 문서를 읽는 서버입니다.';
        expect(picked('docs 설치해줘', SIX, said)).toEqual(['docs']);
        expect(picked('docs랑 blog 설치해줘', SIX, card(), said)).toEqual(['docs', 'blog']);
        for (const vague of ['2', '2번 설치해줘', 'docs랑 2번 설치해줘', 'docs', '그럼 docs로', '이것도 설치해줘']) expect([vague, picked(vague, SIX, said)]).toEqual([vague, 'open']);
        for (const other of ['고마워', '마지막으로 요약해줘', '전부 설명해줘']) expect([other, picked(other, SIX, said)]).toEqual([other, 'none']);
    });

    it('다른 번호 목록이 나왔으면 번호는 그 목록의 것이다 — 이 후보들을 다시 적은 목록은 다른 목록이 아니다', () => {
        for (const fruit of ['1. **사과** — 좋습니다\n2. 바나나', '골라 보세요:\n\n  1) 사과\n  2) 바나나\n\n어느 것이 좋으세요?', '1. 공식 문서\n2. 블로그']) {
            for (const talk of [[SIX, fruit], [SIX, card(), fruit], [SIX, fruit, card()], [SIX, fruit, '네, 그렇습니다.']]) {
                for (const number of ['2', '2번', '1번도']) expect([number, picked(number, ...talk)]).toEqual([number, 'none']);
                // 설치해 달라고 하거나 이름을 대면 이 목록의 이야기다
                for (const said of ['2번 설치해줘', 'docs로', 'docs, 2번']) expect([said, picked(said, ...talk)]).toEqual([said, 'open']);
                expect(picked('docs 설치해줘', ...talk)).toEqual(['docs']);
            }
            // 뒤에 다시 낸 목록의 번호는 그 목록의 것이다
            expect(picked('2', SIX, fruit, SIX)).toEqual(['containers']);
        }
        const paths = listOf(['apps/docs', 'apps/blog']);
        for (const [list, again] of [[SIX, '9번은 없습니다.\n\n1. docs\n2. containers'], [SIX, '1. **docs** — 공식 문서\n2. **blog** — 블로그'], [paths, '1. docs\n2. blog'], [SIX, '2024. 1 월의 일입니다']]) {
            expect([again, picked('2', list, again)]).toEqual([again, 'open']);
        }
    });

    it('오래된 목록은 보지 않는다', () => {
        const others = (n: number) => Array.from({ length: n }, (_, i) => `다른 답변 ${i}`);
        expect(picked('docs 설치해줘', SIX, ...others(INSTALL_TALK_LOOKBACK.OTHER_ANSWERS))).toEqual(['docs']);
        expect(picked('docs 설치해줘', SIX, ...others(INSTALL_TALK_LOOKBACK.OTHER_ANSWERS + 1))).toBe('none');
        expect(picked('docs', SIX, ...Array.from({ length: INSTALL_TALK_LOOKBACK.MESSAGES }, () => card()))).toBe('none');
        // 길어서 읽지 않는 답변은 다른 답변이다
        expect(picked('2', `${'가'.repeat(INSTALL_TALK_LOOKBACK.ANSWER_CHARS)}\n\n${SIX}`)).toBe('none');
    });

    it('목록이 여럿이면 마지막 것에서 고르고, 앞 목록의 이름을 말하면 도구가 보인다', () => {
        const other = listOf(['alpha', 'beta'], 'https://github.com/o/other');
        expect(detectInstallIntent('2', after(SIX, card(), other)).calls).toEqual([{ address: 'https://github.com/o/other', choice: 'beta' }]);
        expect(picked('blog도', SIX, card(), other, card())).toBe('open');
        expect(picked('6', SIX, card(), other, card())).toBe('none');
    });

    it('목록 없이 카드만 있어도 설치해 달라는 말이면 도구가 보인다', () => {
        expect(picked('superpowers도 설치해줘', card())).toBe('open');
        expect(picked('고마워', card())).toBe('none');
        expect(picked('superpowers도 설치해줘', '다른 답변')).toBe('none');
    });

    it('대화 이력의 모양을 믿지 않는다', () => {
        for (const history of [undefined, [], 'x', {}, [null], [undefined, { role: 'assistant' }], [{ role: 'assistant', content: 3 }], [{ role: 'user', content: SIX }]]) {
            expect(installTalkOf(history as never)).toBeUndefined();
        }
        expect(installTalkOf([null, { role: 'assistant', content: SIX }, null] as never)).toMatchObject({ replying: true, atList: true });
    });
});

describe('picksAfterReading — 주소와 함께 고르는 말을 한 턴, 그 주소를 읽은 뒤', () => {
    const CF = 'https://github.com/cloudflare/mcp-server-cloudflare';
    const NAMES = ['docs', 'docs-ai-search', 'blog', 'plugins/logs', 'browser'];
    const listed = (names: string[] = NAMES, address = CF) => choicesAnswer(address, { name: 'cf', choices: names.map((name) => ({ name })) }, 'ko');
    const picks = (said: string, answer: string | undefined) => picksAfterReading(said, answer).map((c) => c.choice);

    it.each([
        [`${CF} 에서 docs랑 blog 설치해줘`, ['docs', 'blog']],
        [`${CF} 의 blog, docs 설치해줘`, ['blog', 'docs']],
        [`install docs and blog from ${CF}`, ['docs', 'blog']],
        [`please install the docs-ai-search server from ${CF}`, ['docs-ai-search']],
        [`${CF} 에서 logs 설치해줘`, ['plugins/logs']],
        [`${CF} 설치해줘, 2번이랑 3번`, ['docs-ai-search', 'blog']],
        [`${CF} 전부 설치해줘`, NAMES],
    ])('나머지가 고르는 말뿐이면 그것을 고른다: %s', (said, chosen) => {
        expect(picksAfterReading(said, listed())).toEqual(chosen.map((choice) => ({ address: CF, choice })));
    });

    it.each([
        `${CF} 설치해줘`,
        `${CF} 에서 docs 설치하고 사용법도 알려줘`,
        `${CF} 에서 문서 찾는 것 설치해줘`,
        `${CF} 에서 docs 말고 blog 설치해줘`,
        `${CF} 에서 docs 빼고 다 설치해줘`,
        `${CF} 에서 docs나 blog 설치해줘`,
        `${CF} 에서 docs 설치해줘?`,
        `${CF} 에서 docs랑 없는것 설치해줘`,
        `${CF} 에서 9번 설치해줘`,
        `${CF} 에서 2개 설치해줘`,
        `${CF} 1.2.0 버전 설치해줘`,
        `install version 2 of ${CF}`,
    ])('다른 말이 섞였거나 무엇인지 분명하지 않으면 모델에 맡긴다: %s', (said) => {
        expect(picks(said, listed())).toEqual([]);
    });

    it('목록이 나오지 않았으면 고를 것이 없다 — 읽지 못했거나 하나뿐이었다', () => {
        for (const answer of [undefined, '', '**docs** 설치를 준비했습니다.', accessAnswer(CF, 'SOURCE_AUTH_REQUIRED', 'ko')]) expect(picks(`${CF} 에서 docs 설치해줘`, answer)).toEqual([]);
    });

    it('한 번에 너무 많이 고르면 나눠서 처리하게 모델에 맡긴다', () => {
        const many = Array.from({ length: INSTALL_PICK_MAX + 1 }, (_, i) => `pack-${String.fromCharCode(97 + i)}`);
        expect(picks(`${CF} 전부 설치해줘`, listed(many))).toEqual([]);
        expect(picks(`${CF} 전부 설치해줘`, listed(many.slice(1)))).toEqual(many.slice(1));
    });

    it('고른 것은 목록을 낸 그 주소로 부른다', () => {
        const folder = `${CF}/tree/main/apps`;
        expect(picksAfterReading(`${folder} 에서 docs 설치해줘`, listed(NAMES, folder))).toEqual([{ address: folder, choice: 'docs' }]);
    });
});

describe('withoutAnsweredChoices — 사용자가 이미 답한 질문은 다시 묻지 않는다', () => {
    const A = 'https://github.com/o/r';
    const B = 'https://github.com/o/other';
    const FOLDER = `${A}/tree/main/apps`;
    const list = (address = A, language = 'ko') => choicesAnswer(address, { name: 'r', choices: ['docs', 'blog', 'plugins/logs'].map((name) => ({ name })) }, language);
    const card = (choice: string, address = A) => `**${choice}** 설치를 준비했습니다.\n\n[설치 확인](/install/p1?address=${encodeURIComponent(address)}&choice=${encodeURIComponent(choice)})`;
    const shown = (said: string | undefined, answers: string[]) => withoutAnsweredChoices(answers, said).map((answer) => answers.indexOf(answer));

    it.each([
        ['이름', `회사에서 쓸 건데 ${A} 에서 docs랑 blog 설치해줘`, [list(), card('docs'), card('blog')], [1, 2]],
        ['이름의 마지막 조각', `${A} 의 logs 설치하고 사용법도 알려줘`, [list(), card('plugins/logs')], [1]],
        ['번호', `${A} 설치해줘. 1번이랑 2번이 필요해`, [list(), card('docs'), card('blog')], [1, 2]],
        ['전부', `${A} 전부 설치하고 요약해줘`, [list(), card('docs'), card('blog'), card('plugins/logs')], [1, 2, 3]],
        ['다른 언어', `install docs from ${A}, I need it for work`, [list(A, 'en'), card('docs')], [1]],
        ['말한 것 가운데 하나', `${A} 에서 docs 말고 blog 설치해줘`, [list(), card('blog')], [1]],
        ['주소 없이', 'docs 를 설치하고 어떻게 쓰는지 알려줘', [list(), card('docs')], [1]],
        ['주소마다', `${A} 랑 ${B} 에서 docs 설치하고 비교해줘`, [list(), list(B), card('docs'), card('docs', B)], [2, 3]],
    ])('사용자가 고른 것이 이어 나왔으면 목록을 뺀다: %s', (_what, said, answers, kept) => {
        expect(shown(said, answers)).toEqual(kept);
    });

    it.each([
        ['모델이 스스로 골랐다', `회사에서 쓸 건데 ${A} 설치해줘`, [list(), card('docs')]],
        ['뜻으로 골랐다', `${A} 에서 문서 찾는 것만 설치해줘`, [list(), card('docs')]],
        ['말한 것보다 더 골랐다', `${A} 에서 docs 설치하고 사용법도 알려줘`, [list(), card('docs'), card('blog')]],
        ['말하지 않은 것을 골랐다', `${A} 에서 docs 설치하고 사용법도 알려줘`, [list(), card('blog')]],
        ['아직 아무것도 나오지 않았다', `${A} 에서 docs 설치하고 사용법도 알려줘`, [list()]],
        ['읽지 못했다는 안내뿐이다', `${A} 에서 docs 설치하고 사용법도 알려줘`, [list(), accessAnswer(A, 'SOURCE_AUTH_REQUIRED', 'ko')]],
        ['다른 주소에서 나왔다', `${A} 에서 docs 설치하고 사용법도 알려줘`, [list(), card('docs', B)]],
        ['같은 저장소의 다른 폴더에서 나왔다', `${FOLDER} 에서 docs 설치하고 사용법도 알려줘`, [list(FOLDER), card('docs')]],
        ['주소에 적힌 번호다', `${A}#2 설치하고 사용법도 알려줘`, [list(), card('blog')]],
        ['그 뒤에 새로 물었다', `${A} 에서 docs 설치하고 사용법도 알려줘`, [card('docs'), list()]],
        ['설치 답변이 아니다', `${A} 에서 docs 설치하고 사용법도 알려줘`, [list(), '그 밖의 글']],
        ['사용자가 쓴 글이 없다', undefined, [list(), card('docs')]],
        ['설치 요청으로 보지 않는 긴 글이다', `${A} 에서 docs 설치하고 ${'가'.repeat(INSTALL_ADDRESS_MAX_CHARS)}`, [list(), card('docs')]],
    ])('그 밖에는 남긴다: %s', (_what, said, answers) => {
        expect(shown(said, answers)).toEqual(answers.map((_, i) => i));
    });

    it('목록이 아닌 것은 빼지 않는다', () => {
        const answers = [card('docs'), '그 밖의 글', card('docs')];
        expect(withoutAnsweredChoices(answers, `${A} 에서 docs 설치해줘`)).toEqual(answers);
        expect(withoutAnsweredChoices([], 'docs')).toEqual([]);
    });
});

describe('도구 노출과 첫 턴', () => {
    const names = [INSTALL_TOOL_NAME, 'web_search', 'create_plan'];

    it('설치 요청 턴에만 도구를 싣는다', () => {
        const select = (message: string, answer?: string) => selectTurnTools({
            allTools: [tool(INSTALL_TOOL_NAME)], merged: [], userMcpAutoOn: [], message, installTalk: installTalkOf(answer ? [{ role: 'assistant', content: answer }] : []),
        }).map((t) => t.function.name);
        expect(select(`${PW} 설치해줘`)).toContain(INSTALL_TOOL_NAME);
        expect(select('안녕')).not.toContain(INSTALL_TOOL_NAME);
        expect(select('2', choicesAnswer('a/b', { name: 'b', choices: [{ name: 'x' }, { name: 'y' }] }, 'ko'))).toContain(INSTALL_TOOL_NAME);
        expect(select('2')).not.toContain(INSTALL_TOOL_NAME);
    });

    it('설치만 요청하면 호출을 미리 만든다 — 도구를 모르는 모델이어도', () => {
        const presetToolCalls = [{ name: INSTALL_TOOL_NAME, args: { address: PW } }];
        expect(plan(`${PW} 설치해줘`, names)).toMatchObject({ presetToolCalls, presetOnly: true });
        expect(plan(`${PW} 설치해줘`, names, { toolCalling: false })).toMatchObject({ tools: [], presetToolCalls, presetOnly: true });
    });

    it('도구가 이 턴에 없으면(내부 전용 등) 만들지 않는다', () => {
        const p = plan(`${PW} 설치해줘`, ['web_search']);
        expect(p.presetToolCalls).toEqual([]);
        expect(p.forcedFirstTurnToolName).toBeUndefined();
    });

    it('다른 요청이 섞이면 그 주소로 먼저 부르고 모델이 이어 간다 — 이 턴에 그 도구를 쓰는 모델일 때만', () => {
        const mixed = `${PW} 설치해줘 그리고 캡처 하나 찍어줘`;
        expect(plan(mixed, names)).toMatchObject({ presetToolCalls: [{ name: INSTALL_TOOL_NAME, args: { address: PW } }], presetOnly: false });
        expect(plan(mixed, names, { toolCalling: false }).presetToolCalls).toEqual([]);
        expect(plan(mixed, ['web_search']).presetToolCalls).toEqual([]);
    });

    it('설치할 주소가 있으면 설치가 먼저다 — 주소 속의 낱말이 다른 도구를 부르지 않게', () => {
        const integration = { id: 'maps', forcedFirstTurnTool: (message: string) => (/maps/.test(message) ? 'maps_tool' : undefined) } as unknown as ChatTurnIntegration;
        __setChatTurnIntegrationsForTest([integration]);
        const forced = (message: string) => plan(message, [...names, 'maps_tool']).forcedFirstTurnToolName;
        for (const [word, other] of [['websearch', 'web_search'], ['create_plan', 'create_plan'], ['maps', 'maps_tool']]) {
            const address = `https://github.com/o/${word}`;
            expect(forced(`${address} 저장소 봐줘`)).toBe(other);
            for (const message of [`${address} 설치해줘`, `회사에서 쓸 건데 ${address} 설치해줘`]) {
                expect(plan(message, [...names, 'maps_tool']).presetToolCalls).toMatchObject([{ args: { address } }]);
                expect(forced(message)).toBeUndefined();
            }
        }
        __setChatTurnIntegrationsForTest(null);
        // 설치 도구가 이 턴에 없어도 종전대로
        expect(plan(`오늘 나온 뉴스를 검색해줘. 그리고 ${PW} 설치해줘`, ['web_search']).forcedFirstTurnToolName).toBe('web_search');
    });

    it('앞 답변에서 고른 것을 그대로 부른다', () => {
        const history = [{ role: 'assistant', content: choicesAnswer('a/b', { name: 'b', choices: [{ name: 'x' }, { name: 'y' }] }, 'en') }];
        expect(plan('2', names, { history }).presetToolCalls).toEqual([{ name: INSTALL_TOOL_NAME, args: { address: 'a/b', choice: 'y' } }]);
        expect(plan('y, x', names, { history }).presetToolCalls.map((c) => c.args.choice)).toEqual(['y', 'x']);
    });
});
