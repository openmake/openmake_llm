/**
 * 문서 파일을 만들어 달라는 턴 — 모델의 선택에 맡기지 않고 에이전트 작업으로 보내고, 답변은 서버가 정한 글로 끝낸다.
 * 모델이 생각만 하다 본문 0자·도구 0회로 끝난 운영 사례와, 맡긴 뒤 하지 않은 일을 했다고 적고 무관한 출처를 붙인 사례의 회귀.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';

const mockRunOrchestrationTool = jest.fn();
jest.mock('../orchestration-dispatch', () => ({
    ...jest.requireActual('../orchestration-dispatch'),
    runOrchestrationTool: (p: unknown) => mockRunOrchestrationTool(p),
}));

import type { ResolvedProvider } from '../../../providers/provider-router';
import type { ChatMessage } from '../../../llm';
import type { ChatMessageRequest } from '../../chat-service-types';
import type { StreamFromExternalContext } from '../external-provider-types';
import { getDelegatedAnswer } from '../../../prompts/chat-delegated-answer';
import { DELEGATE_AGENT_TASK_TOOL_NAME } from '../orchestration-dispatch';
import { confirmedDelegationOf, DelegationNotMadeError } from '../confirmed-delegation';
import { splitDelegatedAnswer } from '../../../prompts/chat-delegated-answer';
import { streamFromExternalProvider } from '../external-fallback';

const MAKE_PPTX = '첨부한 악보 이미지로 16:9 파워포인트(.pptx) 파일을 만들어줘. 현재 조성은 유지해줘.';
const IMAGE = 'data:image/png;base64,aGVsbG8=';
const made = (over: Record<string, unknown> = {}) => JSON.stringify({ task_id: 'task-1', status: 'started', needs_approval: true, attachments: { files: ['image_1.png'] }, ...over });

/** 웹 작업 카드가 승인 대기 때 보이는 배지 문구 — 답변이 같은 말로 가리켜야 찾을 수 있다 */
const cardLabel = (lang: string): string =>
    JSON.parse(readFileSync(resolve(__dirname, `../../../../../web/messages/${lang}.json`), 'utf8')).chat.status.paused;

interface Call { messages: ChatMessage[]; tools?: Array<{ function: { name: string } }>; tool_choice?: unknown }
/** 모델이 하는 답 — 글이거나 위임 호출의 목표 */
type Reply = string | { goal: string; says?: string };

async function chat(req: Partial<ChatMessageRequest> & { message: string }, o: { toolCalling?: boolean; replies?: Reply[]; sources?: boolean; webSearchOn?: boolean } = {}) {
    const calls: Call[] = [];
    const tokens: string[] = [];
    const events: Array<{ type: string; metadata?: Record<string, unknown> }> = [];
    const replies = [...(o.replies ?? ['모델 답변'])];
    const resolved = {
        providerId: 'local-llm', modelId: 'm', fullId: 'local-llm:m',
        provider: {
            id: 'local-llm', sdkType: 'local-llm', displayName: 'local-llm',
            getCapabilities: () => ({ streaming: true, toolCalling: o.toolCalling ?? true, vision: true, thinking: false }),
            listModels: async () => [], validateCredentials: async () => ({ ok: true }),
            streamChat: async (opts: Call, cb: { onToken?: (t: string) => void }) => {
                calls.push({ ...opts, messages: [...opts.messages] });
                const reply = replies.shift() ?? '';
                const text = typeof reply === 'string' ? reply : reply.says ?? '';
                if (text) cb.onToken?.(text);
                if (typeof reply === 'string') return { content: text, usage: {}, finishReason: 'stop' };
                return { content: text, toolCalls: [{ id: `m${calls.length}`, name: DELEGATE_AGENT_TASK_TOOL_NAME, args: { goal: reply.goal } }], usage: {}, finishReason: 'tool_calls' };
            },
        },
    } as unknown as ResolvedProvider;
    const userContext = { userId: 'u1', role: 'user', language: 'ko' };
    const deps = {
        currentUserContext: userContext, allowedTools: [],
        providerRouter: { resolve: jest.fn(), getExternalKeysRepo: () => undefined },
        onSystemEvent: (e: { type: string; metadata?: Record<string, unknown> }) => { events.push(e); },
    } as never;
    const recordFailure = jest.fn();
    const ctx: StreamFromExternalContext = { recordFailure, ...(o.sources ? { sourceContextText: '\n[출처 1] 무관한 기사\n   URL: https://news.example/1\n   내용: 기사' } : {}) };
    const full = { taskCards: true, userId: 'u1', userRole: 'user', userLanguagePreference: 'ko', ...req } as ChatMessageRequest;
    // 웹소켓 처리부가 한 번 판정해 싣는 값 — 되돌아가는 길(prepare)은 message-pipeline 이 부른다
    const confirmed = confirmedDelegationOf(full);
    const delegation = confirmed ? { ...confirmed, webSearchOn: o.webSearchOn === true, prepare: jest.fn() } : undefined;
    const outcome = await streamFromExternalProvider(deps, resolved, { ...full, ...(delegation ? { delegation } : {}) }, (t) => { tokens.push(t); }, ctx)
        .then((content) => ({ content, error: undefined }), (error: unknown) => ({ content: '', error }));
    if (outcome.error && !(outcome.error instanceof DelegationNotMadeError)) throw outcome.error;
    return { ...outcome, calls, streamed: tokens.join(''), events, delegatedTasks: ctx.delegatedTasks, recordFailure };
}

