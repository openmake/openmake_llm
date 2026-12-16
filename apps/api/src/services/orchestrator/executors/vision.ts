/**
 * @module services/orchestrator/executors/vision
 * @description vision.describe / vision.ocr — 배정 VLM 에 이미지를 image_url 블록으로 싣고 관찰 기록 텍스트를 받는다.
 * 역할(채팅) 모델을 바꿔치기하지 않는다 — 기록은 종합 단계의 근거로만 쓰인다.
 * (audio.analyze·music.analyze·video.analyze 는 네이티브 콘텐츠 파트로 처리한다 — executors/media-analyze 참고)
 *
 *  - system prompt: 실행 문맥에 호출별 프롬프트(ctx.systemPrompt — 서버 코드만 채운다)가 있으면 그것, 없으면 capability 기본
 *    (vision.ocr → OCR 프롬프트, vision.describe → 채팅 브리지 관찰 기록 프롬프트). 실행기는 누가 불렀는지(도구 이름)를 모른다.
 *  - 생각 끄기: 혼잣말이 기록에 섞이거나(외부 qwen4 — content 에 생각과 답이 구분 없이) 생각이 max_tokens 를 함께 쓴다(로컬).
 *    로컬은 text·media-analyze 와 같이 늘 끄고, 외부는 프로필이 끄는 방법을 선언한 모델만 끈다(선언 없는 외부 body 는 종전 그대로).
 *  - 길이 상한에서 잘린 출력(finish_reason=length)은 truncated 로 알린다 — 본문이 비었으면 종전처럼 실패.
 */
import { CAPABILITY_LIMITS } from '../../../config/capabilities';
import { buildDeclaredExternalThinkingOff, buildExtraBody } from '../../../llm/reasoning-adapter';
import { resolveCapabilityTarget } from '../capability-resolver';
import { callJson, extractChatText, extractFinishReason, extractUsage } from '../http-call';
import { getVisionBridgeSystemPrompt } from '../../../prompts/vision-bridge';
import { getOcrSystemPrompt, getVisionDescribeDefaultInstruction } from '../../../prompts/svc-orchestrator-executors';
import { loadAttachment } from '../media-io';
import { resolveTaskAttachments, type CapabilityExecutor } from '../types';

export const visionExecutor: CapabilityExecutor = async (task, ctx) => {
    const atts = resolveTaskAttachments(task, ctx, new Set(['image'])).slice(0, CAPABILITY_LIMITS.VISION_MAX_IMAGES);
    if (atts.length === 0) throw new Error(`${task.capability}: 사용할 이미지 첨부가 없습니다 (attachments/refs 확인)`);
    const target = ctx.targets?.get(task.id) ?? await resolveCapabilityTarget(task.capability, ctx.userId);

    const content: Array<Record<string, unknown>> = [
        { type: 'text', text: task.instruction || getVisionDescribeDefaultInstruction(ctx.lang) },
    ];
    for (const a of atts) {
        const loaded = await loadAttachment(a, { timeoutMs: CAPABILITY_LIMITS.VISION_TIMEOUT_MS, signal: ctx.signal, maxBytes: CAPABILITY_LIMITS.IMAGE_EDIT_MAX_INPUT_BYTES, allowTypes: ['image/'], userId: ctx.userId });
        content.push({ type: 'image_url', image_url: { url: loaded.dataUrl, ...(target.params.detail ? { detail: target.params.detail } : {}) } });
    }
    const system = ctx.systemPrompt || (task.capability === 'vision.ocr' ? getOcrSystemPrompt(ctx.lang) : getVisionBridgeSystemPrompt(ctx.lang));
    const body: Record<string, unknown> = {
        model: target.model, messages: [{ role: 'system', content: system }, { role: 'user', content }], max_tokens: CAPABILITY_LIMITS.VISION_MAX_TOKENS, stream: false,
    };
    // 실제 라우팅된 대상 기준. 외부 대상의 model 은 게이트웨이 경유면 `<provider>/<model>` 이라 프로필 키는 fullId(`<provider>:<model>`)에서 얻는다.
    Object.assign(body, target.providerId === 'local-llm'
        ? buildExtraBody(false, target.model)
        : buildDeclaredExternalThinkingOff(target.fullId.slice(target.providerId.length + 1), target.providerId));
    const json = await callJson<unknown>(target, { body, timeoutMs: CAPABILITY_LIMITS.VISION_TIMEOUT_MS, signal: ctx.signal });
    const text = extractChatText(json);
    if (!text) throw new Error('빈 응답');
    const truncated = extractFinishReason(json) === 'length';
    return { ok: true, text, media: [], model: target.fullId, usage: extractUsage(json), ...(truncated ? { truncated: true } : {}) };
};
