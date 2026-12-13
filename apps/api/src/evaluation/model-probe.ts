/**
 * 모델 프로필 실측 프로브 (오픈웨이트 전환 S2) — 프로필에는 **실측값만** 적는다는 규칙의 측정 도구.
 *
 * 앱의 provider 어댑터를 거치지 않고 OpenAI 호환 `/chat/completions` 를 **그대로** 부른다 — 어댑터는 프로필을 읽어
 * reasoning 강도를 정규화하므로(config/reasoning-effort) 그 경로로 재면 "프로필에 적힌 대로 나온다" 는 순환이 된다.
 * 판정은 PURE(`judgeProbe`)이고 전송은 주입받는다. 확정하지 못한 항목은 프로필에 넣지 않고 notes 로만 남긴다.
 *
 * @module evaluation/model-probe
 */
import { REASONING_EFFORT_LADDER, type ModelCapabilities, type ModelProfile, type ReasoningEffort } from '../config/model-profiles';
import { classifyToolFailure, classifyToolSuccess, type ToolAttempt } from '../llm/external-tool-policy';

export interface ProbeHttpResult {
    status: number;
    /** 파싱된 JSON 본문(비스트리밍) — 실패·비JSON 이면 null */
    body: Record<string, unknown> | null;
    /** 스트리밍 요청에서 받은 SSE data 줄 수 */
    sseChunks?: number;
    /** 전송 오류(타임아웃·연결 실패) */
    error?: string;
}

export type ProbePost = (payload: Record<string, unknown>) => Promise<ProbeHttpResult>;

export interface ProbeObservations {
    basic: ProbeHttpResult;
    stream: ProbeHttpResult;
    tools: ProbeHttpResult;
    vision: ProbeHttpResult;
    efforts: Partial<Record<ReasoningEffort, ProbeHttpResult>>;
    /** 오디오 입력 프로브 — CLI 로 샘플 파일을 넘겼을 때만 실행(input_audio 콘텐츠 파트) */
    audio?: ProbeHttpResult;
    /** 영상 입력 프로브 — CLI 로 샘플 파일을 넘겼을 때만 실행(video_url 콘텐츠 파트) */
    video?: ProbeHttpResult;
}

/** 미디어 입력 프로브 페이로드 — 넘긴 것만 실행한다(정답을 함께 줘야 "내용 이해" 를 확정한다) */
export interface ProbeMediaInput {
    audio?: { base64: string; format: string; question: string; answer?: string };
    video?: { dataUrl: string; question: string; answer?: string };
}

/** 도구 프로브의 함수 이름·비전 프로브의 정답 — 판정과 요청이 같은 값을 본다 */
export const PROBE_TOOL_NAME = 'get_weather';
const PROBE_TOOL = { type: 'function', function: { name: PROBE_TOOL_NAME, description: 'Get current weather for a city', parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } } } as const;
/** 도구 프로브가 실제로 보낸 방식 — tool_choice:'auto' 를 명시한다(external-tool-policy 의 auto 판정에만 쓴다) */
const PROBE_TOOL_ATTEMPT: ToolAttempt = { external: true, toolCount: 1, choice: 'auto', requirement: 'optional' };
const PROBE_MAX_TOKENS = 256;

function message(r: ProbeHttpResult): Record<string, unknown> | null {
    const choices = r.body?.choices;
    if (!Array.isArray(choices) || !choices[0] || typeof choices[0] !== 'object') return null;
    const m = (choices[0] as Record<string, unknown>).message;
    return m && typeof m === 'object' ? m as Record<string, unknown> : null;
}

const ok = (r: ProbeHttpResult): boolean => r.status >= 200 && r.status < 300 && !r.error;
/** 요청 자체를 거절한 4xx — 인증(401/403)·한도(429)·없는 모델(404)은 능력 판정 근거가 아니다 */
const rejected = (r: ProbeHttpResult): boolean => r.status === 400 || r.status === 422;

/** 오류 본문의 메시지 — provider 마다 `error.message`·`error`(문자열)·`message` 로 다르다 */
function errorMessage(r: ProbeHttpResult): string {
    const e = r.body?.error;
    const msg = typeof e === 'string' ? e : (e as { message?: unknown } | undefined)?.message ?? r.body?.message;
    return typeof msg === 'string' ? msg.slice(0, 200) : '';
}

