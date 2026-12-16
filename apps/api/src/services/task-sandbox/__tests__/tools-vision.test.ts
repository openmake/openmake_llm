/**
 * 작업 공간 이미지 보기(analyze_image·vision_ocr — tools-vision) — 실제 TaskSandbox 작업 폴더(임시 디렉터리)에서 읽고,
 * 비전 실행 경계(runner)만 바꿔 끼운다. 실패는 전부 isError + 다음 할 일, 모델 호출 전 실패는 runner 0회.
 */
jest.mock('../../../config/capabilities', () => {
    const actual = jest.requireActual('../../../config/capabilities');
    // 상한 초과를 작은 파일로 재현한다 — 상한 값은 실행기 첨부 상한(IMAGE_EDIT_MAX_INPUT_BYTES)을 그대로 쓴다.
    return { ...actual, CAPABILITY_LIMITS: { ...actual.CAPABILITY_LIMITS, IMAGE_EDIT_MAX_INPUT_BYTES: 4096 } };
});

import { mkdtemp, mkdir, writeFile, symlink, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { TaskSandbox } from '../sandbox';
import { createVisionTools, type VisionRunner } from '../tools-vision';
import { getTaskSandboxConfig } from '../../../config/task-sandbox';
import type { MCPToolDefinition, MCPToolResult } from '../../../tool-contract/types';
import type { TaskExecutor } from '../executor';
import type { TaskResult } from '../../orchestrator/types';
import { ORCHESTRATOR } from '../../../config/capabilities';
import { getAnalyzeImageSystemPrompt, getVisionTruncatedNote } from '../../../prompts/agent-task-vision';

/** PNG 시그니처 + 0x00~0xFF 전부 — utf8 로 한 번이라도 풀었다 다시 묶으면 바이트가 바뀐다. */
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(Array.from({ length: 256 }, (_, i) => i))]);

const okResult = (text = '관찰: 음표 4개'): TaskResult => ({
    taskId: 't1', capability: 'vision.describe', ok: true, status: 'completed', text, media: [], ms: 1, model: 'local-vlm',
    usage: { promptTokens: 100, completionTokens: 20 },
});

const text = (r: MCPToolResult): string => r.content.map((c) => c.text ?? '').join('');

