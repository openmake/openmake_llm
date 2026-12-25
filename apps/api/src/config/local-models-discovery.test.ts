/**
 * 로컬 모델 자동 발견 — 게이트웨이 /model/info 선별 규칙 (순수 함수).
 * 샘플은 2026-09-02 운영 LiteLLM 응답 형태 그대로.
 */
import { selectLocalEntriesFromModelInfo, type GatewayModelInfoEntry } from './local-models-discovery';
import type { LocalModelEntry } from './local-models';

const QWEN_BASE = 'http://vllm-host:8002/v1';
const LIVE_SAMPLE: GatewayModelInfoEntry[] = [
    { model_name: 'retired-chat-model', litellm_params: { model: 'openai/retired-chat-model', api_base: QWEN_BASE }, model_info: {} },
    { model_name: 'qwen3.6-35b-a3b', litellm_params: { model: 'openai/qwen3.6-35b-a3b', api_base: QWEN_BASE }, model_info: {} },
    { model_name: 'bge-m3', litellm_params: { model: 'openai/bge-m3', api_base: 'http://vllm-host:8003/v1' }, model_info: {} },
    { model_name: 'gpt-3.5-turbo', litellm_params: { model: 'openai/retired-chat-model', api_base: QWEN_BASE }, model_info: {} },
    { model_name: 'sdxl-turbo', litellm_params: { model: 'openai/sdxl-turbo', api_base: 'http://vllm-host:8005/v1' }, model_info: { mode: 'image_generation' } },
    { model_name: 'openrouter/*', litellm_params: { model: 'openrouter/*' }, model_info: {} },
    { model_name: 'hasa/*', litellm_params: { model: 'openai/*', api_base: 'https://open.hasa.re.kr/v1' }, model_info: {} },
];