/** 비스트리밍 응답의 tool_call 한 건 → 판정용 {name, args}. 인자 문자열이 JSON 이 아니면 args 를 null 로 둔다(깨진 인자). */
function probeCall(c: unknown): { name: string; args: unknown } {
    const fn = (c as { function?: { name?: unknown; arguments?: unknown } } | null)?.function;
    const raw = fn?.arguments;
    let args: unknown = raw;
    if (typeof raw === 'string') { try { args = JSON.parse(raw); } catch { args = null; } }
    return { name: typeof fn?.name === 'string' ? fn.name : '', args };
}

function hasReasoning(r: ProbeHttpResult): boolean {
    const m = message(r);
    if (!m) return false;
    return [m.reasoning_content, m.reasoning].some((v) => typeof v === 'string' && v.trim().length > 0);
}

export interface ProbeVerdict {
    /** `LLM_MODEL_PROFILES_JSON` 에 그대로 넣을 수 있는 조각 — 확정한 필드만 */
    profile: ModelProfile;
    /** 필드별 판정 근거·미확정 사유 */
    notes: string[];
    /** 기본 호출조차 실패 — 나머지 판정은 의미가 없다 */
    unreachable: boolean;
}

/**
 * 오디오·영상 입력 프로브 판정 — vision 과 같은 엄격함이다. 정답을 맞혔을 때만 true(조용히 미디어를 버리고 200 을 주는
 * 서버가 있다), 4xx 거절이면 false, 그 밖은 미확정(null). 정답을 안 주면 내용 이해를 확정할 수 없어 미확정으로 둔다.
 * 프로브하지 않았으면(undefined) null 을 돌려주고 note 도 남기지 않는다.
 */
function mediaVerdict(label: 'audio' | 'video', r: ProbeHttpResult | undefined, expected: string | undefined, notes: string[]): boolean | null {
    if (!r) return null;
    if (rejected(r)) { notes.push(`${label}Input=false — 미디어가 있는 요청을 4xx 로 거절`); return false; }
    if (!ok(r)) { notes.push(`${label}Input 미확정 — status ${r.status}${r.error ? ` (${r.error})` : ''}`); return null; }
    const content = String(message(r)?.content ?? '');
    if (!expected) { notes.push(`${label}Input 미확정 — 200 이지만 정답을 안 줘서 내용 이해를 확정할 수 없음(--${label}-answer)`); return null; }
    if (content.includes(expected)) return true;
    notes.push(`${label}Input 미확정 — status ${r.status}, 답 "${content.slice(0, 40)}"(정답 ${expected})`);
    return null;
}

