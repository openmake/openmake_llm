/**
 * 에이전트 작업 단계의 이름(apps/web/messages 의 `agentTasks.stepNames`)이 서버가 저장하는 종류를 빠짐없이 덮는가.
 * 이름이 없으면 화면이 `tool_result` 같은 코드를 그대로 보인다. 서버에는 종류의 목록이 없어(감사 목록은 일부만 싣는다) 기록하는 자리의 글을 읽는다.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { TASK_AUDIT_STEP_TYPES } from '../../data/repositories/agent-task-audit-repository';
import { GUIDANCE_STEP_TYPE, MODEL_STEP_TYPE, shownSteps } from '../../rsi/guidance-note';

const SRC = resolve(__dirname, '../..');
const messages = (locale: string) => JSON.parse(readFileSync(resolve(SRC, `../../web/messages/${locale}.json`), 'utf8')) as { agentTasks: { stepNames: Record<string, string>; subagentSteps: Record<string, string> } };

const files = [join(SRC, 'services/AgentTaskService.ts'), ...readdirSync(join(SRC, 'services/agent-task')).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts')).map((f) => join(SRC, 'services/agent-task', f))];

/** 단계를 남기는 글에서 종류를 뽑는다: `stepType: 'x'`, `stepType = 조건 ? 'x' : 'y'`, `emitStep('x', …)`, `const STEP_SWITCH = 'x'` */
function recorded(source: string): string[] {
    const places = [
        ...source.matchAll(/\b(?:stepType|stType)\b\s*[:=]([^,;}]*)/g),
        ...source.matchAll(/\b(?:emitStep|emit|onNote|addNote)(?:\?\.)?\(([^,{]*),/g),
        ...source.matchAll(/\bconst STEP_\w+ = ([^;]*);/g),
    ];
    return places.flatMap(([, value]) => {
        // 조건식은 고르는 두 값만 본다 — 조건 안의 글(status === 'x')은 종류가 아니다
        const chosen = value!.includes('?') ? value!.slice(value!.indexOf('?')) : value!;
        return [...chosen.matchAll(/'([a-z]+(?:_[a-z]+)*)'/g)].map((m) => m[1]!);
    });
}

describe('작업 단계의 이름', () => {
    const written = new Set([...files.flatMap((f) => recorded(readFileSync(f, 'utf8'))), ...TASK_AUDIT_STEP_TYPES, GUIDANCE_STEP_TYPE]);

    it('기록하는 자리를 실제로 읽는다', () => {
        expect([...written]).toEqual(expect.arrayContaining([
            'plan', 'assistant', 'assistant_tool_call', 'tool_result', 'artifact', 'diff', 'steering', 'plan_edit', 'retry', 'thinking_downgrade', 'context_trim', 'output_repetition',
            'model_switch', 'model_fallback', 'sandbox_wait', 'sandbox_unavailable', 'hitl_degrade', 'final_turn', 'test_verify', 'spreadsheet_verify', 'judge', 'judge_shadow', 'verify_skipped',
        ]));
    });

    it.each(['ko', 'en', 'ja', 'zh', 'de'])('%s — 저장하는 종류마다 이름이 있고, 없는 종류의 이름은 없다', (locale) => {
        const names = Object.keys(messages(locale).agentTasks.stepNames);
        expect([...written].filter((type) => !names.includes(type))).toEqual([]);
        // deliver_first 를 남기는 서버 변경은 따로 올라온다
        expect(names.filter((name) => !written.has(name) && name !== 'deliver_first')).toEqual([]);
    });

    it.each(['ko', 'en', 'ja', 'zh', 'de'])('%s — 병렬 에이전트의 활동도 종류마다 이름이 있다', (locale) => {
        const union = /type SubagentStepType = ([^;]*);/.exec(readFileSync(join(SRC, 'services/agent-task/subagent-trace.ts'), 'utf8'))![1]!;
        // 핸드오프 봉투는 감사용 기록이라 경로가 단계에서 뺀다
        const kinds = [...union.matchAll(/'(\w+)'/g)].map((m) => m[1]!).filter((kind) => kind !== 'handoff');
        expect(kinds).toContain('tool_result');
        expect(Object.keys(messages(locale).agentTasks.subagentSteps).sort()).toEqual(kinds.sort());
        expect(readFileSync(join(SRC, 'routes/agent-task-subagent.routes.ts'), 'utf8')).toMatch(/step_type === HANDOFF_STEP_TYPE\) \{[^}]*continue; \}/);
    });

    it('이름을 붙이지 않은 rsi_model 은 화면에 가지 않는다', () => {
        expect(shownSteps([{ step_type: MODEL_STEP_TYPE }, { step_type: GUIDANCE_STEP_TYPE }])).toEqual([{ step_type: GUIDANCE_STEP_TYPE }]);
    });
});
