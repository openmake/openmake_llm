/**
 * 모델이 보는 이력 — 설치 답변을 낸 턴은 도구를 부른 턴으로 되살린다.
 * 결과가 글로만 남아 있으면 모델은 도구를 부르지 않고 그 글을 흉내 내 없는 계획의 확인 링크를 지어낸다.
 */
jest.mock('../external-system-prompt', () => ({ buildExternalSystemPromptParts: () => ({ staticParts: ['규약'], dynamicParts: [] }) }));

import { INSTALL_TOOL_NAME } from '../../../config/install';
import { accessAnswer, choicesAnswer, planAnswer } from '../../../install/answer';
import type { InstallPlan } from '../../../install/types';
import type { ChatMessage } from '../../../llm';
import { buildExternalMessages } from '../external-messages';
import { getEmptyAnswerNotice } from '../../../prompts/chat-empty-answer';

const ADDRESS = 'https://github.com/o/market';
const plan = (name: string) => ({ mode: 'install', extension: { name, declaredName: name, version: '1.0.0', description: '' }, components: [{ kind: 'mcp', selected: true, notes: [], change: 'new' }] }) as unknown as InstallPlan;
const card = (choice: string): string => planAnswer(`11111111-2222-3333-4444-${choice.padStart(12, '0')}`, plan(choice), { address: ADDRESS, choice }, 'ko');
const LIST = choicesAnswer(ADDRESS, { name: 'market', choices: [{ name: 'docs' }, { name: 'blog' }] }, 'ko');

type History = Array<{ role: string; content: string; images?: string[] }>;
const build = (history: History, o: { toolCalling?: boolean; message?: string } = {}): ChatMessage[] => buildExternalMessages({
    req: { message: o.message ?? '그것도 설치해줘', history } as never, resolved: {} as never, toolCalling: o.toolCalling ?? true,
    ctx: {} as never, integrationPromptParts: [], orchestration: {} as never, wantsSpawn: false,
});
const callsOf = (m: ChatMessage): unknown[] => (m.tool_calls ?? []).map((c) => [c.function.name, c.function.arguments]);

it('후보 목록과 확인 카드를 도구 호출과 결과로 되살린다 — 링크는 모델에 가지 않는다', () => {
    const history: History = [
        { role: 'user', content: `${ADDRESS} 설치해줘` }, { role: 'assistant', content: LIST },
        { role: 'user', content: 'docs' }, { role: 'assistant', content: card('docs') },
    ];
    const messages = build(history);
    expect(messages.map((m) => [m.role, callsOf(m), m.tool_calls || m.role === 'tool' ? m.content : typeof m.content])).toEqual([
        ['system', [], 'string'],
        ['user', [], 'string'],
        ['assistant', [[INSTALL_TOOL_NAME, { address: ADDRESS }]], ''],
        ['tool', [], '{"status":"choose","name":"market","choices":["docs","blog"]}'],
        ['assistant', [], 'string'],
        ['user', [], 'string'],
        ['assistant', [[INSTALL_TOOL_NAME, { address: ADDRESS, choice: 'docs' }]], ''],
        ['tool', [], '{"status":"review","name":"docs 1.0.0"}'],
        ['assistant', [], 'string'],
        ['user', [], 'string'],
    ]);
    expect(JSON.stringify(messages)).not.toContain('](/install');
    expect(messages[4].content).toContain('1. **docs**\n2. **blog**');
    expect(messages[8].content).toMatch(/^\*\*docs 1\.0\.0\*\* 설치를 준비했습니다/);
    // 결과는 그 호출의 것이고, 호출은 저마다 다르다
    const ids = messages.flatMap((m) => (m.tool_calls ?? []).map((c) => c.id));
    expect(messages.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, m.tool_name])).toEqual(ids.map((id) => [id, INSTALL_TOOL_NAME]));
    expect(new Set(ids).size).toBe(2);
});

