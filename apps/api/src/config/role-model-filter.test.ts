import { parseModelParamsB, isRoleAssignableModel, ROLE_MODEL_MIN_PARAMS_B, isChatCapableModel } from './role-model-filter';

describe('parseModelParamsB', () => {
    it('총 파라미터 우선 (35b-a3b → 35)', () => {
        expect(parseModelParamsB('qwen3.6-35b-a3b')).toBe(35);
        expect(parseModelParamsB('gemma-4-26b-a4b')).toBe(26);
    });
    it('다양한 표기', () => {
        expect(parseModelParamsB('nvidia/llama-3.1-nemotron-ultra-253b-v1')).toBe(253);
        expect(parseModelParamsB('meta-llama/llama-3.3-70b-instruct')).toBe(70);
        expect(parseModelParamsB('ministral-3:3b')).toBe(3);
        expect(parseModelParamsB('deepseek-v3.1:671b-cloud')).toBe(671);
        expect(parseModelParamsB('nvidia/llama-3.1-nemotron-nano-8b-v1')).toBe(8);
    });
    it('버전 번호는 파라미터로 오인 안 함', () => {
        expect(parseModelParamsB('z-ai/glm-5.2')).toBeNull();
        expect(parseModelParamsB('openai/gpt-5')).toBeNull();
        expect(parseModelParamsB('deepseek-v3.2')).toBeNull();
        expect(parseModelParamsB('glm-4.7')).toBeNull();
    });
});

describe('isRoleAssignableModel', () => {
    const m = (modelId: string, name = '') => ({ modelId, name });

    it('20B 초과 유지', () => {
        expect(isRoleAssignableModel(m('local-llm:qwen3.6-35b-a3b'))).toBe(true);
        expect(isRoleAssignableModel(m('nvidia:nvidia/llama-3.1-nemotron-ultra-253b-v1'))).toBe(true);
        expect(isRoleAssignableModel(m('openrouter:meta-llama/llama-3.3-70b-instruct'))).toBe(true);
    });

    it('20B 이하 제외', () => {
        expect(isRoleAssignableModel(m('ollama-cloud:ministral-3:3b'))).toBe(false);
        expect(isRoleAssignableModel(m('nvidia:nvidia/llama-3.1-nemotron-nano-8b-v1'))).toBe(false);
        expect(isRoleAssignableModel(m('openrouter:google/gemma-4-8b'))).toBe(false);
    });

    it('경계값: 정확히 20B 는 제외 (초과만 허용)', () => {
        expect(ROLE_MODEL_MIN_PARAMS_B).toBe(20);
        expect(isRoleAssignableModel(m('x:model-20b'))).toBe(false);
        expect(isRoleAssignableModel(m('x:model-21b'))).toBe(true);
    });

    it('파라미터 미표기(프론티어 모델) 유지', () => {
        expect(isRoleAssignableModel(m('openrouter:openai/gpt-5'))).toBe(true);
        expect(isRoleAssignableModel(m('nvidia:z-ai/glm-5.2'))).toBe(true);
        expect(isRoleAssignableModel(m('ollama-cloud:deepseek-v3.2'))).toBe(true);
    });

    it('채팅 불가(임베딩/이미지) 제외 — 크기 무관', () => {
        expect(isRoleAssignableModel(m('local-llm:bge-m3'))).toBe(false);
        expect(isRoleAssignableModel(m('local-llm:sdxl-turbo'))).toBe(false);
        expect(isRoleAssignableModel(m('nvidia:nvidia/nv-embed-v1'))).toBe(false);
        expect(isRoleAssignableModel(m('openrouter:some/whisper-large'))).toBe(false);
    });

    it('영상·이미지·OCR·파서·분류기·양자 시뮬 모델 제외 (2026-09-16 라이브 노출분)', () => {
        for (const id of [
            'hasa:LTX-2', 'hasa:Qwen-Image', 'hasa:Qwen-Image-Edit', 'hasa:Wan2.2-T2V', 'hasa:wan2.2-i2v',
            'chatgpt:gpt-image-2', 'hasa:paddleocr-vl', 'hasa:pii-ko', 'hasa:cuquantum-statevector',
            'nvidia:nvidia/nemotron-parse-2.0', 'nvidia:nvidia/ai-synthetic-video-detector',
            'nvidia:nvidia/nemotron-3.5-content-safety', 'hasa:gpt-4o-transcribe-diarize',
            'hasa:gpt-realtime-2.1', 'hasa:melotts-ko',
        ]) {
            expect(isRoleAssignableModel(m(id))).toBe(false);
        }
    });

    it('vision 채팅 모델·코더는 유지', () => {
        expect(isRoleAssignableModel(m('nvidia:meta/llama-3.2-90b-vision-instruct'))).toBe(true);
        expect(isRoleAssignableModel(m('hasa:qwen2.5-vl-72b'))).toBe(true);
        expect(isRoleAssignableModel(m('hasa:qwen3-coder'))).toBe(true);
    });
});

