/**
 * 실제 모델로 돌릴 때 한 팔의 조건을 이 프로세스 안에서만 바꾸고(운영 코드는 그대로다), 그 팔이 부른 모델과 쓴 토큰을 센다.
 *
 *  · 지침: 승격된 지침을 고르는 함수(rsi/guidance)가 후보 하나를 돌려주게 한다. 구획을 만들고 싣는 것은 채팅과 에이전트 작업의 운영 코드가 그대로
 *    하므로, 재는 글과 승격한 뒤에 싣는 글이 글자도 자리도 같다. 승격할 표면에만 싣는다 — 채팅 후보는 채팅이 띄운 작업에 실리지 않는다.
 *  · 토큰·모델: LLMClient.chat 을 지나는 모든 호출을 센다 — 한 케이스가 모델을 여러 번 부르므로 마지막 응답의 사용량만으로는 모자란다.
 *  · 예산: 이 팔이 쓸 수 있는 토큰을 다 쓰면 다음 호출을 막는다.
 *  · 시드: 로컬 모델 호출에 표본 시드를 싣는다. 외부 provider 는 받지 않는 곳이 있어 싣지 않는다.
 *
 * 한 번에 한 팔만 돌린다.
 *
 * @module evaluation/rsi/arm-probe
 */
import { LLMClient } from '../../llm';
import type { GuidanceItem, selectGuidance } from '../../rsi/guidance';
import { BudgetExceededError } from './paired-runner';
import type { RsiSurface } from './split-types';

/** 사용량을 받지 못한 호출의 어림 — 글자 ÷ 3 은 실제보다 크게 나오는 쪽이다(real-response-generator 와 같은 값) */
const CHARS_PER_TOKEN = 3;

export interface ArmConditions {
    instruction: string | null;
    /** 돌리는 케이스의 표면 — 지침은 이 표면에만 싣는다 */
    surface: RsiSurface;
    seed: number;
    remainingTokens: number;
}

export interface ArmUsage {
    tokens: number;
    /** 사용량 없이 끝난 호출 수 — 0 이 아니면 비용 비교에 쓸 수 없다. 도중에 끊긴 호출은 어림해 tokens 에만 더한다 */
    unreportedCalls: number;
    /** 토큰을 가장 많이 쓴 모델 — 호출이 없었으면 null */
    model: string | null;
    budgetExceeded: boolean;
}

export interface ArmProbe {
    /** 조건을 걸고 돌린다. 실패해도 그때까지 쓴 양을 함께 돌려준다 */
    run<T>(conditions: ArmConditions, fn: () => Promise<T>): Promise<{ usage: ArmUsage } & ({ ok: true; value: T } | { ok: false; error: unknown })>;
    uninstall(): void;
}

interface ActiveArm extends ArmConditions { byModel: Map<string, number>; tokens: number; unreportedCalls: number; budgetExceeded: boolean }

/** 후보를 승격된 지침처럼 보이게 한다 — 운영 코드는 글과 id 만 쓴다 */
const asGuidance = (text: string): GuidanceItem => ({
    id: 'eval-candidate', kind: 'prompt', scope: { type: 'task_type', id: 'eval' }, text, expires_at: '9999-12-31T00:00:00.000Z', stage: 'active',
});

export function installArmProbe(): ArmProbe {
    // import 로 받은 이름은 바꿔 끼울 수 없어 모듈 객체를 직접 받는다
    const guidanceModule = require('../../rsi/guidance') as { selectGuidance: typeof selectGuidance };
    const original = { select: guidanceModule.selectGuidance, chat: LLMClient.prototype.chat };
    let active: ActiveArm | null = null;

    // 팔이 도는 동안에는 이미 승격된 지침도 싣지 않는다 — 기준은 지침 없음이다
    guidanceModule.selectGuidance = async (audience) => {
        if (!active) return original.select(audience);
        return active.instruction && audience.surface === active.surface ? [asGuidance(active.instruction)] : [];
    };

    LLMClient.prototype.chat = async function (this: LLMClient, messages, options, onToken, advanced) {
        // 끊긴 뒤에도 남아 도는 호출이 다음 팔에 섞이지 않게, 시작할 때의 팔에 센다
        const arm = active;
        if (!arm) return original.chat.call(this, messages, options, onToken, advanced);
        if (arm.tokens >= arm.remainingTokens) {
            arm.budgetExceeded = true;
            throw new BudgetExceededError(`남은 예산 ${arm.remainingTokens} 토큰을 다 썼다`);
        }
        const add = (tokens: number): void => {
            arm.tokens += tokens;
            arm.byModel.set(this.model, (arm.byModel.get(this.model) ?? 0) + tokens);
        };
        let streamedChars = 0;
        const counted: typeof onToken = onToken && ((token, thinking) => {
            streamedChars += token.length + (thinking?.length ?? 0);
            onToken(token, thinking);
        });
        const isExternal = (this as unknown as { config: { quotaExempt?: boolean } }).config.quotaExempt === true;
        try {
            const reply = await original.chat.call(this, messages, isExternal ? options : { ...options, seed: options?.seed ?? arm.seed }, counted, advanced);
            const used = (reply.metrics?.prompt_tokens ?? 0) + (reply.metrics?.completion_tokens ?? 0);
            if (used > 0) add(used); else arm.unreportedCalls++;
            return reply;
        } catch (e) {
            add(Math.ceil((messages.reduce((n, m) => n + String(m.content ?? '').length, 0) + streamedChars) / CHARS_PER_TOKEN));
            throw e;
        }
    };

    return {
        async run(conditions, fn) {
            if (active) throw new Error('다른 팔이 아직 돌고 있다');
            const arm: ActiveArm = { ...conditions, byModel: new Map(), tokens: 0, unreportedCalls: 0, budgetExceeded: false };
            active = arm;
            const usage = (): ArmUsage => ({
                tokens: arm.tokens, unreportedCalls: arm.unreportedCalls, budgetExceeded: arm.budgetExceeded,
                model: [...arm.byModel].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? null,
            });
            try {
                const value = await fn();
                return { ok: true, value, usage: usage() };
            } catch (error) {
                return { ok: false, error, usage: usage() };
            } finally {
                active = null;
            }
        },
        uninstall() {
            guidanceModule.selectGuidance = original.select;
            LLMClient.prototype.chat = original.chat;
        },
    };
}
