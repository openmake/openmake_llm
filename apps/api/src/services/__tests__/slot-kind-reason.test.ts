/** slotKindRefusal — 구 역할·기능 배정 경로도 쓰는 슬롯-모델 종류 대조 */
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../../config/local-models', () => ({
    ...jest.requireActual('../../config/local-models'),
    findLocalModel: (id: string) => ({ 'retired-chat-model': { id, role: 'chat' }, 'bge-m3': { id, role: 'embedding' }, 'jev-decision': { id, role: 'capability' } } as Record<string, unknown>)[id],
}));

import { putAssignment, slotKindRefusal } from '../model-assignments-service';

const slotKindReason = (slotId: string, fullId: string) => slotKindRefusal(slotId, fullId)?.message ?? null;

describe('slotKindRefusal', () => {
    it('대화형 역할(planner)에 임베딩·기능 전용 모델은 거절', () => {
        expect(slotKindReason('planner', 'local-llm:bge-m3')).toContain('임베딩');
        expect(slotKindReason('planner', 'local-llm:jev-decision')).toContain('기능 전용');
    });
    it('대화형 역할에 채팅 모델은 통과', () => {
        expect(slotKindReason('planner', 'local-llm:retired-chat-model')).toBeNull();
    });
    it('생성 기능 슬롯에 채팅 모델은 거절', () => {
        expect(slotKindReason('image.generate', 'local-llm:retired-chat-model')).toContain('채팅 모델');
    });
    it('저장하려 하면 화면이 제 언어로 적을 수 있는 코드로 거절한다', async () => {
        for (const [slotId, model, acceptedKinds, modelKind] of [
            ['text.embed', 'retired-chat-model', ['embedding'], 'chat'], ['planner', 'bge-m3', ['chat'], 'embedding'],
            ['image.generate', 'retired-chat-model', ['capability'], 'chat'], ['vision.describe', 'bge-m3', ['chat', 'capability'], 'embedding'],
        ] as const) {
            await expect(putAssignment({ scope: 'u1', slotId, admin: false, model: `local-llm:${model}` })).rejects.toMatchObject({ statusCode: 400, code: 'MODEL_KIND_MISMATCH', details: { reason: 'MODEL_KIND_MISMATCH', acceptedKinds, modelKind } });
        }
    });
    it('임베딩 자리에는 서버의 목록에 있는 것만 — 공급자를 잘못 적은 글이 서버 모델로 저장되지 않는다', async () => {
        expect(slotKindReason('text.embed', 'local-llm:bge-m3')).toBeNull();
        for (const model of ['gemini/gemini-embedding-001', 'local-llm:bge-m4']) {
            expect(slotKindReason('text.embed', model)).toContain('모델 목록에 없습니다');
            await expect(putAssignment({ scope: 'u1', slotId: 'text.embed', admin: false, model })).rejects.toMatchObject({ statusCode: 400, code: 'MODEL_KIND_MISMATCH' });
        }
        expect(slotKindReason('text.embed', 'gemini:gemini-embedding-001')).toBeNull();
        expect(slotKindReason('planner', 'local-llm:unknown')).toBeNull(); // 다른 자리는 전처럼 모르면 지나간다
    });
    it('외부 모델·모르는 슬롯은 판단하지 않는다(null)', () => {
        expect(slotKindReason('planner', 'hasa:nemotron-super-120b')).toBeNull();
        expect(slotKindReason('no-such-slot', 'local-llm:bge-m3')).toBeNull();
    });
});
