/**
 * RSI 설정 — 기본값이 전부 안전측인지, 잘못된 값이 부팅에서 막히는지.
 */
import { applySettingsOverlay, loadConfig } from '../env';
import { RSI_LIVE_FLAG_KEYS } from '../rsi';
import { SETTING_DEFS_BY_KEY } from '../system-settings-registry';

const KEYS = ['RSI_MANUAL_SECOND_APPROVER', 'RSI_MANUAL_CRITIQUE_DAILY_TOKENS', 'RSI_NOTICE_ENABLED', 'RSI_ENABLED', 'RSI_CYCLE_ENABLED', 'RSI_ALLOW_SAME_MODEL_CRITIC', 'RSI_ALLOW_SINGLE_ORG_EVIDENCE', 'RSI_CODE_AGENT_SURFACE_ENABLED', 'RSI_PROPOSE_SKILL_REVISIONS', 'RSI_INJECTION_ENABLED', 'RSI_AUTO_PROMOTE', 'RSI_CYCLE_BUDGET_TOKENS', 'RSI_EVAL_BUDGET_AGENT_TASK_TOKENS', 'RSI_EVAL_BUDGET_CHAT_TOKENS', 'RSI_EVAL_BUDGET_CODE_AGENT_TOKENS', 'RSI_CANDIDATE_TTL_DAYS', 'RSI_EVIDENCE_RETENTION_DAYS', 'RSI_RUBRIC_DRAFT_RETENTION_DAYS', 'RSI_CANARY_STAGES', 'RSI_KILL_SWITCH', 'RSI_REPLACE_F2'];