describe('isChatCapableModel (chatOnly — 컴포저/설정 기본 모델 목록)', () => {
    it.each([
        'hasa:cosyvoice3-0.5b', 'hasa:granite-guardian-3.1-8b', 'hasa:nemotron-safety-4b', 'nvidia:fastino/gliner2-pii',
        'nvidia:nvidia/llama-3.1-nemoguard-8b-topic-control', 'nvidia:nvidia/llama-3.1-nemotron-safety-guard-8b-v3',
        'nvidia:nvidia/riva-translate-4b-instruct-v2', 'nvidia:nvidia/ising-calibration-1.5-31b',
        'nvidia:bigcode/starcoder2-15b', 'gemini:nano-banana-pro-preview',
    ])('비채팅 모델 제외: %s', (modelId) => {
        expect(isChatCapableModel({ modelId })).toBe(false);
    });

    it.each([
        'hasa:gpt-oss-120b', 'hasa:nemotron-super-120b', 'hasa:qwen3-coder', 'nvidia:z-ai/glm-5.3-flash',
        'nvidia:nvidia/nemotron-3-ultra-550b-a55b', 'gemini:gemini-2.5-flash', 'chatgpt:gpt-6.2-sol',
    ])('채팅 모델 유지: %s', (modelId) => {
        expect(isChatCapableModel({ modelId })).toBe(true);
    });

    it('임베딩/이미지/음성은 제외', () => {
        expect(isChatCapableModel({ modelId: 'local-llm:bge-m3' })).toBe(false);
        expect(isChatCapableModel({ modelId: 'x:sdxl-2' })).toBe(false);
        expect(isChatCapableModel({ modelId: 'openrouter:openai/whisper-1' })).toBe(false);
    });
    it('logfare 비채팅 모델(이미지·음성)은 제외하고 채팅·비전 모델은 유지', () => {
        for (const id of ['flux-2-klein-4b', 'flux-1-schnell', 'phoenix-1.0', 'lucid-origin', 'aura-2-en', 'nova-3', 'melotts', 'whisper-large-v3-turbo', 'sdxl-lightning']) {
            expect(isChatCapableModel({ modelId: `logfare:${id}` })).toBe(false);
        }
        for (const id of ['gemma-4-26b', 'logfare/auto', 'step-3.7-flash', 'kimi-k2.6', 'moondream3.1', 'qwen-3.8-27b', 'deepseek-v4-pro-0813']) {
            expect(isChatCapableModel({ modelId: `logfare:${id}` })).toBe(true);
        }
    });
    it('의사결정 어댑터(jev-decision)는 글을 쓰지 않으므로 제외', () => {
        expect(isChatCapableModel({ modelId: 'local-llm:jev-decision' })).toBe(false);
        expect(isChatCapableModel({ modelId: 'local-llm:retired-chat-model' })).toBe(true);
    });
    it('20B 이하 소형 채팅 모델은 유지 — usableOnly 와 다른 점', () => {
        expect(isChatCapableModel({ modelId: 'openrouter:meta-llama/llama-3.2-1b-instruct' })).toBe(true);
        expect(isChatCapableModel({ modelId: 'bai:qwen3.8-flash' })).toBe(true);
    });
});
