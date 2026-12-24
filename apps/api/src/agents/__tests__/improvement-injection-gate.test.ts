/**
 * 옛 F2 지침 주입 게이트 — 플래그가 꺼져 있으면 종전과 똑같고, 켜져 있어도 RSI kill-switch 가 막는다.
 */
import type { AgentSelection } from '../types';

const getApprovedPromptAdditions = jest.fn();
const readKillSwitch = jest.fn();

const selection = { primaryAgent: 'general', phase: 'planning' } as unknown as AgentSelection;
const FLAG = 'AGENT_IMPROVEMENT_INJECTION_ENABLED';

/** 플래그는 모듈을 읽을 때 정해진다 — 값마다 모듈을 새로 읽는다 */
async function promptWith(flag: string | undefined): Promise<string> {
    if (flag === undefined) delete process.env[FLAG];
    else process.env[FLAG] = flag;
    jest.resetModules();
    jest.doMock('../learning', () => ({ getAgentLearningSystem: () => ({ getApprovedPromptAdditions }) }));
    jest.doMock('../../rsi/kill-switch', () => ({ readKillSwitch }));
    jest.doMock('../../runtime-ports/skill-runtime', () => ({
        getSkillRuntime: () => ({ isOfferEnabled: () => false, buildManifestPrompt: async () => null, getSkillsForAgent: async () => [] }),
    }));
    const { getAgentSystemMessage } = await import('../system-prompt');
    return (await getAgentSystemMessage(selection, 'u1', 'ko')).prompt;
}

describe('승인된 개선 지침 주입', () => {
    const original = process.env[FLAG];
    beforeEach(() => {
        jest.clearAllMocks();
        getApprovedPromptAdditions.mockResolvedValue(['구체적인 예시와 함께 설명']);
        readKillSwitch.mockResolvedValue({ engaged: false });
    });
    afterAll(() => {
        if (original === undefined) delete process.env[FLAG];
        else process.env[FLAG] = original;
    });

    it('플래그가 꺼져 있으면 제안도 kill-switch 도 읽지 않는다', async () => {
        const prompt = await promptWith(undefined);
        expect(prompt).not.toContain('개선 지침');
        expect(getApprovedPromptAdditions).not.toHaveBeenCalled();
        expect(readKillSwitch).not.toHaveBeenCalled();
    });

    it('플래그가 켜지고 kill-switch 가 꺼져 있으면 종전처럼 붙인다', async () => {
        const off = await promptWith('false');
        const on = await promptWith('true');
        expect(on).toBe(`${off}\n\n## 개선 지침 (운영 피드백 반영)\n- 구체적인 예시와 함께 설명\n`);
    });

    it('kill-switch 가 켜지면 플래그가 켜져 있어도 넣지 않고, 제안을 읽지도 않는다', async () => {
        const off = await promptWith('false');
        readKillSwitch.mockResolvedValue({ engaged: true });
        expect(await promptWith('true')).toBe(off);
        expect(getApprovedPromptAdditions).not.toHaveBeenCalled();
    });
});
