/**
 * 작업 공간 이미지 보기 — analyze_image · vision_ocr (2026-12-16). tools.ts 의 다른 tools-*.ts 와 같은 작업 도구 팩토리.
 *
 * 종전 같은 이름의 내장 도구(tools/builtin-tools)는 안내문만 성공으로 돌려주는 스텁이었다. 채팅은 숨겼지만 에이전트 작업에는
 * 보여, 악보 이미지 → PPT 작업이 세 번 불러 안내문만 받고 픽셀 밝기로 추측하다 27턴·70만 토큰에서 예산에 걸려 실패했다(운영).
 * 첨부 원본은 목표 메시지에 직접 실리지만(agent-task/task-inputs) 작업 중 만든 이미지(잘라 낸 조각·스크린샷·렌더한 슬라이드)를
 * 볼 길이 없었다 — 이 도구가 그 길이다.
 *
 *  - 노출: 실행기가 바이트를 읽을 수 있고(readFileBytes) 운영자가 그 capability 를 끄지 않았을 때만(browser 의 isBrowserEnabled 와 같은
 *    방식 — 쓸 수 없는 도구는 보이지 않는다). 로컬 브리지는 기기의 read 가 utf8 만 돌려줘 이미지가 깨지므로 미노출.
 *  - 검사: 민감 경로(sensitive-paths — 자격증명 파일을 비전 모델로 보내지 않는다) → 크기 상한(비전 실행기의 첨부 상한
 *    CAPABILITY_LIMITS.IMAGE_EDIT_MAX_INPUT_BYTES) → 파일 머리(매직 바이트)로 PNG·JPEG·WebP·GIF 판정(sniffRasterImageMime).
 *  - 실행: 기존 실행 경계 runSingleCapabilityTask(승인·전역 동시 실행 상한·타임아웃·취소·사용량/비용 계상) + visionExecutor.
 *    새 HTTP 호출·모델 이름 없음. 내부 전용 작업은 내부 모델로만(capability-resolver internalOnly).
 *  - system prompt: analyze_image 는 작업 전용 프롬프트(질문에 빠짐없이 답한다·글자 수 제한 없음)를 실행 문맥으로 넘긴다
 *    (runSingleCapabilityTask systemPrompt → ExecContext.systemPrompt — 계획을 거치지 않는다). vision_ocr 은 기존 OCR 프롬프트.
 *  - 출력이 길이 상한에서 잘렸으면(결과 truncated) 기록 끝에 그 사실과 다음 할 일을 한 줄 붙인다.
 *  - 실패는 isError + 다음에 할 일 한 문장(prompts/agent-task-vision). 성공처럼 보이는 안내문을 돌려주지 않고, 작업은 죽이지 않는다.
 *
 * @module services/task-sandbox/tools-vision
 */
import { basename } from 'path';
import { CAPABILITY_LIMITS, ORCHESTRATOR, disabledCapabilities, type Capability } from '../../config/capabilities';
import type { MCPToolDefinition, MCPToolResult } from '../../tool-contract/types';
import type { OrchestratorAttachment, TaskResult } from '../orchestrator/types';
import { sniffRasterImageMime } from '../../utils/image-mime';
import { isSensitivePath } from './sensitive-paths';
import { stripWorkspacePrefix } from './workspace-path';
import { WorkspaceFileReadError, type TaskExecutor } from './executor';
import {
    VISION_TOOL_DESCRIPTIONS as D, VISION_TOOL_ERRORS as E,
    getAnalyzeImageSystemPrompt, getVisionOcrInstruction, getVisionResultText, getVisionTruncatedNote,
} from '../../prompts/agent-task-vision';

/** 실행 경계 — runSingleCapabilityTask 와 같은 모양(시험이 바꿔 끼운다). */
export type VisionRunner = (input: {
    capability: Capability; instruction: string; userId?: string; lang: string; signal?: AbortSignal;
    attachments?: readonly OrchestratorAttachment[]; internalOnly?: boolean; systemPrompt?: string;
}) => Promise<TaskResult>;

export interface VisionToolDeps {
    userId: string;
    /** 반출 내부 전용 작업(TaskSandboxConfig.internalOnly) — 사용자가 외부 비전 모델을 배정했어도 내부 모델로만 보낸다. */
    internalOnly: boolean;
    /** 비전 모델 지시·기록 언어(작업 목표의 언어). */
    lang: string;
    /** 비전 호출이 쓴 토큰 — 작업 누적 예산(totalTokens)에 더한다(delegate·spawn 과 같은 관례). */
    onTokens?: (tokens: number) => void;
    run?: VisionRunner;
}

interface VisionToolHelpers {
    textResult: (text: string, isError?: boolean) => MCPToolResult;
    str: (v: unknown) => string;
}

/** 오케스트레이터 모듈은 무겁다(Planner·저장소) — 처음 부를 때 불러온다. */
const defaultRun: VisionRunner = async (input) => (await import('../orchestrator/orchestrate')).runSingleCapabilityTask(input);

/** 첨부 id — 계획 검증의 첨부 id 규칙(최대 64자) 안의 고정값. 한 호출에 한 장이다. */
const ATTACHMENT_ID = 'image';

const toMb = (bytes: number): string => (bytes / (1024 * 1024)).toFixed(1);