describe('RSI 설정', () => {
    const original = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
    beforeEach(() => { for (const k of KEYS) delete process.env[k]; });
    afterEach(() => {
        applySettingsOverlay({});
        for (const k of KEYS) {
            if (original[k] === undefined) delete process.env[k];
            else process.env[k] = original[k];
        }
    });

    it('아무것도 설정하지 않으면 수집·주입이 꺼져 있고 카나리에 전체 공개가 없다', () => {
        expect(loadConfig().rsi).toEqual({
            noticeEnabled: false,
            enabled: false,
            cycleEnabled: false,
            injectionEnabled: false,
            replacesF2: false,
            allowSameModelCritic: false,
            allowSingleOrgEvidence: false,
            codeAgentSurface: false,
            proposesSkillRevisions: false,
            manualSecondApprover: true,
            manualCritiqueDailyTokens: 60_000,
            autoPromote: false,
            cycleBudgetTokens: 200_000,
            evalBudgetTokens: { agent_task: 30_000_000, chat: 16_000_000, code_agent: 24_000_000 },
            candidateTtlDays: 90,
            evidenceRetentionDays: 90,
            rubricDraftRetentionDays: 90,
            canaryStages: ['admin', 'opt_in'],
        });
    });

    it('직접 쓴 지침의 두 번째 승인자는 화면에서 끌 수 없다 — 재시작이 필요한 env 로만 바뀐다', () => {
        // 설정 화면과 그 API 는 등록된 키만 받는다
        expect(RSI_LIVE_FLAG_KEYS).not.toContain('RSI_MANUAL_SECOND_APPROVER');
        expect(SETTING_DEFS_BY_KEY.has('RSI_MANUAL_SECOND_APPROVER')).toBe(false);
    });

    it('env 값이 반영된다', () => {
        process.env.RSI_NOTICE_ENABLED = 'true';
        process.env.RSI_ENABLED = 'true';
        process.env.RSI_CYCLE_ENABLED = 'true';
        process.env.RSI_INJECTION_ENABLED = 'true';
        process.env.RSI_ALLOW_SAME_MODEL_CRITIC = 'true';
        process.env.RSI_ALLOW_SINGLE_ORG_EVIDENCE = 'true';
        process.env.RSI_CODE_AGENT_SURFACE_ENABLED = 'true';
        process.env.RSI_PROPOSE_SKILL_REVISIONS = 'true';
        process.env.RSI_CYCLE_BUDGET_TOKENS = '1000';
        process.env.RSI_EVAL_BUDGET_AGENT_TASK_TOKENS = '2000';
        process.env.RSI_EVAL_BUDGET_CHAT_TOKENS = '3000';
        process.env.RSI_EVAL_BUDGET_CODE_AGENT_TOKENS = '4000';
        process.env.RSI_CANDIDATE_TTL_DAYS = '7';
        process.env.RSI_EVIDENCE_RETENTION_DAYS = '30';
        process.env.RSI_RUBRIC_DRAFT_RETENTION_DAYS = '14';
        process.env.RSI_CANARY_STAGES = 'admin, opt_in, all';
        process.env.RSI_MANUAL_SECOND_APPROVER = 'false';
        process.env.RSI_MANUAL_CRITIQUE_DAILY_TOKENS = '5000';
        expect(loadConfig().rsi).toEqual({
            noticeEnabled: true, enabled: true, cycleEnabled: true, injectionEnabled: true, replacesF2: false, allowSameModelCritic: true, allowSingleOrgEvidence: true, codeAgentSurface: true, proposesSkillRevisions: true, autoPromote: false,
            manualSecondApprover: false, manualCritiqueDailyTokens: 5000, cycleBudgetTokens: 1000, evalBudgetTokens: { agent_task: 2000, chat: 3000, code_agent: 4000 }, candidateTtlDays: 7, evidenceRetentionDays: 30, rubricDraftRetentionDays: 14,
            canaryStages: ['admin', 'opt_in', 'all'],
        });
    });

    it('자동 승격은 켤 수 없다 — true 를 주면 부팅이 이유와 함께 멈춘다', () => {
        process.env.RSI_AUTO_PROMOTE = 'true';
        expect(() => loadConfig()).toThrow(/RSI_AUTO_PROMOTE 는 켤 수 없습니다/);
        process.env.RSI_AUTO_PROMOTE = 'false';
        expect(loadConfig().rsi.autoPromote).toBe(false);
    });

    it('사이클은 수집이 켜져 있어야 켜지고, 옛 F2 제안을 대신하는 것은 사이클이 돌 때만이다 — 수집만 켜면 F2 가 그대로 돈다', () => {
        const read = () => { const { enabled, cycleEnabled, replacesF2 } = loadConfig().rsi; return [enabled, cycleEnabled, replacesF2]; };
        process.env.RSI_REPLACE_F2 = 'true';
        process.env.RSI_CYCLE_ENABLED = 'true';
        expect(read()).toEqual([false, false, false]);
        process.env.RSI_ENABLED = 'true';
        expect(read()).toEqual([true, true, true]);
        delete process.env.RSI_CYCLE_ENABLED;
        expect(read()).toEqual([true, false, false]);
    });

    it.each([
        ['RSI_ENABLED', '1'],
        ['RSI_REPLACE_F2', 'yes'],
        ['RSI_KILL_SWITCH', 'on'],
        ['RSI_CYCLE_BUDGET_TOKENS', '0'],
        ['RSI_EVAL_BUDGET_AGENT_TASK_TOKENS', '-1'],
        ['RSI_EVAL_BUDGET_CHAT_TOKENS', '0'],
        ['RSI_EVAL_BUDGET_CODE_AGENT_TOKENS', '0'],
        ['RSI_CANDIDATE_TTL_DAYS', '1.5'],
        ['RSI_CANARY_STAGES', 'opt_in,admin'],
        ['RSI_CANARY_STAGES', 'admin,admin'],
        ['RSI_CANARY_STAGES', 'admin,everyone'],
        ['RSI_CANARY_STAGES', ','],
    ])('잘못된 값은 부팅에서 막는다: %s=%s', (key, value) => {
        process.env[key] = value;
        expect(() => loadConfig()).toThrow(new RegExp(key));
    });

    it('관리자 화면에서 바꾸는 키는 플래그와 kill-switch 뿐이고, 자동 승격은 설정 키가 아니다', () => {
        const registered = [...SETTING_DEFS_BY_KEY.keys()].filter((k) => k.startsWith('RSI_'));
        expect(registered.sort()).toEqual([...RSI_LIVE_FLAG_KEYS].sort());
        expect(registered).not.toContain('RSI_AUTO_PROMOTE');
        applySettingsOverlay({ RSI_ENABLED: 'true' });
        expect(loadConfig().rsi).toMatchObject({ enabled: true, injectionEnabled: false });
    });
});
