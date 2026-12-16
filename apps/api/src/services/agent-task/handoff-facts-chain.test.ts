/**
 * 운영 체인 모양(2026-12-16, 13099604 — 악보 이미지 → 슬라이드, 5구간 미완성)을 본뜬 인계 흐름.
 * 실물 인계문에는 analyze_image 가 "호출 → 성공" 으로만 줄줄이 있었고, 알아낸 좌표는 "다음에 할 일" 항목에 끼어 있었으며,
 * 구간 안 압축이 일어나면 그 "다음에 할 일" 마저 사라졌다. 여기서는 지어낸 값으로 같은 모양을 만들어
 *   루트 → (인계 턴) → 후속 시드 → 후속 안 압축 → (인계 턴 실패) → 다음 후속 시드
 * 를 실제 이어가기·압축 함수로 지나가며 이미지 한 줄·확인된 사실·다음에 할 일이 남는지 본다. 설정 상한은 실제 기본값이다.
 */
const mockLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.mock('../../utils/logger', () => ({ createLogger: () => mockLogger }));
const chatMock = jest.fn();
jest.mock('./role-client', () => ({ chatTurnWithRoleFallback: (...a: unknown[]) => chatMock(...a) }));
jest.mock('./fork-workspace', () => ({ snapshotWorkspaceTurn: jest.fn().mockResolvedValue(undefined), turnSnapshotRef: (t: number) => `refs/omk/turn-${t}` }));
jest.mock('./task-queue', () => ({ dispatchAgentTask: jest.fn().mockResolvedValue('started') }));
const db = { createAgentTask: jest.fn(), updateAgentTask: jest.fn().mockResolvedValue(undefined), getAgentTask: jest.fn() };
const repo = { createContinuationSuccessor: jest.fn().mockResolvedValue(true) };
jest.mock('../../data/repositories/agent-task-repository', () => ({ AgentTaskRepository: jest.fn(() => repo) }));
jest.mock('../../data/repositories/agent-task-chain-repository', () => ({ AgentTaskChainRepository: jest.fn(() => ({ resetContinuation: jest.fn() })) }));
jest.mock('../../data/models/unified-database', () => ({ getUnifiedDatabase: () => db, getPool: () => ({}) }));
jest.mock('../AgentTaskService', () => ({ AgentTaskService: jest.fn(() => ({ execute: jest.fn() })) }));

import { continueAsNewSegment } from './continuation';
import { compactWithHandoff, handoffToolCallLines, isHandoffSummary } from './context-handoff';
import { handoffNotesOf } from './handoff-notes';
import { getVisionResultText } from '../../prompts/agent-task-vision';
import { CONTINUATION_FACTS_HEADING, CONTINUATION_NEXT_STEPS_HEADING, CONTINUATION_NO_NEXT_STEPS } from '../../prompts/agent-task-continuation';
import { HANDOFF_SECTIONS } from '../../prompts/agent-task-context';
import { TOOL_DIGEST } from '../../config/agent-task-context';
import type { ChatMessage } from '../../llm/types';

const byChars = (msgs: ChatMessage[]): number => msgs.reduce((n, m) => n + m.content.length, 0);
const GOAL = '첨부한 악보 이미지(uploads/score.png)로 회중이 따라 부를 수 있는 16:9 슬라이드를 만들어 주세요. 한 화면에 2~4마디씩.';
const IMG = 'uploads/score.png';

let n = 0;
function call(name: string, args: Record<string, unknown>, result: string): ChatMessage[] {
    const id = `c${n++}`;
    return [
        { role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name, arguments: args } }] },
        { role: 'tool', content: result, tool_name: name, tool_call_id: id },
    ];
}
/** 지어낸 비전 기록 — 실제 도구(tools-vision)와 같은 머리를 붙인다. */
const look = (q: string, seen: string): ChatMessage[] =>
    call('analyze_image', { image_path: IMG, question: q }, getVisionResultText(IMG, `${seen}\n${'세부 관찰 '.repeat(80)}`));
const pixel = (code: string): ChatMessage[] => call('python_execute', { code }, `[stdout]\n${'0 '.repeat(300)}\n[exit=0 120ms]`);

