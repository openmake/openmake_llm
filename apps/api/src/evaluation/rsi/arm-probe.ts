/**
 * 실제 모델로 돌릴 때 한 팔의 조건을 이 프로세스 안에서만 바꾸고(운영 코드는 그대로다), 그 팔이 부른 모델과 쓴 토큰을 센다.
 *
 *  · 지침: 승격된 지침의 조회(rsi/guidance)가 승격 표 대신 후보를 돌려주게 한다. 상한에 맞춰 고르고 구획을 만들어 싣는 것은 운영 코드가 그대로
 *    하므로, 재는 글과 승격한 뒤에 싣는 글이 글자도 자리도 같다. 승격할 표면에만 싣는다 — 채팅 후보는 채팅이 띄운 작업에 실리지 않는다.
 *    함께 실을 지침(companions)을 주면 두 팔 모두에 싣고, 후보는 그 뒤에 놓는다 — 새로 승격한 지침이 놓이는 자리다.
 *  · 토큰·모델: LLMClient.chat 을 지나는 모든 호출과, 그것을 덮어쓴 역할 클라이언트(OAuth provider)의 호출을 센다 — 한 케이스가 모델을 여러 번
 *    부르므로 마지막 응답의 사용량만으로는 모자란다.
 *  · 예산: 이 팔이 쓸 수 있는 토큰을 다 쓰면 다음 호출을 막는다.
 *  · 시드: 로컬 모델 호출에 표본 시드를 싣는다. 외부 provider 는 받지 않는 곳이 있어 싣지 않는다.
 *
 * 한 번에 한 팔만 돌린다.
 *
 * @module evaluation/rsi/arm-probe
 */
import { LLMClient } from '../../llm';
import { estimateMessageTokens, estimateTokens } from '../../llm/model-pool';
import type { ChatMessage, UsageMetrics } from '../../llm/types';
import type { createProviderRoleClient } from '../../providers/chatgpt-oauth/role-client';
import type { GuidanceAudience, GuidanceItem, resolveGuidance, selectGuidance, setGuidanceSource } from '../../rsi/guidance';
import type { isRsiInjectionAllowed, readKillSwitch } from '../../rsi/kill-switch';
import { clientNotes } from './code-agent-contract';
import { besideCandidate, type Companions } from './companion-guidance';
import { BudgetExceededError } from './paired-runner';
import type { RsiSurface } from './split-types';

/**
 * 도구 정의·도구 호출 인자·도구 결과에 곱하는 값 — 추정기(llm/model-pool)는 산문에서는 실제보다 크지만 JSON 에서는 실제의 61% 만 나온다
 * (llm/exact-tokenizer 의 실측). base64·hex 처럼 병합되지 않는 글은 이래도 모자랄 수 있다.
 */
const STRUCTURED_FACTOR = 1.7;

export interface ArmConditions {
    instruction: string | null;
    /** 돌리는 케이스의 표면 — 후보는 이 표면에만 싣는다 */
    surface: RsiSurface;
    /** 두 팔에 함께 싣는 지침 — 없으면 기준은 지침 없음이다 */
    companions?: Companions;
    seed: number;
    remainingTokens: number;
}

export interface ArmUsage {
    tokens: number;
    /** 답은 왔는데 토큰 사용량이 없거나 한쪽(입력·출력)만 온 호출 수 — 0 이 아니면 비용 비교에 쓸 수 없다 */
    unreportedCalls: number;
    /** 도중에 끊기거나 실패해 토큰을 어림한 호출 수 — 어림한 값도 tokens 에 들어 있다. 다시 시도해 통과한 실행에도 있을 수 있다 */
    estimatedCalls: number;
    /** 그 호출을 받은 모델 — 어느 역할의 모델을 봐야 하는지 알 수 있게 */
    unreportedModels: string[];
    /** 토큰을 가장 많이 쓴 모델 — 호출이 없었으면 null */
    model: string | null;
    budgetExceeded: boolean;
    /** 후보를 싣는 팔인데 상한에 걸려 실리지 않은 적이 있다 — 후보를 잰 것이 아니다 */
    candidateLeftOut: boolean;
}

export interface ArmProbe {
    /** 조건을 걸고 돌린다. 실패해도 그때까지 쓴 양을 함께 돌려준다 */
    run<T>(conditions: ArmConditions, fn: () => Promise<T>): Promise<{ usage: ArmUsage } & ({ ok: true; value: T } | { ok: false; error: unknown })>;
    /**
     * 이 팔에서 코드 에이전트가 싣는 지침 — 서버가 내려 주는 코드(resolveGuidance)와 클라이언트가 고르는 규칙을 차례로 거친다.
     * agentId(build·plan)를 주지 않으면 범위를 거르지 않는다.
     */
    clientNotes(audience: { agentId?: string; modelId: string }): Promise<string[]>;
    uninstall(): void;
}