const sandbox = process.env.TASK_SANDBOX_ENABLED;
beforeEach(() => {
    process.env.TASK_SANDBOX_ENABLED = 'true';
    mockRunOrchestrationTool.mockReset();
    mockRunOrchestrationTool.mockResolvedValue(made());
});
afterAll(() => {
    if (sandbox === undefined) delete process.env.TASK_SANDBOX_ENABLED;
    else process.env.TASK_SANDBOX_ENABLED = sandbox;
});

it('이미지만 첨부한 파일 제작 요청은 모델을 부르지 않고 메시지 그대로 맡긴다', async () => {
    const r = await chat({ message: MAKE_PPTX, attachments: { images: [IMAGE] } });
    expect(r.calls).toHaveLength(0);
    expect(mockRunOrchestrationTool).toHaveBeenCalledTimes(1);
    expect(mockRunOrchestrationTool.mock.calls[0][0]).toMatchObject({ name: DELEGATE_AGENT_TASK_TOOL_NAME, args: { goal: MAKE_PPTX }, attachments: { images: [IMAGE] } });
    expect(r.content).toBe(getDelegatedAnswer({ taskId: 'task-1', goal: MAKE_PPTX, status: 'started', attachments: ['image_1.png'], needsApproval: true }, 'ko'));
    expect(r.streamed).toBe(r.content);
});

describe('이미지와 긴 지시문', () => {
    const LONG = ['이번 주일 예배에서 쓸 자료입니다.', '첨부한 악보로 16:9 PowerPoint(.pptx)를 만들어 줘.', '', '[구성]', ...Array.from({ length: 30 }, (_, i) => `- ${i + 1}번째 단의 음표와 가사를 그대로 옮긴다.`), '', '사용자가 바로 편집할 수 있어야 한다.', '읽지 못한 마디가 있으면 알려 줘.'].join('\n');

    it('평범한 줄이 섞여 있어도 모델을 부르지 않고 글 그대로 맡긴다', async () => {
        const r = await chat({ message: LONG, attachments: { images: [IMAGE] } });
        expect(r.calls).toHaveLength(0);
        expect(mockRunOrchestrationTool.mock.calls[0][0]).toMatchObject({ args: { goal: LONG }, attachments: { images: [IMAGE] } });
        expect(r.content).toContain('/agent-tasks?task=task-1');
    });

    it('승인 방식은 사용자가 고른 그대로 넘긴다 — 고르지 않았으면 서버 기본값에 맡기고 자동 승인을 지어내지 않는다', async () => {
        await chat({ message: LONG, attachments: { images: [IMAGE] }, taskApprovalPolicy: 'manual' as never });
        expect(mockRunOrchestrationTool.mock.calls[0][0].approval).toEqual({ chosen: 'manual', typedGoal: true });
        mockRunOrchestrationTool.mockClear();
        await chat({ message: LONG, attachments: { images: [IMAGE] } });
        expect(mockRunOrchestrationTool.mock.calls[0][0]).not.toHaveProperty('approval');
    });

    it.each(['이 악보 무슨 조야?', '첨부한 pptx 파일을 설명해 줘', '첨부한 악보로 pptx 파일을 만들어 줘. 아니다, 그냥 조표만 알려 줘.'])('질문·설명·거둔 부탁은 채팅이 답한다 — %s', async (message) => {
        const r = await chat({ message, attachments: { images: [IMAGE] } }, { replies: ['채팅 답변'] });
        expect(r.content).toBe('채팅 답변');
        expect(mockRunOrchestrationTool).not.toHaveBeenCalled();
    });
});