export function judgeProbe(o: ProbeObservations, visionAnswer: string, mediaAnswers: { audio?: string; video?: string } = {}): ProbeVerdict {
    const notes: string[] = [];
    if (!ok(o.basic)) {
        const why = o.basic.error ?? errorMessage(o.basic);
        return { profile: {}, unreachable: true, notes: [`기본 호출 실패 — status ${o.basic.status}${why ? ` (${why})` : ''}. 키·모델 id·한도부터 확인`] };
    }

    const verdicts: Record<'toolCalling' | 'thinking' | 'vision' | 'streaming', boolean | null> = {
        toolCalling: null, thinking: null, vision: null, streaming: null,
    };

    // streaming
    if (ok(o.stream) && (o.stream.sseChunks ?? 0) > 0) verdicts.streaming = true;
    else if (rejected(o.stream)) verdicts.streaming = false;
    else notes.push(`streaming 미확정 — status ${o.stream.status}, SSE ${o.stream.sseChunks ?? 0}줄`);

    // toolCalling — 기대한 이름과 유효한 인자로 실제로 불렀을 때만 true. 200 인데 안 부르거나 인자가 깨진 것은 미확정이다.
    // false 는 공급자가 "자동 도구 선택 미지원" 을 밝힌 400 일 때만(external-tool-policy) — 그 밖의 4xx(스키마·잔액 등)는 미확정이다.
    const toolCalls = message(o.tools)?.tool_calls;
    const observed = ok(o.tools) && Array.isArray(toolCalls) ? toolCalls.map(probeCall) : [];
    if (classifyToolSuccess(observed, PROBE_TOOL_ATTEMPT, [PROBE_TOOL]) === 'supported') verdicts.toolCalling = true;
    else if (classifyToolFailure({ status: o.tools.status, error: o.tools.body?.error ?? o.tools.body }, PROBE_TOOL_ATTEMPT) === 'unsupported') {
        verdicts.toolCalling = false; notes.push('toolCalling=false — 공급자가 자동 도구 선택 미지원을 밝힌 400');
    } else if (rejected(o.tools)) notes.push(`toolCalling 미확정 — 도구 요청 4xx 이지만 미지원 증거 아님${errorMessage(o.tools) ? ` (${errorMessage(o.tools)})` : ''}`);
    else notes.push(`toolCalling 미확정 — status ${o.tools.status}, 유효한 tool_calls 없음(본문으로 답했거나 인자가 깨졌을 수 있다)`);

    // vision — 정답을 맞혔을 때만 true. 이미지를 조용히 버리고 200 을 주는 서버가 있다
    const visionText = String(message(o.vision)?.content ?? '');
    if (ok(o.vision) && visionText.includes(visionAnswer)) verdicts.vision = true;
    else if (rejected(o.vision)) { verdicts.vision = false; notes.push('vision=false — 이미지가 있는 요청을 4xx 로 거절'); }
    else notes.push(`vision 미확정 — status ${o.vision.status}, 답 "${visionText.slice(0, 40)}"(정답 ${visionAnswer})`);

    // reasoning 강도 — 200 은 수락, 400/422 는 거절. 그 밖(429·5xx)은 미확정이라 목록을 확정하지 않는다
    const effortResults = REASONING_EFFORT_LADDER.map((e) => ({ effort: e, r: o.efforts[e] }));
    const accepted = effortResults.filter((x) => x.r && ok(x.r)).map((x) => x.effort);
    const undecided = effortResults.filter((x) => !x.r || (!ok(x.r) && !rejected(x.r))).map((x) => x.effort);

    // thinking — 앱 기준의 능력은 "추론을 별도 필드로 받을 수 있는가" 다. 한 번이라도 나오면 true,
    // 강도 요청이 전부 결판났는데(수락이든 거절이든) 한 번도 안 나왔으면 false — 그 0/N 관측이 실측값이다.
    // (추론을 하지 않는 모델도 reasoning_effort 를 받고 무시한다 — hasa qwen2.5-vl 실측 2026-09-20. 수락은 증거가 아니다)
    const answered = [o.basic, ...effortResults.map((x) => x.r).filter((r): r is ProbeHttpResult => !!r && ok(r))];
    if (answered.some(hasReasoning)) verdicts.thinking = true;
    else if (undecided.length === 0) { verdicts.thinking = false; notes.push(`thinking=false — 응답 ${answered.length}건에서 추론 필드 0건(강도 수락 ${accepted.length}·거절 ${effortResults.length - accepted.length})`); }
    else notes.push('thinking 미확정 — 추론 필드가 없는데 강도 요청 일부가 결판나지 않았다(429·5xx)');

    const profile: ModelProfile = {};
    // 추론은 하는데 강도를 전부 거절 — 모델이 아니라 중간 계층(게이트웨이)이 파라미터를 막았을 수 있다. 조용히 빈 목록으로 두지 않는다
    if (undecided.length === 0 && accepted.length === 0 && verdicts.thinking === true) {
        const why = effortResults[0]?.r ? errorMessage(effortResults[0].r) : '';
        notes.push(`reasoningEfforts 미확정 — 추론 모델인데 강도를 전부 거절${why ? `: ${why}` : ''}`);
    }
    if (undecided.length > 0) notes.push(`reasoningEfforts 미확정 — ${undecided.join(', ')} 의 응답이 수락/거절로 갈리지 않음`);
    else if (accepted.length > 0 && verdicts.thinking === true) {
        profile.reasoningEfforts = accepted;
        const refused = effortResults.filter((x) => x.r && rejected(x.r)).map((x) => x.effort);
        if (refused.length) notes.push(`reasoning_effort 거절: ${refused.join(', ')}`);
    }

    // 미디어 입력(선택) — 프로브했을 때만 판정한다. 핵심 4값과 함께 capabilities 에 실려야 parseProfile 이 보존한다.
    const audioInput = mediaVerdict('audio', o.audio, mediaAnswers.audio, notes);
    const videoInput = mediaVerdict('video', o.video, mediaAnswers.video, notes);

    // capabilities 는 네 값이 전부 확정일 때만 — 프로필 항목은 네 필드를 함께 요구한다(parseProfile)
    const { toolCalling, thinking, vision, streaming } = verdicts;
    if (toolCalling !== null && thinking !== null && vision !== null && streaming !== null) {
        const caps: ModelCapabilities = { toolCalling, thinking, vision, streaming };
        if (audioInput !== null) caps.audioInput = audioInput;
        if (videoInput !== null) caps.videoInput = videoInput;
        profile.capabilities = caps;
    } else {
        const open = Object.entries(verdicts).filter(([, v]) => v === null).map(([k]) => k);
        notes.push(`capabilities 는 프로필에 넣지 않음 — 미확정 ${open.join(', ')} (확정: ${Object.entries(verdicts).filter(([, v]) => v !== null).map(([k, v]) => `${k}=${v}`).join(', ') || '없음'})`);
        if (audioInput !== null || videoInput !== null) notes.push('audio/video 입력은 확정했으나 핵심 능력이 미확정이라 함께 넣지 못함');
    }
    return { profile, notes, unreachable: false };
}