interface ActiveArm extends ArmConditions { byModel: Map<string, number>; tokens: number; unreportedCalls: number; estimatedCalls: number; unreportedModels: Set<string>; budgetExceeded: boolean; candidateLeftOut: boolean }

const CANDIDATE_ID = 'eval-candidate';
/** 재는 동안 만료되어 케이스마다 다른 지침이 실리지 않게 한다 */
const NEVER = '9999-12-31T00:00:00.000Z';

/** 후보를 승격된 지침처럼 보이게 한다. 범위는 묻는 쪽에 맞춘다 — 범위 안의 케이스만 골라 재므로 여기서 다시 거르지 않는다 */
const asGuidance = (text: string, audience: GuidanceAudience): GuidanceItem => ({
    id: CANDIDATE_ID, kind: 'prompt', text, expires_at: NEVER, stage: 'active',
    scope: audience.taskType === null ? { type: 'model', id: audience.modelId ?? 'eval' } : { type: 'task_type', id: audience.taskType ?? 'eval' },
});

/** 이 표면에 실을 후보의 글 — 기준 팔이거나 다른 표면이면 null */
const candidateText = (arm: ActiveArm, surface: GuidanceAudience['surface']): string | null => (surface === arm.surface ? arm.instruction : null);

/** 이 팔에서 승격 표에 있는 것으로 칠 지침 — 상한은 여기서 보지 않고 운영의 고르는 코드가 본다 */
const guidanceOf = (arm: ActiveArm) => async (audience: GuidanceAudience): Promise<GuidanceItem[]> => {
    const companions = arm.companions?.[audience.surface] ?? [];
    const text = candidateText(arm, audience.surface);
    return [...(text === null ? companions : besideCandidate(companions)).map((item) => ({ ...item, expires_at: NEVER })), ...(text === null ? [] : [asGuidance(text, audience)])];
};

type Reply = ChatMessage & { metrics?: UsageMetrics; aborted?: true };

/** 입력과 출력이 다 왔나 — 한쪽만 오면 나머지가 비용에서 빠진다. 출력 0 은 답이 정말 비었을 때만 맞다 */
function isFullyReported({ metrics, content, thinking, tool_calls }: Reply): boolean {
    const said = Boolean(content || thinking || tool_calls?.length);
    return (metrics?.prompt_tokens ?? 0) > 0 && ((metrics?.completion_tokens ?? 0) > 0 || (metrics?.completion_tokens === 0 && !said));
}

/** 끝까지 받지 못한 호출이 쓴 양의 어림 — 보낸 글과 도구, 받은 데까지의 글. 받다 만 도구 호출은 보이지 않아 빠진다 */
function estimateCall(messages: readonly ChatMessage[], tools: unknown, received: string): number {
    const structured = [
        ...messages.flatMap((m) => [...(m.role === 'tool' ? [m.content ?? ''] : []), ...(m.tool_calls?.length ? [JSON.stringify(m.tool_calls)] : [])]),
        ...(tools ? [JSON.stringify(tools)] : []),
    ];
    return estimateMessageTokens(messages.map((m) => (m.role === 'tool' ? { ...m, content: '' } : m)))
        + Math.ceil(structured.reduce((n, text) => n + estimateTokens(text), 0) * STRUCTURED_FACTOR) + estimateTokens(received);
}

