/**
 * 모델에게 보내는 이력의 아티팩트 펼치기 — 2026-12-09 운영 라이브(v1.166.0)의 "막대 색을 바꿔서 다시 만들어줘".
 * 저장된 답변엔 `[[artifact:id]]` 표기만 남아 모델이 원본을 못 보고 표기를 흉내 냈다 → 최신 `<artifact>` 블록으로 펼친다.
 */
jest.mock('../../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() }),
}));
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../../../data/repositories/artifact-repository', () => ({ ArtifactRepository: jest.fn() }));

import { artifactBlock, expandHistoryArtifacts, withHistoryArtifacts, type HistoryArtifactRow } from '../history-artifacts';
import { extractAndStripArtifacts } from '../../../llm/artifact-parser';
import type { ChatMessageRequest } from '../../chat-service-types';

const HTML = '<!DOCTYPE html>\n<html><body><div class="bar" style="background:var(--accent)"></div></body></html>';
const ROW: HistoryArtifactRow = { artifact_id: 'lt2362-sales-dashboard', kind: 'html', title: 'LT2362 매출 대시보드 (1~6월)', language: null, content: HTML, user_id: 'u1' };
const ASST1 = '1~6월 매출 대시보드입니다.\n\n[[artifact:lt2362-sales-dashboard]]\n\n최대값만 보조색으로 강조했습니다.';
const HISTORY: NonNullable<ChatMessageRequest['history']> = [
    { role: 'user', content: '대시보드를 HTML 아티팩트로 만들어줘' },
    { role: 'assistant', content: ASST1 },
];
const LIMITS = { totalMaxChars: 48000, itemMaxChars: 32000 };

describe('expandHistoryArtifacts', () => {
    it('라이브 모양 — 표기 자리에 최신 `<artifact>` 블록이 들어가고 표기는 남지 않는다', () => {
        const r = expandHistoryArtifacts(HISTORY, [ROW], LIMITS);
        const content = r.history[1].content;
        expect(content).not.toContain('[[artifact:');
        expect(content).toContain('<artifact id="lt2362-sales-dashboard" kind="html" title="LT2362 매출 대시보드 (1~6월)">\n<!DOCTYPE html>');
        expect(content.startsWith('1~6월 매출 대시보드입니다.')).toBe(true);
        expect(content.endsWith('최대값만 보조색으로 강조했습니다.')).toBe(true);
        expect(r.expanded).toEqual(['lt2362-sales-dashboard']);
        // 받은 배열은 바꾸지 않는다
        expect(HISTORY[1].content).toBe(ASST1);
    });

    it('펼친 블록은 파서가 같은 id·kind·제목·본문으로 다시 읽는다', () => {
        const { artifacts } = extractAndStripArtifacts(artifactBlock({ ...ROW, title: '제목 "따옴표"', language: 'python', kind: 'code', content: 'print(1)' }));
        expect(artifacts).toEqual([expect.objectContaining({ id: 'lt2362-sales-dashboard', kind: 'code', title: "제목 '따옴표'", lang: 'python', content: 'print(1)' })]);
    });

    it('같은 아티팩트가 여러 답변에 있으면 가장 최근 답변 하나만 펼친다', () => {
        const history = [...HISTORY, { role: 'user' as const, content: '다시' }, { role: 'assistant' as const, content: '고쳤습니다.\n\n[[artifact:lt2362-sales-dashboard]]' }];
        const r = expandHistoryArtifacts(history, [ROW], LIMITS);
        expect(r.history[1].content).toBe(ASST1);
        expect(r.history[3].content).toContain('<artifact id="lt2362-sales-dashboard"');
    });

    it('상한을 넘는 아티팩트·행이 없는 표기·사용자 메시지는 그대로 둔다', () => {
        const big = { ...ROW, artifact_id: 'big', content: 'x'.repeat(5000) };
        const history = [
            { role: 'user' as const, content: '[[artifact:lt2362-sales-dashboard]] 이거' },
            { role: 'assistant' as const, content: '[[artifact:big]] [[artifact:gone]] [[artifact:lt2362-sales-dashboard]]' },
        ];
        const r = expandHistoryArtifacts(history, [ROW, big], { totalMaxChars: 48000, itemMaxChars: 1000 });
        expect(r.history[0].content).toBe('[[artifact:lt2362-sales-dashboard]] 이거');
        expect(r.history[1].content).toContain('[[artifact:big]] [[artifact:gone]] <artifact id="lt2362-sales-dashboard"');
        expect(r.expanded).toEqual(['lt2362-sales-dashboard']);
    });

    it('합계 상한 안에서 최신 답변부터 펼친다', () => {
        const a = { ...ROW, artifact_id: 'a', content: 'A'.repeat(300) };
        const b = { ...ROW, artifact_id: 'b', content: 'B'.repeat(300) };
        const history = [{ role: 'assistant' as const, content: '[[artifact:a]]' }, { role: 'assistant' as const, content: '[[artifact:b]]' }];
        const r = expandHistoryArtifacts(history, [a, b], { totalMaxChars: artifactBlock(b).length + 10, itemMaxChars: 32000 });
        expect(r.expanded).toEqual(['b']);
        expect(r.history[0].content).toBe('[[artifact:a]]');
    });
});

describe('withHistoryArtifacts', () => {
    const req = (over: Partial<ChatMessageRequest> = {}): ChatMessageRequest => ({ message: '막대 색을 바꿔서 다시 만들어줘', history: HISTORY, sessionId: 's1', userId: 'u1', ...over } as ChatMessageRequest);

    it('같은 대화의 최신 행으로 펼친 사본을 돌려준다', async () => {
        const list = jest.fn(async () => [ROW]);
        const out = await withHistoryArtifacts(req(), { listLatestBySession: list });
        expect(list).toHaveBeenCalledWith('s1');
        expect(out.history?.[1].content).toContain('<artifact id="lt2362-sales-dashboard"');
    });

    it('다른 사용자의 행은 쓰지 않는다', async () => {
        const out = await withHistoryArtifacts(req(), { listLatestBySession: async () => [{ ...ROW, user_id: 'u2' }] });
        expect(out.history?.[1].content).toBe(ASST1);
    });

    it('조회가 실패하면 받은 요청 그대로(fail-open), 세션이 없거나 표기가 없으면 조회하지 않는다', async () => {
        const r = req();
        expect(await withHistoryArtifacts(r, { listLatestBySession: async () => { throw new Error('db down'); } })).toBe(r);
        const list = jest.fn(async () => [ROW]);
        const noSession = req({ sessionId: undefined });
        expect(await withHistoryArtifacts(noSession, { listLatestBySession: list })).toBe(noSession);
        const noMarker = req({ history: [{ role: 'assistant', content: '안녕하세요' }] });
        expect(await withHistoryArtifacts(noMarker, { listLatestBySession: list })).toBe(noMarker);
        expect(list).not.toHaveBeenCalled();
    });
});
