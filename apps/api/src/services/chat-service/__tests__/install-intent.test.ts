/**
 * 설치 요청 판정 — 어떤 문장에서 설치 도구를 보이고(expose)·부르게 하고(force)·바로 부르는가(call).
 */
import { buildExternalToolPlan } from '../external-tool-plan';
import { choiceLabel, choicesAnswer } from '../../../install/answer';
import { INSTALL_TOOL_NAME } from '../../../config/install';
import { detectInstallIntent, previousAnswerOf } from '../install-intent';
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
    ])('%s', (message, address) => {
        expect(detectInstallIntent(message)).toEqual({ expose: true, force: true, call: { address } });
    });

    it('다른 도구의 설치 명령을 그대로 붙여 넣으면 명령이 곧 설치 요청이다', () => {
        for (const line of ['npx skills add vercel-labs/agent-skills', '/plugin marketplace add obra/superpowers-marketplace', 'claude mcp add playwright npx @playwright/mcp@latest']) {
            expect(detectInstallIntent(line).call).toEqual({ address: line });
        }
    });

    it('붙여 넣은 설정은 설정 부분만 넘긴다', () => {
        const json = '{"mcpServers":{"pw":{"command":"npx","args":["-y","@playwright/mcp@0.0.80"]}}}';
        expect(detectInstallIntent(`이거 설치해줘\n\`\`\`json\n${json}\n\`\`\``).call).toEqual({ address: json });
        expect(detectInstallIntent(`${json} 설치해줘`).call).toEqual({ address: json });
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
    ])('첫 턴에 부르게 한다: %s', (message) => {
        expect(detectInstallIntent(message)).toEqual({ expose: true, force: true, call: null });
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
    ])('도구만 보인다: %s', (message) => {
        expect(detectInstallIntent(message)).toEqual({ expose: true, force: false, call: null });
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
    ])('%s', (message) => {
        expect(detectInstallIntent(message)).toEqual({ expose: false, force: false, call: null });
    });
});

it.each([`${PW} 설치해서 쓰고 있어`, `${PW} 설치해 둔 거 어디 있어`, `${PW} 깔아 놓은 거 열어봐`])('이미 설치한 이야기는 스스로 부르지 않는다: %s', (message) => {
    expect(detectInstallIntent(message)).toMatchObject({ force: false, call: null });
});

describe('앞 답변의 후보 목록에서 고르는 턴', () => {
    const offered = choicesAnswer('https://github.com/o/market', { name: 'market', choices: [{ name: 'code-review', description: 'Reviews code' }, { name: 'plugins/deploy' }] }, 'ko');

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
        expect(detectInstallIntent(message, offered)).toEqual({ expose: true, force: true, call: { address: 'https://github.com/o/market', choice } });
    });

    it('목록에 없는 답이면 도구만 보인다', () => {
        for (const said of ['9', '0', '2.5', '둘 다 무슨 차이야?', 'code-review 는 무슨 일을 해?', 'code-review 랑 deploy', 'my-code-review 설치해줘', 'deploy-tools']) {
            expect(detectInstallIntent(said, offered)).toEqual({ expose: true, force: false, call: null });
        }
    });

    it('이름에 설치를 뜻하는 낱말·띄어쓰기·주소 모양이 있어도 고를 수 있다', () => {
        const names = ['skill-creator', 'install-helper', 'MCP Server', 'pdf', 'pdf forms', 'anthropics/pdf', 'owner/skill-x', '문서 도우미'];
        const list = choicesAnswer('https://github.com/o/market', { name: 'market', choices: names.map((name) => ({ name })) }, 'ko');
        const pick = (said: string) => detectInstallIntent(said, list).call?.choice;
        for (const name of names) expect([name, pick(`${name} 설치해줘`), pick(name)]).toEqual([name, name, name]);
        // 두 곳의 마지막 조각이 같으면 온전한 이름이 이긴다
        expect(pick('pdf')).toBe('pdf');
        expect(pick('skill-x 로 설치해줘')).toBe('owner/skill-x');
        // 질문은 고른 것이 아니다
        expect(pick('skill-creator?')).toBeUndefined();
    });

    it('잘려서 적힌 이름도 그대로 고를 수 있다', () => {
        const long = `plugins/${'a'.repeat(200)}`;
        const list = choicesAnswer('o/r', { name: 'r', choices: [{ name: long }, { name: 'b' }] }, 'ko');
        expect(detectInstallIntent('1', list).call).toEqual({ address: 'o/r', choice: choiceLabel(long) });
    });

    it('고른 것이 아니면 새 주소로 본다', () => {
        expect(detectInstallIntent('https://github.com/o/code-review 설치해줘', offered).call).toEqual({ address: 'https://github.com/o/code-review' });
    });

    it('새 주소를 주면 앞 목록을 보지 않는다', () => {
        expect(detectInstallIntent(`${PW} 설치해줘`, offered).call).toEqual({ address: PW });
    });

    it('직전이 답변일 때만 후보로 본다', () => {
        expect(previousAnswerOf([{ role: 'user', content: 'x' }, { role: 'assistant', content: offered }])).toBe(offered);
        expect(previousAnswerOf([{ role: 'assistant', content: offered }, { role: 'user', content: 'x' }])).toBeUndefined();
        expect(previousAnswerOf([])).toBeUndefined();
    });
});