export function installArmProbe(): ArmProbe {
    // import 로 받은 이름은 바꿔 끼울 수 없어 모듈 객체를 직접 받는다
    const guidanceModule = require('../../rsi/guidance') as {
        resolveGuidance: typeof resolveGuidance; selectGuidance: typeof selectGuidance; setGuidanceSource: typeof setGuidanceSource;
    };
    const switchModule = require('../../rsi/kill-switch') as { isRsiInjectionAllowed: typeof isRsiInjectionAllowed; readKillSwitch: typeof readKillSwitch };
    const roleModule = require('../../providers/chatgpt-oauth/role-client') as { createProviderRoleClient: typeof createProviderRoleClient };
    const original = { select: guidanceModule.selectGuidance, allowed: switchModule.isRsiInjectionAllowed, killSwitch: switchModule.readKillSwitch, chat: LLMClient.prototype.chat, roleClient: roleModule.createProviderRoleClient };
    let active: ActiveArm | null = null;

    // 팔이 도는 동안에는 이 팔의 지침만 있다 — 승격 표도, 주입 스위치도 보지 않는다(운영에서 끈 것과 상관없이 재야 하고, 이 프로세스 밖에는 영향이 없다)
    switchModule.isRsiInjectionAllowed = async (surface) => (active ? true : original.allowed(surface));
    // 클라이언트에 내려 주는 코드는 스위치를 따로 한 번 더 읽는다
    switchModule.readKillSwitch = async () => (active ? { engaged: false, source: 'default', updatedAt: null } : original.killSwitch());
    guidanceModule.selectGuidance = async (audience) => {
        const arm = active;
        const picked = await original.select(audience);
        if (arm && candidateText(arm, audience.surface) !== null && !picked.some((item) => item.id === CANDIDATE_ID)) arm.candidateLeftOut = true;
        return picked;
    };

    /** wasCut: 답이 도중에 끊긴 것인가 */
    const metered = (chat: LLMClient['chat'], external: (client: LLMClient) => boolean, wasCut: (reply: Reply, signal?: AbortSignal) => boolean): LLMClient['chat'] => async function (this: LLMClient, messages, options, onToken, advanced) {
        // 끊긴 뒤에도 남아 도는 호출이 다음 팔에 섞이지 않게, 시작할 때의 팔에 센다
        const arm = active;
        if (!arm) return chat.call(this, messages, options, onToken, advanced);
        if (arm.tokens >= arm.remainingTokens) {
            arm.budgetExceeded = true;
            throw new BudgetExceededError(`남은 예산 ${arm.remainingTokens} 토큰을 다 썼다`);
        }
        const add = (tokens: number): void => {
            arm.tokens += tokens;
            arm.byModel.set(this.model, (arm.byModel.get(this.model) ?? 0) + tokens);
        };
        let received = '';
        const counted: typeof onToken = onToken && ((token, thinking) => {
            received += token + (thinking ?? '');
            onToken(token, thinking);
        });
        const addEstimate = (reported = 0, answer = ''): void => {
            arm.estimatedCalls++;
            add(Math.max(reported, estimateCall(messages, advanced?.tools, received || answer)));
        };
        try {
            const reply: Reply = await chat.call(this, messages, external(this) ? options : { ...options, seed: options?.seed ?? arm.seed }, counted, advanced);
            const used = (reply.metrics?.prompt_tokens ?? 0) + (reply.metrics?.completion_tokens ?? 0);
            if (isFullyReported(reply)) add(used);
            // 시간이 다 되어 끊은 스트림은 던지지 않고 받은 데까지 돌아온다 — 던진 것과 같이 센다. 사용량이 없다고 세면 시간 초과가 실패가 아니라 재지 못한 것이 된다
            else if (wasCut(reply, advanced?.signal)) addEstimate(used, `${reply.thinking ?? ''}${reply.content ?? ''}`);
            else {
                if (used > 0) add(used);
                arm.unreportedCalls++;
                arm.unreportedModels.add(this.model);
            }
            return reply;
        } catch (e) {
            addEstimate();
            throw e;
        }
    };
    LLMClient.prototype.chat = metered(original.chat, (client) => (client as unknown as { config: { quotaExempt?: boolean } }).config.quotaExempt === true, (reply) => reply.aborted === true);
    roleModule.createProviderRoleClient = (opts) => {
        const client = original.roleClient(opts);
        // 이 클라이언트는 provider 의 끊김 표시를 옮기지 않는다 — provider 도 신호로 끊김을 정하므로 신호를 본다
        client.chat = metered(client.chat, () => true, (_reply, signal) => signal?.aborted === true);
        return client;
    };

    return {
        async run(conditions, fn) {
            if (active) throw new Error('다른 팔이 아직 돌고 있다');
            const arm: ActiveArm = { ...conditions, byModel: new Map(), tokens: 0, unreportedCalls: 0, estimatedCalls: 0, unreportedModels: new Set(), budgetExceeded: false, candidateLeftOut: false };
            active = arm;
            guidanceModule.setGuidanceSource(guidanceOf(arm));
            const usage = (): ArmUsage => ({
                tokens: arm.tokens, unreportedCalls: arm.unreportedCalls, estimatedCalls: arm.estimatedCalls, unreportedModels: [...arm.unreportedModels].sort(), budgetExceeded: arm.budgetExceeded, candidateLeftOut: arm.candidateLeftOut,
                model: [...arm.byModel].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? null,
            });
            try {
                const value = await fn();
                return { ok: true, value, usage: usage() };
            } catch (error) {
                return { ok: false, error, usage: usage() };
            } finally {
                active = null;
                guidanceModule.setGuidanceSource();
            }
        },
        async clientNotes(audience) {
            const arm = active;
            if (!arm) throw new Error('도는 팔이 없다');
            const { items } = await guidanceModule.resolveGuidance({ userId: '', client: 'eval', surface: 'code_agent', ...audience });
            const { notes } = clientNotes(items);
            if (candidateText(arm, 'code_agent') !== null && !notes.some((n) => n.id === CANDIDATE_ID)) arm.candidateLeftOut = true;
            return notes.map((n) => n.text);
        },
        uninstall() {
            guidanceModule.selectGuidance = original.select;
            switchModule.isRsiInjectionAllowed = original.allowed;
            switchModule.readKillSwitch = original.killSwitch;
            LLMClient.prototype.chat = original.chat;
            roleModule.createProviderRoleClient = original.roleClient;
        },
    };
}