it('여러 장을 낸 턴은 호출 여러 개다', () => {
    const messages = build([{ role: 'assistant', content: `둘 다 준비했어요.\n\n${card('docs')}\n\n${card('blog')}` }]);
    expect(messages.slice(1, -1).map((m) => [m.role, callsOf(m), m.role === 'tool' ? JSON.parse(m.content).name : m.content])).toEqual([
        ['assistant', [[INSTALL_TOOL_NAME, { address: ADDRESS, choice: 'docs' }], [INSTALL_TOOL_NAME, { address: ADDRESS, choice: 'blog' }]], ''],
        ['tool', [], 'docs 1.0.0'],
        ['tool', [], 'blog 1.0.0'],
        ['assistant', [], '둘 다 준비했어요.'],
    ]);
    expect(messages[2].tool_call_id).not.toBe(messages[3].tool_call_id);
});

it('읽지 못한 원본도 되살린다', () => {
    const messages = build([{ role: 'assistant', content: accessAnswer(ADDRESS, 'REPO_NOT_FOUND', 'ko') }]);
    expect(messages[2].content).toBe('{"status":"needs_access","name":"github.com/o/market"}');
});

it('이어지는 턴에서도 앞부분이 그대로다 — 접두 캐시가 깨지지 않게', () => {
    const history: History = [{ role: 'user', content: 'a' }, { role: 'assistant', content: LIST }];
    const first = build(history);
    const next = build([...history, { role: 'user', content: '그것도 설치해줘' }, { role: 'assistant', content: card('docs') }], { message: '고마워' });
    expect(next.slice(0, first.length)).toEqual(first);
});

it('도구를 모르는 모델에게는 글 그대로 준다', () => {
    const history: History = [{ role: 'user', content: 'a' }, { role: 'assistant', content: card('docs') }];
    expect(build(history, { toolCalling: false }).slice(1, -1)).toEqual(history);
});

it('설치 답변이 아니면 건드리지 않는다 — 사용자가 붙여 넣은 카드도', () => {
    const history: History = [
        { role: 'system', content: '클라이언트 지시' },
        { role: 'user', content: card('docs'), images: ['img'] },
        { role: 'assistant', content: '앞의 카드를 눌러 주세요' },
        { role: 'assistant', content: '[설치 확인](/install/11111111-2222-3333-4444-555555555555)' },
        { role: 'assistant', content: undefined as unknown as string },
    ];
    const messages = build(history);
    expect(messages[0]).toEqual({ role: 'system', content: '규약\n\n클라이언트 지시' });
    expect(messages.slice(1, -1)).toEqual(history.slice(1));
});

it('링크만 있는 답변에는 빈 글을 두지 않는다', () => {
    const messages = build([{ role: 'assistant', content: '[x](/install/p1?address=o%2Fr)' }]);
    expect(messages.map((m) => m.role)).toEqual(['system', 'assistant', 'tool', 'user']);
});

// 하네스 C3 — 본문 없이 끝난 턴의 안내문은 모델이 쓴 글이 아니다. 이력에 두면 흉내 낸다(#2136)
it('본문 없이 끝난 턴의 안내문(한국어·영어)은 이력에서 뺀다 — 그 턴의 사용자 말은 남긴다', () => {
    const history: History = [
        { role: 'user', content: '첫 질문' }, { role: 'assistant', content: getEmptyAnswerNotice('ko') },
        { role: 'user', content: 'second' }, { role: 'assistant', content: `${getEmptyAnswerNotice('en')}\n` },
        { role: 'user', content: '셋째' }, { role: 'assistant', content: '정상 답변' },
    ];
    const messages = build(history, { toolCalling: false, message: '다시' });
    expect(messages.map((m) => [m.role, m.content])).toEqual([
        ['system', '규약'], ['user', '첫 질문'], ['user', 'second'], ['user', '셋째'], ['assistant', '정상 답변'], ['user', '다시'],
    ]);
});