describe('도구 노출과 첫 턴', () => {
    const names = [INSTALL_TOOL_NAME, 'web_search', 'create_plan'];

    it('설치 요청 턴에만 도구를 싣는다', () => {
        const select = (message: string, previousAnswer?: string) => selectTurnTools({
            allTools: [tool(INSTALL_TOOL_NAME)], merged: [], userMcpAutoOn: [], message, ...(previousAnswer ? { previousAnswer } : {}),
        }).map((t) => t.function.name);
        expect(select(`${PW} 설치해줘`)).toContain(INSTALL_TOOL_NAME);
        expect(select('안녕')).not.toContain(INSTALL_TOOL_NAME);
        expect(select('2', choicesAnswer('a/b', { name: 'b', choices: [{ name: 'x' }, { name: 'y' }] }, 'ko'))).toContain(INSTALL_TOOL_NAME);
    });

    it('설치만 요청하면 호출을 미리 만든다 — 도구를 모르는 모델이어도', () => {
        const call = { name: INSTALL_TOOL_NAME, args: { address: PW } };
        expect(plan(`${PW} 설치해줘`, names)).toMatchObject({ presetToolCall: call, forcedFirstTurnToolName: INSTALL_TOOL_NAME });
        expect(plan(`${PW} 설치해줘`, names, { toolCalling: false })).toMatchObject({ tools: [], presetToolCall: call });
    });

    it('도구가 이 턴에 없으면(내부 전용 등) 만들지 않는다', () => {
        const p = plan(`${PW} 설치해줘`, ['web_search']);
        expect(p.presetToolCall).toBeUndefined();
        expect(p.forcedFirstTurnToolName).toBeUndefined();
    });

    it('다른 요청이 섞이면 첫 턴에 부르게만 한다', () => {
        const p = plan(`${PW} 설치해줘 그리고 캡처 하나 찍어줘`, names);
        expect(p.presetToolCall).toBeUndefined();
        expect(p.forcedFirstTurnToolName).toBe(INSTALL_TOOL_NAME);
    });

    it('설치할 주소가 있으면 설치가 먼저다 — 주소 속의 낱말이 다른 도구를 부르지 않게', () => {
        const integration = { id: 'maps', forcedFirstTurnTool: (message: string) => (/maps/.test(message) ? 'maps_tool' : undefined) } as unknown as ChatTurnIntegration;
        __setChatTurnIntegrationsForTest([integration]);
        const forced = (message: string) => plan(message, [...names, 'maps_tool']).forcedFirstTurnToolName;
        for (const [word, other] of [['websearch', 'web_search'], ['create_plan', 'create_plan'], ['maps', 'maps_tool']]) {
            const address = `https://github.com/o/${word}`;
            expect(forced(`${address} 저장소 봐줘`)).toBe(other);
            expect(plan(`${address} 설치해줘`, names)).toMatchObject({ presetToolCall: { args: { address } }, forcedFirstTurnToolName: INSTALL_TOOL_NAME });
            expect(forced(`회사에서 쓸 건데 ${address} 설치해줘`)).toBe(INSTALL_TOOL_NAME);
        }
        __setChatTurnIntegrationsForTest(null);
        // 설치 도구가 이 턴에 없어도 종전대로
        expect(plan(`오늘 나온 뉴스를 검색해줘. 그리고 ${PW} 설치해줘`, ['web_search']).forcedFirstTurnToolName).toBe('web_search');
    });

    it('앞 답변에서 고른 것을 그대로 부른다', () => {
        const history = [{ role: 'assistant', content: choicesAnswer('a/b', { name: 'b', choices: [{ name: 'x' }, { name: 'y' }] }, 'en') }];
        expect(plan('2', names, { history }).presetToolCall).toEqual({ name: INSTALL_TOOL_NAME, args: { address: 'a/b', choice: 'y' } });
    });
});