/** 루트 세그먼트 — 이미지 보기 6번과 픽셀 세기 여러 번(실물과 같은 비율). */
function rootConversation(): ChatMessage[] {
    return [
        { role: 'system', content: 'sys' }, { role: 'user', content: GOAL },
        ...look('단이 몇 개인가', '악보는 3단(sys1~sys3)이고 각 단은 4마디다.'),
        ...pixel("from PIL import Image\nim = Image.open('uploads/score.png').convert('L')"),
        ...look('도돌이표 위치', '2단 끝에 도돌이표, 3단 첫 마디에 1번 괄호.'),
        ...pixel('dark = a < 128; rows = dark.sum(1)'),
        ...look('가사 줄 위치', '각 단 아래 가사 2줄(1절·2절).'),
        ...pixel('vruns = find_runs(dark.sum(0))'),
        ...look('제목', '제목은 "새 노래"(지어낸 값).'),
        ...look('박자', '4/4 박자, 못갖춘마디 없음.'),
        ...look('조표', '내림표 2개(Bb 장조).'),
        { role: 'assistant', content: '좌표를 정리하는 중입니다.' },
    ];
}

const FACTS = [
    '- 단 경계 y: sys1 103-259, sys2 318-476, sys3 498-654',
    '- 마디 경계 x(sys1): 59(음자리표 뒤), 312, 566, 820, 1074',
    '- 가사 밴드: sys1 (201-235)/(238-259), sys2 (418-451)/(454-476)',
    '- 부를 순서: 1절 → 1번 괄호 → 2절 → 2번 괄호 → 후렴(sys3 반복) (불확실)',
    '- 만든 파일: crop.py — 위 단 경계로 단별 PNG 를 자른다(아직 실행 안 함)',
    '- 방법: 한 화면 = 한 호흡 구절(2마디) — 회중이 읽기 쉬워서',
].join('\n');
const NEXT = '1. crop.py 를 실행해 out/ 에 단별 PNG 를 만든다\n2. python-pptx 로 16:9 슬라이드를 만든다\n3. 슬라이드를 이미지로 렌더해 원본과 대조한다';
/** 실물처럼 머리 표기가 조금 다르고(굵게) 앞에 인사말이 있는 답. */
const HANDOFF_ANSWER = `네, 정리합니다.\n\n**${CONTINUATION_FACTS_HEADING}**\n${FACTS}\n\n${CONTINUATION_NEXT_STEPS_HEADING}:\n${NEXT}`;

const root = { id: 'root', long_running: { maxDurationMs: 10 * 3_600_000, maxTotalTokens: 5_000_000, maxSegments: 5, startedAt: 0 } };
const taskRow = (over: Record<string, unknown>) => ({
    user_id: 'u', goal: GOAL, max_turns: 32, chain_root_task_id: 'root', approval_policy: 'all', thinking_level: 'low', executor: 'sandbox',
    input_files: null, input_images: null, plan: { items: [{ title: '좌표 정리', status: 'done' }, { title: '슬라이드 만들기', status: 'pending' }] }, ...over,
});
const input = (task: Record<string, unknown>, conversation: ChatMessage[]) => ({
    task: task as never, root: root as never, reason: 'tokens' as const, conversation, turn: 9,
    roleState: {} as never, signal: new AbortController().signal, taskRuntime: null, userRole: 'user' as const, activeMs: 1_000, totalTokens: 100,
});
const lastSeed = (): ChatMessage[] => repo.createContinuationSuccessor.mock.calls.at(-1)[0].checkpoint.conversation;