it.each(['ko', 'en'])('답변의 승인 대기 문구는 작업 카드 배지와 같다(%s)', (lang) => {
    const answer = getDelegatedAnswer({ taskId: 'task-1', goal: MAKE_PPTX, status: 'started', attachments: [], needsApproval: true }, lang);
    expect(answer).toContain(`"${cardLabel(lang)}"`);
});

it('답변은 맡긴 일·상태·할 일만 적는다 — 승인이 필요하면 승인 대기와 승인함 주소를 적는다', async () => {
    const { content } = await chat({ message: MAKE_PPTX, attachments: { images: [IMAGE] } });
    expect(content).toContain(`"${cardLabel('ko')}"`);
    expect(content).toContain('/approvals');
    expect(content).toContain('/agent-tasks?task=task-1');
    mockRunOrchestrationTool.mockResolvedValue(made({ needs_approval: false }));
    const free = await chat({ message: MAKE_PPTX, attachments: { images: [IMAGE] } });
    expect(free.content).not.toContain('승인');
});

it('채팅 화면에 작업이 시작됐음을 알리고, REST 응답에 실을 작업도 남긴다', async () => {
    const r = await chat({ message: MAKE_PPTX, attachments: { images: [IMAGE] } });
    expect(r.events).toContainEqual({ type: 'agent_task_started', message: '', metadata: { taskId: 'task-1', goal: MAKE_PPTX, status: 'started', autoDelegated: 'file' } });
    expect(r.delegatedTasks).toHaveLength(1);
});

it('앞 대화를 가리킬 수 있으면 모델이 목표를 쓰되 위임 도구를 강제한다 — 맡긴 뒤에는 모델이 이어 쓰지 않는다', async () => {
    const r = await chat(
        { message: '위 내용을 엑셀 파일로 만들어줘', history: [{ role: 'user', content: '매출은 1월 10, 2월 20' }, { role: 'assistant', content: '알겠습니다' }] },
        { replies: [{ goal: '1월 10, 2월 20 매출을 xlsx 로' }, '총 13장을 만들었습니다'] },
    );
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0].tool_choice).toEqual({ type: 'function', function: { name: DELEGATE_AGENT_TASK_TOOL_NAME } });
    expect(mockRunOrchestrationTool.mock.calls[0][0]).toMatchObject({ args: { goal: '1월 10, 2월 20 매출을 xlsx 로' } });
    expect(r.content).not.toContain('13장');
    expect(r.content).toContain('/agent-tasks?task=task-1');
});

it('모델이 스스로 맡긴 턴도 같은 답변으로 끝나고 출처 목록을 붙이지 않는다', async () => {
    // 대조 — 맡기지 않은 턴에는 같은 출처가 붙는다
    expect((await chat({ message: '무슨 기사야?' }, { sources: true, replies: ['기사예요 [출처 1]'] })).content).toContain('news.example');
    const r = await chat({ message: '파일 분석해서 정리한 다음 파일로 저장해둬' }, { sources: true, replies: [{ goal: '분석', says: '맡길게요.' }, '분석을 끝냈습니다'] });
    expect(r.calls).toHaveLength(1);
    expect(r.content.startsWith('맡길게요.\n\n')).toBe(true);
    expect(r.content).not.toContain('끝냈습니다');
    expect(r.content).not.toContain('news.example');
    expect(r.streamed).toBe(r.content);
});