/**
 * 프로브 실행 — **순차**(운영 vLLM 은 새 요청 여러 개가 한 스텝에 prefill 될 때 죽은 선례가 있다, 2026-09-19).
 * 기본 호출이 실패하면 나머지는 보내지 않는다(한도·키 문제에 요청을 더 태우지 않는다).
 */
export async function runProbe(
    post: ProbePost, model: string, imageBase64: string, visionQuestion: string,
    /** 강도 요청에만 얹는 필드 — LiteLLM 게이트웨이는 `allowed_openai_params` 힌트 없이는 파라미터 자체를 400 으로 막는다 */
    effortExtra: Record<string, unknown> = {},
    /** 요청 사이 간격(ms) — 무료 티어는 연속 호출을 429 로 막는다(hasa 실측 2026-09-20) */
    delayMs = 0,
    /** 오디오·영상 입력 프로브 — 넘긴 것만 실행한다(CLI 샘플 파일). 종전 프로브 8회는 media 없이 그대로 */
    media?: ProbeMediaInput,
): Promise<ProbeObservations> {
    const rawPost = post;
    let first = true;
    post = async (payload) => {
        if (!first && delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
        first = false;
        return rawPost(payload);
    };
    const user = (content: unknown) => [{ role: 'user', content }];
    const base = { model, max_tokens: PROBE_MAX_TOKENS };
    const skipped: ProbeHttpResult = { status: 0, body: null, error: 'skipped' };

    const basic = await post({ ...base, messages: user('Reply with the single word OK.') });
    if (!ok(basic)) return { basic, stream: skipped, tools: skipped, vision: skipped, efforts: {} };

    const stream = await post({ ...base, stream: true, messages: user('Reply with the single word OK.') });
    const tools = await post({
        ...base, messages: user('What is the weather in Seoul right now? Use the tool.'), tool_choice: 'auto',
        tools: [PROBE_TOOL],
    });
    const vision = await post({
        ...base,
        messages: user([{ type: 'text', text: visionQuestion }, { type: 'image_url', image_url: { url: `data:image/png;base64,${imageBase64}` } }]),
    });
    const audio = media?.audio
        ? await post({ ...base, messages: user([{ type: 'text', text: media.audio.question }, { type: 'input_audio', input_audio: { data: media.audio.base64, format: media.audio.format } }]) })
        : undefined;
    const video = media?.video
        ? await post({ ...base, messages: user([{ type: 'text', text: media.video.question }, { type: 'video_url', video_url: { url: media.video.dataUrl } }]) })
        : undefined;
    const efforts: ProbeObservations['efforts'] = {};
    for (const effort of REASONING_EFFORT_LADDER) {
        efforts[effort] = await post({ ...base, ...effortExtra, reasoning_effort: effort, messages: user('What is 17 * 23? Answer with the number only.') });
    }
    return { basic, stream, tools, vision, efforts, audio, video };
}