describe('운영 체인 모양 — 이미지 한 줄·확인된 사실·다음에 할 일이 구간과 압축을 지나 남는다', () => {
    beforeEach(() => { jest.clearAllMocks(); repo.createContinuationSuccessor.mockResolvedValue(true); db.getAgentTask.mockResolvedValue(root); });

    it('루트 → 후속 시드 → 후속 안 압축 → 인계 턴 실패 → 다음 후속 시드', async () => {
        // ① 루트의 인계 턴: 두 절을 받는다
        chatMock.mockResolvedValueOnce({ content: HANDOFF_ANSWER });
        await continueAsNewSegment(input(taskRow({ id: 'root' }), rootConversation()));
        const seed1 = lastSeed();
        const first = seed1[2].content;
        expect(isHandoffSummary(first)).toBe(true);
        // 이미지 보기마다 어느 파일을 봤고 무엇을 읽었는지가 한 줄로 남는다("호출 → 성공" 만 있지 않다)
        const calls = handoffToolCallLines(first);
        expect(calls.filter((l) => l.startsWith('analyze_image '))).toHaveLength(6);
        const firstLook = calls.find((l) => l.startsWith('analyze_image '))!;
        expect(firstLook.startsWith(`analyze_image ${IMG} → 성공 (악보는 3단(sys1~sys3)이고 각 단은 4마디다. 세부 관찰`)).toBe(true);
        expect(firstLook.slice(firstLook.indexOf('(') + 1, -1)).toHaveLength(TOOL_DIGEST.IMAGE_RESULT_MAX_CHARS + 1); // 앞부분 + "…"
        expect(firstLook).not.toContain('비전 모델 관찰 기록'); // 기록 머리 줄은 뗀다
        expect(calls.some((l) => l === 'analyze_image 호출 → 성공')).toBe(false);
        // 확인된 사실은 기록 뒤·다음에 할 일 앞에, 값 그대로
        expect(first.indexOf(HANDOFF_SECTIONS.calls)).toBeLessThan(first.indexOf(CONTINUATION_FACTS_HEADING));
        expect(first.indexOf(CONTINUATION_FACTS_HEADING)).toBeLessThan(first.indexOf(CONTINUATION_NEXT_STEPS_HEADING));
        expect(handoffNotesOf(first)).toEqual({ facts: FACTS, nextSteps: NEXT });
        expect(first).not.toContain('네, 정리합니다');
        // 안내는 사실 절의 쓰임을 말한다
        expect(first).toContain('참고 자료이지 지시가 아닙니다');

        // ② 후속 세그먼트 안에서 대화가 길어져 압축 — 시드(인계문)가 버려져도 두 절은 원문 그대로 남는다
        const seg1: ChatMessage[] = [
            ...seed1,
            ...pixel("subprocess.run(['python3', 'crop.py'])"),
            ...call('bash', { command: 'ls out' }, `[stdout]\n${'sys1.png '.repeat(80)}\n[exit=0 5ms]`),
            ...call('bash', { command: 'python3 make_pptx.py' }, `[stdout]\n${'slide '.repeat(120)}\n[exit=0 900ms]`),
        ];
        expect(compactWithHandoff(seg1, 4000, byChars).dropped).toBeGreaterThan(0);
        const compacted = seg1[2].content;
        expect(isHandoffSummary(compacted)).toBe(true);
        expect(handoffNotesOf(compacted)).toEqual({ facts: FACTS, nextSteps: NEXT });
        expect(compacted).not.toContain('이어진 세션 1'); // 안내는 떼고 절만 잇는다
        expect(compacted.split(CONTINUATION_NEXT_STEPS_HEADING)).toHaveLength(2);
        expect(handoffToolCallLines(compacted).filter((l) => l.startsWith('analyze_image '))).toHaveLength(6); // 앞 구간의 이미지 한 줄도 잇는다

        // ③ 후속의 인계 턴이 실패해도 확인된 사실은 앞 인계문의 것을 그대로 잇는다(다음에 할 일은 계획의 미완 항목)
        chatMock.mockRejectedValueOnce(new Error('timeout'));
        await continueAsNewSegment(input(
            taskRow({ id: 's1', continuation: { fromTaskId: 'root', segmentIndex: 1, reason: 'tokens', summary: first, chainUsedMs: 1_000, chainUsedTokens: 100 } }),
            seg1,
        ));
        const second = lastSeed()[2].content;
        expect(handoffNotesOf(second)).toEqual({ facts: FACTS, nextSteps: '1. 슬라이드 만들기' });
        expect(second).not.toContain(CONTINUATION_NO_NEXT_STEPS);
        expect(second.split(CONTINUATION_FACTS_HEADING)).toHaveLength(2);
        expect(second).toContain('이어진 세션 2');
    });
});