const HISTORY = [{ role: 'user' as const, content: '매출은 1월 10, 2월 20' }, { role: 'assistant' as const, content: '알겠습니다' }];

describe('확정한 위임을 하지 못한 턴 — 일반 경로로 돌아가게 알린다(실패로 기록하지 않고, 내보낸 글도 없다)', () => {
    const expectMissed = (r: Awaited<ReturnType<typeof chat>>) => {
        expect(r.error).toBeInstanceOf(DelegationNotMadeError);
        expect(r.streamed).toBe('');
        expect(r.recordFailure).not.toHaveBeenCalled();
        expect(r.events.filter((e) => e.type === 'agent_task_started')).toHaveLength(0);
    };

    it('작업을 만들지 못했다', async () => {
        mockRunOrchestrationTool.mockResolvedValue('Error: 작업 위임 실패 — 저장하지 못했습니다');
        const r = await chat({ message: MAKE_PPTX, attachments: { images: [IMAGE] } });
        expectMissed(r);
        expect(r.calls).toHaveLength(0);
    });

    it('모델이 쓴 목표로도 작업을 만들지 못했다', async () => {
        mockRunOrchestrationTool.mockResolvedValue('Error: 작업 위임 실패 — 저장하지 못했습니다');
        expectMissed(await chat({ message: '위 내용을 엑셀 파일로 만들어줘', history: HISTORY }, { replies: [{ goal: '매출을 xlsx 로' }] }));
    });

    it('모델이 목표를 쓰지 못하고 빈 답으로 끝났다', async () => {
        const r = await chat({ message: '위 내용을 엑셀 파일로 만들어줘', history: HISTORY }, { replies: ['', '두 번째 답'] });
        expectMissed(r);
        expect(r.calls).toHaveLength(1);
    });

    it('도구를 부르지 못하는 모델이다', async () => {
        const r = await chat({ message: MAKE_PPTX, attachments: { images: [IMAGE] } }, { toolCalling: false });
        expectMissed(r);
        expect(r.calls).toHaveLength(0);
        expect(mockRunOrchestrationTool).not.toHaveBeenCalled();
    });
});

it('모델이 글을 내보낸 뒤 위임이 실패했으면 되돌아가지 않고 모델이 이어서 설명한다 — 같은 답을 두 번 쓰지 않는다', async () => {
    mockRunOrchestrationTool.mockResolvedValue('Error: 작업 위임 실패 — 저장하지 못했습니다');
    const r = await chat({ message: '위 내용을 엑셀 파일로 만들어줘', history: HISTORY }, { replies: [{ goal: '매출을 xlsx 로', says: '맡길게요.' }, '지금은 맡기지 못했어요'] });
    expect(r.error).toBeUndefined();
    expect(r.content).toContain('지금은 맡기지 못했어요');
});

it('서버가 사용자의 글을 그대로 맡긴 작업에만 autoDelegated 를 싣는다 — 모델이 목표를 쓴 작업에는 "채팅으로 다시 보내기" 를 보이지 않는다', async () => {
    const markOf = async (...args: Parameters<typeof chat>): Promise<unknown> =>
        (await chat(...args)).events.filter((e) => e.type === 'agent_task_started').map((e) => e.metadata?.autoDelegated);
    expect(await markOf({ message: MAKE_PPTX, attachments: { images: [IMAGE] } })).toEqual(['file']);
    // 첨부가 없어도 같은 값이다 — 웹은 이 값일 때만 단추를 그린다
    expect(await markOf({ message: '행성 여덟 개의 이름을 엑셀 파일로 만들어줘' })).toEqual(['file']);
    expect(await markOf({ message: '파일 분석해서 정리한 다음 파일로 저장해둬' }, { replies: [{ goal: '분석' }] })).toEqual([undefined]);
    // 앞 대화를 가리키면 확정한 위임이어도 목표는 모델이 쓴다
    expect(await markOf({ message: '위 내용을 엑셀 파일로 만들어줘', history: HISTORY }, { replies: [{ goal: '매출을 xlsx 로' }] })).toEqual([undefined]);
});