describe('selectLocalEntriesFromModelInfo', () => {
    it('provider prefix 항목만 제외, 비채팅은 role=capability 로 싣고, alias(gpt-3.5-turbo→retired-chat-model) 는 정식 이름 하나로 접는다', () => {
        const ids = selectLocalEntriesFromModelInfo(LIVE_SAMPLE).map((m) => `${m.id}:${m.role}`);
        expect(ids).toEqual(['retired-chat-model:chat', 'qwen3.6-35b-a3b:chat', 'bge-m3:embedding', 'sdxl-turbo:capability']);
    });

    it('음악 생성(acestep)은 chat/completions 를 받아도 role=capability — 프로브 ping 대상에서 빠져야 한다', () => {
        const out = selectLocalEntriesFromModelInfo([
            { model_name: 'acestep-v15-xl-turbo', litellm_params: { model: 'openai/acestep/acestep-v15-xl-turbo', api_base: 'http://vllm-host:8005/v1' }, model_info: {} },
        ]);
        expect(out.map((m) => `${m.id}:${m.role}`)).toEqual(['acestep-v15-xl-turbo:capability']);
    });

    it('의사결정 어댑터(jev-decision)는 글을 쓰지 않는다 — role=capability 로 채팅 목록·프로브에서 빠져야 한다', () => {
        const out = selectLocalEntriesFromModelInfo([
            { model_name: 'retired-chat-model', litellm_params: { model: 'openai/retired-chat-model', api_base: 'http://vllm-host:8002/v1' }, model_info: {} },
            { model_name: 'jev-decision', litellm_params: { model: 'openai/jev-decision', api_base: 'http://vllm-host:8002/v1' }, model_info: {} },
        ]);
        expect(out.map((m) => `${m.id}:${m.role}`)).toEqual(['retired-chat-model:chat', 'jev-decision:capability']);
    });

    it('vLLM 이 두 이름을 서빙해도 LiteLLM upstream 이 다르면 별개 항목 — 접는 기준은 upstream 동일성', () => {
        // qwen3.6-35b-a3b 는 upstream 이름도 다르므로(vLLM 측 alias) 게이트웨이 정보만으로는 합칠 수 없다.
        const out = selectLocalEntriesFromModelInfo(LIVE_SAMPLE);
        expect(out.find((m) => m.id === 'qwen3.6-35b-a3b')).toBeDefined();
        expect(out.find((m) => m.id === 'gpt-3.5-turbo')).toBeUndefined();
    });

    it('DGX 모델 전환(omk OMK_DGX_MODEL) 뒤: 새 이름이 정식, 옛 이름·gpt-3.5-turbo 는 접히고 옛 실측치를 물려받지 않는다', () => {
        // omk litellm_render_config 가 만드는 모양 — 세 항목이 같은 upstream(openai/chat-next-32b)을 가리킨다.
        const switched: GatewayModelInfoEntry[] = [
            { model_name: 'chat-next-32b', litellm_params: { model: 'openai/chat-next-32b', api_base: QWEN_BASE }, model_info: {} },
            { model_name: 'retired-chat-model', litellm_params: { model: 'openai/chat-next-32b', api_base: QWEN_BASE }, model_info: {} },
            { model_name: 'jev-decision', litellm_params: { model: 'openai/jev-decision', api_base: QWEN_BASE }, model_info: {} },
            { model_name: 'gpt-3.5-turbo', litellm_params: { model: 'openai/chat-next-32b', api_base: QWEN_BASE }, model_info: {} },
        ];
        const prev: LocalModelEntry[] = [{
            id: 'retired-chat-model', displayName: 'retired-chat-model', description: 'old', role: 'chat',
            contextLength: 262144, contextLengthProbed: true, available: true, probedCapabilities: { toolCalling: true },
        }];
        const out = selectLocalEntriesFromModelInfo(switched, prev);
        expect(out.map((m) => `${m.id}:${m.role}`)).toEqual(['chat-next-32b:chat', 'jev-decision:capability']);
        const c = out[0];
        expect([c.contextLength, c.contextLengthProbed, c.available, c.probedCapabilities]).toEqual([undefined, undefined, undefined, undefined]);
        // 옛 이름·gpt-3.5-turbo 는 정식 엔트리의 aliases — 옛 ID 요청을 정식 ID 로 해석하는 근거(local-model-alias)
        expect(c.aliases).toEqual(['retired-chat-model', 'gpt-3.5-turbo']);
    });

    it('정식 이름이 없는 alias 그룹은 첫 항목을 대표로 쓴다', () => {
        const out = selectLocalEntriesFromModelInfo([
            { model_name: 'chat-default', litellm_params: { model: 'openai/some-upstream', api_base: QWEN_BASE } },
            { model_name: 'chat-alias', litellm_params: { model: 'openai/some-upstream', api_base: QWEN_BASE } },
        ]);
        expect(out.map((m) => m.id)).toEqual(['chat-default']);
    });

    it('이름이 같고 주소가 다른 배포(주·예비)는 하나로 싣고, 별칭은 합친다', () => {
        const at = (model_name: string, api_base: string) => ({ model_name, litellm_params: { model: 'openai/bge-m3', api_base }, model_info: { mode: 'embedding' } });
        const out = selectLocalEntriesFromModelInfo([at('bge-m3', 'http://main/v1'), at('bge-m3', 'http://standby/v1'), at('old-embed', 'http://standby/v1')]);
        expect(out.map((m) => [m.id, m.role, m.aliases])).toEqual([['bge-m3', 'embedding', ['old-embed']]]);
    });

    it('mode 가 비어 있어도 id 패턴으로 embedding/capability/chat 을 가른다', () => {
        const out = selectLocalEntriesFromModelInfo([
            { model_name: 'nomic-embed-text', litellm_params: { model: 'openai/nomic-embed-text', api_base: QWEN_BASE } },
            { model_name: 'whisper-large', litellm_params: { model: 'openai/whisper-large', api_base: QWEN_BASE } },
            { model_name: 'llama-x', litellm_params: { model: 'openai/llama-x', api_base: QWEN_BASE } },
        ]);
        expect(out.map((m) => `${m.id}:${m.role}`)).toEqual(['nomic-embed-text:embedding', 'whisper-large:capability', 'llama-x:chat']);
    });

    it('이전 카탈로그의 프로브 실측치(가용성·능력·컨텍스트)를 같은 id 에 보존한다', () => {
        const prev: LocalModelEntry[] = [{
            id: 'retired-chat-model', displayName: 'retired-chat-model', description: 'd', role: 'chat',
            contextLength: 262144, contextLengthProbed: true, available: true,
            probedCapabilities: { toolCalling: true },
        }];
        const out = selectLocalEntriesFromModelInfo(LIVE_SAMPLE, prev);
        const q = out.find((m) => m.id === 'retired-chat-model')!;
        expect(q.contextLength).toBe(262144);
        expect(q.contextLengthProbed).toBe(true);
        expect(q.available).toBe(true);
        expect(q.probedCapabilities).toEqual({ toolCalling: true });
        expect(q.description).toBe('d');
    });

    it('빈 응답이면 빈 배열 (호출부가 카탈로그를 유지한다)', () => {
        expect(selectLocalEntriesFromModelInfo([])).toEqual([]);
    });
});