describe('tools-vision', () => {
    let base: string;
    let sb: TaskSandbox;
    let run: jest.MockedFunction<VisionRunner>;
    let onTokens: jest.Mock;

    const tools = (over: Partial<Parameters<typeof createVisionTools>[1]> = {}, executor: TaskExecutor = sb): MCPToolDefinition[] =>
        createVisionTools(executor, { userId: 'u1', internalOnly: false, lang: 'ko', onTokens, run, ...over }, {
            textResult: (t, isError = false) => ({ content: [{ type: 'text', text: t }], isError }),
            str: (v) => (typeof v === 'string' ? v : ''),
        });
    const tool = (name: string, over: Partial<Parameters<typeof createVisionTools>[1]> = {}): MCPToolDefinition => {
        const t = tools(over).find((x) => x.tool.name === name);
        if (!t) throw new Error(`${name} 도구 없음`);
        return t;
    };
    const ws = (rel: string): string => join(sb.localWorkdir, rel);

    beforeEach(async () => {
        base = await mkdtemp(join(tmpdir(), 'omk-vision-'));
        sb = new TaskSandbox('task-vision', { ...getTaskSandboxConfig(), workspaceRoot: base });
        await mkdir(join(sb.localWorkdir, 'crop'), { recursive: true });
        await writeFile(ws('crop/a.png'), PNG);
        run = jest.fn<ReturnType<VisionRunner>, Parameters<VisionRunner>>(async () => okResult());
        onTokens = jest.fn();
        delete process.env.CAPABILITY_DISABLED;
    });
    afterEach(async () => { await rm(base, { recursive: true, force: true }); delete process.env.CAPABILITY_DISABLED; });

    it('정상 — 상대 경로: 비전 모델 기록을 돌려주고, 바이트가 그대로 data URL 첨부로 실린다', async () => {
        const r = await tool('analyze_image').handler({ image_path: 'crop/a.png', question: '3번째 마디' });
        expect(r.isError).toBe(false);
        expect(text(r)).toContain('관찰: 음표 4개');
        expect(text(r)).toContain('crop/a.png');
        expect(run).toHaveBeenCalledTimes(1);
        const input = run.mock.calls[0][0];
        expect(input).toMatchObject({ capability: 'vision.describe', instruction: '3번째 마디', userId: 'u1', lang: 'ko' });
        expect(input.internalOnly).toBeUndefined();
        const att = input.attachments?.[0];
        expect(att).toMatchObject({ kind: 'image', mime: 'image/png', name: 'a.png' });
        const m = /^data:image\/png;base64,(.*)$/.exec(att?.base64 ?? '');
        expect(Buffer.from(m?.[1] ?? '', 'base64').equals(PNG)).toBe(true);
        expect(onTokens).toHaveBeenCalledWith(120);
    });

    it('정상 — /workspace/ 접두 경로도 같은 파일로 읽는다', async () => {
        const r = await tool('analyze_image').handler({ image_path: '/workspace/crop/a.png', question: 'q' });
        expect(r.isError).toBe(false);
        expect(Buffer.from((run.mock.calls[0][0].attachments?.[0].base64 ?? '').split(',')[1], 'base64').equals(PNG)).toBe(true);
    });

    it('vision_ocr — vision.ocr 로 부르고 language 를 지시에 싣는다', async () => {
        const r = await tool('vision_ocr').handler({ image_path: 'crop/a.png', language: 'ja' });
        expect(r.isError).toBe(false);
        expect(run.mock.calls[0][0].capability).toBe('vision.ocr');
        expect(run.mock.calls[0][0].instruction).toContain('ja');
    });

    it('JPEG·WebP·GIF 도 파일 머리로 판정한다', async () => {
        const heads: Array<[string, Buffer, string]> = [
            ['x.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), 'image/jpeg'],
            ['x.webp', Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBPVP8 ')]), 'image/webp'],
            ['x.gif', Buffer.from('GIF89a......'), 'image/gif'],
        ];
        for (const [name, bytes, mime] of heads) {
            await writeFile(ws(name), bytes);
            run.mockClear();
            const r = await tool('analyze_image').handler({ image_path: name, question: 'q' });
            expect(r.isError).toBe(false);
            expect(run.mock.calls[0][0].attachments?.[0].mime).toBe(mime);
        }
    });

    it('파일 없음 — isError, 모델 호출 0', async () => {
        const r = await tool('analyze_image').handler({ image_path: 'crop/none.png', question: 'q' });
        expect(r.isError).toBe(true);
        expect(text(r)).toMatch(/파일이 없습니다: crop\/none\.png — file_ops/);
        expect(run).not.toHaveBeenCalled();
    });

    it('이미지 아님(확장자만 png) — 파일 머리로 거절, 모델 호출 0', async () => {
        await writeFile(ws('fake.png'), 'not an image at all');
        const r = await tool('analyze_image').handler({ image_path: 'fake.png', question: 'q' });
        expect(r.isError).toBe(true);
        expect(text(r)).toMatch(/PNG·JPEG·WebP·GIF 이미지가 아닙니다/);
        expect(run).not.toHaveBeenCalled();
    });

    it('상한 초과 — 읽지 않고 isError(줄이라고 안내), 모델 호출 0', async () => {
        await writeFile(ws('big.png'), Buffer.concat([PNG, Buffer.alloc(5000)]));
        const r = await tool('analyze_image').handler({ image_path: 'big.png', question: 'q' });
        expect(r.isError).toBe(true);
        expect(text(r)).toMatch(/이미지가 너무 큽니다.*python\(PIL\)/);
        expect(run).not.toHaveBeenCalled();
    });

    it('폴더 — 일반 파일이 아니라고 거절', async () => {
        const r = await tool('analyze_image').handler({ image_path: 'crop', question: 'q' });
        expect(r.isError).toBe(true);
        expect(text(r)).toMatch(/일반 파일이 아닙니다/);
    });

    it('심링크 탈출 — 작업 폴더 밖 이미지를 가리키는 링크는 읽지 않는다', async () => {
        await writeFile(join(base, 'outside.png'), PNG);
        await symlink(join(base, 'outside.png'), ws('link.png'));
        const r = await tool('analyze_image').handler({ image_path: 'link.png', question: 'q' });
        expect(r.isError).toBe(true);
        expect(text(r)).toMatch(/경로 탈출 차단/);
        expect(run).not.toHaveBeenCalled();
    });

    it('경로 탈출(..) — 거절', async () => {
        await writeFile(join(base, 'outside.png'), PNG);
        const r = await tool('analyze_image').handler({ image_path: '../outside.png', question: 'q' });
        expect(r.isError).toBe(true);
        expect(run).not.toHaveBeenCalled();
    });

    it('민감 경로 — 자격증명 파일은 읽지도 보내지도 않는다', async () => {
        await writeFile(ws('server.key'), PNG); // 내용이 이미지여도
        const spy = jest.spyOn(sb, 'readFileBytes');
        const r = await tool('analyze_image').handler({ image_path: 'server.key', question: 'q' });
        expect(r.isError).toBe(true);
        expect(text(r)).toMatch(/자격증명 파일로 보이는 경로/);
        expect(spy).not.toHaveBeenCalled();
        expect(run).not.toHaveBeenCalled();
    });

    it('image_path 누락 — isError', async () => {
        const r = await tool('analyze_image').handler({ question: 'q' });
        expect(r.isError).toBe(true);
        expect(text(r)).toMatch(/image_path 가 필요합니다/);
    });

    it('호출 실패(결과 ok=false) — isError, 한 번만 재시도하라고 안내', async () => {
        run.mockResolvedValueOnce({ ...okResult('[timeout] 90s'), ok: false, status: 'failed', error: 'The operation was aborted due to timeout' });
        const r = await tool('analyze_image').handler({ image_path: 'crop/a.png', question: 'q' });
        expect(r.isError).toBe(true);
        expect(text(r)).toMatch(/비전 모델 호출이 실패했습니다: The operation was aborted due to timeout — 한 번만 다시/);
    });

    it('빈 응답 — 실행기의 "빈 응답" 실패도, 공백뿐인 기록도 isError', async () => {
        run.mockResolvedValueOnce({ ...okResult('[failed] 빈 응답'), ok: false, status: 'failed', error: '빈 응답' });
        expect((await tool('analyze_image').handler({ image_path: 'crop/a.png', question: 'q' })).isError).toBe(true);
        run.mockResolvedValueOnce(okResult('   '));
        const r = await tool('analyze_image').handler({ image_path: 'crop/a.png', question: 'q' });
        expect(r.isError).toBe(true);
        expect(text(r)).toMatch(/빈 응답/);
    });

    it('실행 전 거절(미배정·내부 전용 등 throw) — isError, 되풀이하지 말라고 안내', async () => {
        run.mockRejectedValueOnce(new Error('[unassigned] vision.describe 모델이 배정되어 있지 않습니다.'));
        const r = await tool('analyze_image').handler({ image_path: 'crop/a.png', question: 'q' });
        expect(r.isError).toBe(true);
        expect(text(r)).toMatch(/비전 모델을 쓸 수 없습니다: \[unassigned\].*되풀이해도/);
    });

    it('작업 취소 signal 을 실행 경계로 넘기고, 취소되면 isError(취소됨)', async () => {
        const ac = new AbortController();
        run.mockImplementationOnce(async () => { ac.abort(); return { ...okResult('[cancelled]'), ok: false, status: 'skipped' }; });
        const r = await tool('analyze_image').handler({ image_path: 'crop/a.png', question: 'q' }, undefined, { signal: ac.signal });
        expect(run.mock.calls[0][0].signal).toBe(ac.signal);
        expect(r.isError).toBe(true);
        expect(text(r)).toMatch(/취소/);
    });

    it('내부 전용 작업 — 실행 경계에 internalOnly 를 넘긴다', async () => {
        await tool('analyze_image', { internalOnly: true }).handler({ image_path: 'crop/a.png', question: 'q' });
        expect(run.mock.calls[0][0].internalOnly).toBe(true);
    });

    it('system prompt — analyze_image 는 작업 전용 프롬프트(목표 언어)를 실행 경계로 넘기고, vision_ocr 은 넘기지 않는다(기존 OCR 프롬프트)', async () => {
        await tool('analyze_image').handler({ image_path: 'crop/a.png', question: 'q' });
        expect(run.mock.calls[0][0].systemPrompt).toBe(getAnalyzeImageSystemPrompt('ko'));
        expect(getAnalyzeImageSystemPrompt('ko')).toMatch(/빠짐없이/);
        expect(getAnalyzeImageSystemPrompt('ko')).toMatch(/불확실/);
        expect(getAnalyzeImageSystemPrompt('ko')).not.toMatch(/답하지 마세요|300자/);
        run.mockClear();
        await tool('analyze_image', { lang: 'en' }).handler({ image_path: 'crop/a.png', question: 'q' });
        expect(run.mock.calls[0][0].systemPrompt).toBe(getAnalyzeImageSystemPrompt('en'));
        expect(getAnalyzeImageSystemPrompt('en')).toMatch(/no length limit/);
        run.mockClear();
        await tool('vision_ocr').handler({ image_path: 'crop/a.png' });
        expect(run.mock.calls[0][0]).not.toHaveProperty('systemPrompt');
    });

    it('길이 상한 절단(truncated) — 기록 끝에 잘렸다는 한 줄과 다음 할 일(목표 언어), 잘리지 않았으면 붙이지 않는다', async () => {
        run.mockResolvedValueOnce({ ...okResult('마디 1: 도 레'), truncated: true });
        const r = await tool('analyze_image').handler({ image_path: 'crop/a.png', question: 'q' });
        expect(r.isError).toBe(false);
        expect(text(r)).toContain('마디 1: 도 레');
        expect(text(r).endsWith(`\n${getVisionTruncatedNote('ko')}`)).toBe(true);
        expect(getVisionTruncatedNote('ko')).toMatch(/길이 상한에서 잘렸습니다.*더 작게 잘라 다시 부르세요/);
        run.mockResolvedValueOnce({ ...okResult('CODE: MAPLE'), truncated: true });
        const en = await tool('vision_ocr', { lang: 'en' }).handler({ image_path: 'crop/a.png' });
        expect(text(en).endsWith(`\n${getVisionTruncatedNote('en')}`)).toBe(true);
        const whole = await tool('analyze_image').handler({ image_path: 'crop/a.png', question: 'q' });
        expect(text(whole)).not.toContain(getVisionTruncatedNote('ko'));
    });

    it('question 이 지시문 상한(4,000자)을 넘으면 — isError, 질문을 줄여 다시 부르라고 안내, 파일 읽기·모델 호출 0', async () => {
        const max = ORCHESTRATOR.PLAN_INSTRUCTION_MAX_CHARS;
        expect(max).toBe(4000);
        const spy = jest.spyOn(sb, 'readFileBytes');
        const r = await tool('analyze_image').handler({ image_path: 'crop/a.png', question: 'x'.repeat(max + 1) });
        expect(r.isError).toBe(true);
        expect(text(r)).toBe('question 이 너무 깁니다(4,001자 > 상한 4,000자) — 질문을 줄여 다시 부르세요.');
        expect(spy).not.toHaveBeenCalled();
        expect(run).not.toHaveBeenCalled();
        // 상한 이하면 그대로 부른다
        const ok = await tool('analyze_image').handler({ image_path: 'crop/a.png', question: 'x'.repeat(max) });
        expect(ok.isError).toBe(false);
        expect(run).toHaveBeenCalledTimes(1);
    });

    it('노출 — 바이트를 못 읽는 실행기(로컬 브리지)에는 두 도구를 내놓지 않는다', () => {
        const local = { readFile: jest.fn() } as unknown as TaskExecutor;
        expect(tools({}, local)).toEqual([]);
        expect(tools().map((t) => t.tool.name)).toEqual(['analyze_image', 'vision_ocr']);
    });

    it('노출 — 운영자가 끈 capability(CAPABILITY_DISABLED)의 도구는 내놓지 않는다', () => {
        process.env.CAPABILITY_DISABLED = 'vision.ocr';
        expect(tools().map((t) => t.tool.name)).toEqual(['analyze_image']);
    });
});