describe('작업 카드를 그리지 않는 클라이언트(iOS·REST·디스코드)', () => {
    it('파일 제작 요청이어도 서버가 바로 맡기지 않는다 — 도구만 보이고 모델이 고른다', async () => {
        const r = await chat({ taskCards: undefined, message: MAKE_PPTX, attachments: { images: [IMAGE] } });
        expect(mockRunOrchestrationTool).not.toHaveBeenCalled();
        expect(r.calls[0].tool_choice).toBeUndefined();
        expect(r.calls[0].tools?.map((t) => t.function.name)).toContain(DELEGATE_AGENT_TASK_TOOL_NAME);
        expect(r.content).toContain('모델 답변');
    });

    it('모델이 스스로 맡기면 모델이 결과를 받아 답하고, 응답에 실을 작업은 남긴다', async () => {
        const r = await chat({ taskCards: undefined, message: MAKE_PPTX, attachments: { images: [IMAGE] } }, { replies: [{ goal: '악보' }, '작업으로 맡겼어요'] });
        expect(r.calls).toHaveLength(2);
        expect(r.content).toContain('작업으로 맡겼어요');
        expect(r.content).not.toContain('/agent-tasks?task=');
        expect(r.events.filter((e) => e.type === 'agent_task_started')).toHaveLength(0);
        expect(r.delegatedTasks).toHaveLength(1);
    });
});

it('작성창에서 고른 승인 모드를 위임에 넘긴다 — 목표가 사용자가 친 글 그대로인지 함께 알리고, 고르지 않았으면 넘기지 않는다', async () => {
    const approvalOf = async (req: Parameters<typeof chat>[0], o?: Parameters<typeof chat>[1]) => {
        mockRunOrchestrationTool.mockClear();
        await chat(req, o);
        return (mockRunOrchestrationTool.mock.calls[0][0] as { approval?: unknown }).approval;
    };
    const attached = { message: MAKE_PPTX, attachments: { images: [IMAGE] } };
    expect(await approvalOf({ ...attached, taskApprovalPolicy: 'none' })).toEqual({ chosen: 'none', typedGoal: true });
    expect(await approvalOf(attached)).toBeUndefined();
    const own = { message: '파일 분석해서 정리한 다음 파일로 저장해둬', taskApprovalPolicy: 'none' as const };
    expect(await approvalOf(own, { replies: [{ goal: '분석' }] })).toEqual({ chosen: 'none', typedGoal: false });
    // 확정한 위임이어도 앞 대화를 가리키면 모델이 목표를 쓴다 — 모델이 메시지를 그대로 옮겨 적어도 같다
    const above = { message: '위 내용을 엑셀 파일로 만들어줘', history: HISTORY, taskApprovalPolicy: 'none' as const };
    for (const goal of ['매출을 xlsx 로', above.message]) {
        expect(await approvalOf(above, { replies: [{ goal }] })).toEqual({ chosen: 'none', typedGoal: false });
    }
});

describe('맡겨도 할 수 없는 턴에는 위임 도구를 보이지 않는다 — 위임 확정과 같은 조건', () => {
    const offers = async (req: Parameters<typeof chat>[0]) => {
        const { calls } = await chat({ taskCards: undefined, ...req });
        const guided = JSON.stringify(calls[0].messages).includes(DELEGATE_AGENT_TASK_TOOL_NAME);
        const shown = calls[0].tools?.some((t) => t.function.name === DELEGATE_AGENT_TASK_TOOL_NAME) ?? false;
        expect(guided).toBe(shown); // 안내문만 남아 없는 도구를 부르게 하지 않는다
        return shown;
    };

    it('샌드박스가 꺼진 서버 — 파일 제작은 보이지 않고, 도구만 쓰는 백그라운드 일은 보인다', async () => {
        expect(await offers({ message: '엑셀 파일을 만들어줘' })).toBe(true);
        process.env.TASK_SANDBOX_ENABLED = 'false';
        expect(await offers({ message: '엑셀 파일을 만들어줘' })).toBe(false);
        expect(await offers({ message: '스크립트를 실행해줘' })).toBe(false);
        expect(await offers({ message: '백그라운드로 경쟁사를 조사해줘' })).toBe(true);
        expect(await offers({ message: '백그라운드로 매출을 엑셀 파일로 만들어줘' })).toBe(false);
    });

    it('로그인하지 않았거나 위임 도구를 끈 턴', async () => {
        for (const userId of [undefined, 'guest']) expect(await offers({ message: '백그라운드로 경쟁사를 조사해줘', userId })).toBe(false);
        expect(await offers({ message: '엑셀 파일을 만들어줘', enabledTools: { delegate_agent_task: false } })).toBe(false);
    });
});

