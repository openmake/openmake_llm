/** 지침을 직접 쓸 때 보이는 모델 범위의 안내(apps/web/messages 의 adminRsi.write.scopeHint)가 서버의 실제 규칙(modelInScope)과 맞는지 — 안내에 적은 보기로 견준다. */
import { modelInScope } from '../../rsi/guidance';

const LOCALES = ['ko', 'en', 'ja', 'zh', 'de'] as const;
const FREE = 'openrouter:qwen/qwen3.6-35b:free';

it.each([
    // 안내에 적은 보기
    ['qwen3', 'qwen3.6-35b', true], ['qwen3.6-35b', FREE, true], ['qwen3.6-35b', 'qwen3.6-35b-fp8', true],
    ['openrouter', FREE, true], ['latest', 'gemma4:latest', true],
    // 서버(로컬) 모델의 id 에는 제공자가 없다 — 그래서 "외부 제공자의 이름"이라고 적는다
    ['local-llm', 'qwen3.6-35b', false], ['local-llm:qwen3.6-35b', 'qwen3.6-35b', false],
    // 이름이 거기서 끝나지 않으면 다른 모델이다
    ['qwen3.6-35b', 'qwen3.6-35bx', false],
])('범위 %s 는 모델 %s 에 %s', (scope, model, matches) => {
    expect(modelInScope(scope, model)).toBe(matches);
});

it.each(LOCALES)('%s 안내는 두 칸 모두 같은 보기를 적는다', (locale) => {
    const { model, codeAgentModel } = require(`../../../../web/messages/${locale}.json`).adminRsi.write.scopeHint as Record<string, string>;
    for (const hint of [model, codeAgentModel]) for (const part of ['qwen3', 'qwen3.6-35b', FREE, 'qwen3.6-35b-fp8', 'latest']) expect(hint).toContain(part);
});