/** 이미지 파일을 읽어 첨부로 — 실패는 모델에게 돌려줄 오류 문장. */
async function loadImage(sandbox: TaskExecutor, rawPath: string): Promise<{ attachment: OrchestratorAttachment } | { error: string }> {
    if (!sandbox.readFileBytes) return { error: E.noBinaryRead };
    if (isSensitivePath(rawPath)) return { error: E.sensitive(rawPath) };
    const maxBytes = CAPABILITY_LIMITS.IMAGE_EDIT_MAX_INPUT_BYTES;
    let bytes: Buffer;
    try {
        bytes = await sandbox.readFileBytes(stripWorkspacePrefix(rawPath), maxBytes);
    } catch (e) {
        if (e instanceof WorkspaceFileReadError) {
            return { error: e.reason === 'too_large' ? E.tooLarge(rawPath, toMb(e.size ?? 0), toMb(maxBytes)) : E.notFile(rawPath) };
        }
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { error: E.notFound(rawPath) };
        return { error: E.readFailed(rawPath, e instanceof Error ? e.message : String(e)) };
    }
    const mime = sniffRasterImageMime(bytes);
    if (!mime) return { error: E.notImage(rawPath) };
    return {
        attachment: { id: ATTACHMENT_ID, kind: 'image', name: basename(rawPath), mime, base64: `data:${mime};base64,${bytes.toString('base64')}` },
    };
}

export function createVisionTools(sandbox: TaskExecutor, deps: VisionToolDeps, h: VisionToolHelpers): MCPToolDefinition[] {
    if (!sandbox.readFileBytes) return [];
    const run = deps.run ?? defaultRun;

    const view = async (
        capability: Capability, rawPath: string, instruction: string, signal?: AbortSignal, systemPrompt?: string,
    ): Promise<MCPToolResult> => {
        if (!rawPath) return h.textResult(E.missingPath, true);
        const loaded = await loadImage(sandbox, rawPath);
        if ('error' in loaded) return h.textResult(loaded.error, true);
        let result: TaskResult;
        try {
            result = await run({
                capability, instruction, userId: deps.userId, lang: deps.lang, signal,
                attachments: [loaded.attachment], ...(deps.internalOnly ? { internalOnly: true } : {}),
                ...(systemPrompt ? { systemPrompt } : {}),
            });
        } catch (e) {
            // 실행 전 거절(미배정·키·내부 전용·쿼터·관리자 중지) — 다시 불러도 같다.
            if (signal?.aborted) return h.textResult(E.cancelled, true);
            return h.textResult(E.unavailable(e instanceof Error ? e.message : String(e)), true);
        }
        const u = result.usage;
        if (u && (u.promptTokens !== undefined || u.completionTokens !== undefined)) deps.onTokens?.((u.promptTokens ?? 0) + (u.completionTokens ?? 0));
        if (signal?.aborted) return h.textResult(E.cancelled, true);
        if (!result.ok) return h.textResult(E.callFailed(result.error ?? result.text), true);
        const text = result.text.trim();
        if (!text) return h.textResult(E.empty, true);
        const record = getVisionResultText(rawPath, text);
        return h.textResult(result.truncated ? `${record}\n${getVisionTruncatedNote(deps.lang)}` : record);
    };

    // question 은 실행 경계의 계획 검증(지시문 상한)을 거친다 — 넘으면 "비전 모델을 쓸 수 없다(되풀이 금지)" 가 아니라 줄여서 다시 부르게.
    const analyze = async (rawPath: string, question: string, signal?: AbortSignal): Promise<MCPToolResult> => {
        const maxChars = ORCHESTRATOR.PLAN_INSTRUCTION_MAX_CHARS;
        if (question.length > maxChars) return h.textResult(E.questionTooLong(question.length, maxChars), true);
        return view('vision.describe', rawPath, question, signal, getAnalyzeImageSystemPrompt(deps.lang));
    };

    const analyzeImage: MCPToolDefinition = {
        tool: {
            name: 'analyze_image',
            description: D.analyze_image,
            inputSchema: {
                type: 'object',
                properties: {
                    image_path: { type: 'string', description: D.image_path },
                    question: { type: 'string', description: D.question },
                },
                required: ['image_path', 'question'],
            },
        },
        handler: async (args, _ctx, opts) => analyze(h.str(args.image_path).trim(), h.str(args.question).trim(), opts?.signal),
    };

    const visionOcr: MCPToolDefinition = {
        tool: {
            name: 'vision_ocr',
            description: D.vision_ocr,
            inputSchema: {
                type: 'object',
                properties: {
                    image_path: { type: 'string', description: D.image_path },
                    language: { type: 'string', description: D.language },
                },
                required: ['image_path'],
            },
        },
        handler: async (args, _ctx, opts) =>
            view('vision.ocr', h.str(args.image_path).trim(), getVisionOcrInstruction(h.str(args.language).trim() || undefined), opts?.signal),
    };

    // 운영자가 끈 capability(CAPABILITY_DISABLED)의 도구는 내놓지 않는다 — 불러도 늘 거절된다.
    const disabled = disabledCapabilities();
    return [
        ...(disabled.has('vision.describe') ? [] : [analyzeImage]),
        ...(disabled.has('vision.ocr') ? [] : [visionOcr]),
    ];
}