it('웹 검색을 켠 턴은 검색을 작업이 한다고 알린다', async () => {
    const line = '이 답변에서는 검색하지 않았어요';
    expect((await chat({ message: MAKE_PPTX, attachments: { images: [IMAGE] } }, { webSearchOn: true })).content).toContain(line);
    expect((await chat({ message: MAKE_PPTX, attachments: { images: [IMAGE] } })).content).not.toContain(line);
});

it('답변에 적는 목표와 파일 이름은 글자 그대로 보인다 — 링크·HTML 이 되거나 작업 링크를 흉내 내지 못한다', () => {
    const answer = getDelegatedAnswer({
        taskId: 'real', goal: '[열기](/agent-tasks?task=fake) <img src=x> **굵게** `코드` 표|칸 pptx 파일로 만들어줘', status: 'started',
        attachments: ['a](/agent-tasks?task=fake2).pdf', '줄\n바꿈_1_.png'], needsApproval: false,
    }, 'ko');
    expect(splitDelegatedAnswer(answer)?.taskId).toBe('real');
    expect(answer).toContain('\\[열기\\](/agent-tasks?task=fake) \\<img src=x\\> \\*\\*굵게\\*\\* \\`코드\\` 표\\|칸');
    expect(answer).toContain('a\\](/agent-tasks?task=fake2).pdf, 줄 바꿈\\_1\\_.png');
});

it('위임 도구를 끈 턴은 맡기지 않고 도구도 보이지 않는다 — 채팅으로 다시 보낸 말이 또 작업이 되지 않게', async () => {
    const r = await chat({ message: MAKE_PPTX, attachments: { images: [IMAGE] }, enabledTools: { [DELEGATE_AGENT_TASK_TOOL_NAME]: false } });
    expect(mockRunOrchestrationTool).not.toHaveBeenCalled();
    expect(r.calls[0].tools?.map((t) => t.function.name) ?? []).not.toContain(DELEGATE_AGENT_TASK_TOOL_NAME);
    expect(r.content).toContain('모델 답변');
});

it('다음 턴의 이력에서 맡긴 턴은 도구를 부른 턴이다', async () => {
    const answer = getDelegatedAnswer({ taskId: 'task-1', goal: MAKE_PPTX, status: 'started', attachments: [], needsApproval: true }, 'ko');
    const history = [{ role: 'user', content: MAKE_PPTX }, { role: 'assistant', content: answer }];
    const { calls } = await chat({ message: '언제 끝나?', history });
    const restored = calls[0].messages.find((m) => m.tool_calls?.length);
    expect(restored).toMatchObject({ role: 'assistant', content: '', tool_calls: [{ function: { name: DELEGATE_AGENT_TASK_TOOL_NAME, arguments: { goal: MAKE_PPTX } } }] });
    expect(calls[0].messages.some((m) => m.role === 'tool' && String(m.content).includes('task-1'))).toBe(true);
    expect(calls[0].messages.some((m) => String(m.content).includes('하실 일'))).toBe(false);
});

it('답이 시작되기 전에 중단된 턴의 빈 답은 이력에 싣지 않는다', async () => {
    const { calls } = await chat({ message: '다시 설명해줘', history: [{ role: 'user', content: '설명해줘' }, { role: 'assistant', content: '' }, { role: 'assistant', content: '받은 데까지' }] });
    expect(calls[0].messages.filter((m) => m.role === 'assistant').map((m) => m.content)).toEqual(['받은 데까지']);
});
