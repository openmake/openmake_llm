/**
 * 새 아티팩트 없이 기존 아티팩트의 표기만 낸 답변 — 2026-12-09 운영 라이브(v1.166.0). "막대 색을 바꿔서 다시 만들어줘" 에
 * 모델이 `[[artifact:lt2362-sales-dashboard]]` 만 내 화면엔 v1 칩이 다시 떴고 글은 "바꿨다" 고 했다 → 안내를 붙인다.
 */
const mockInsert = jest.fn();
const mockVersions = jest.fn();

jest.mock('../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() }),
}));
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../../data/repositories/artifact-repository', () => {
    class ArtifactSizeError extends Error {}
    return {
        ArtifactSizeError,
        ArtifactRepository: jest.fn().mockImplementation(() => ({ insertArtifact: mockInsert, listVersionsByArtifactId: mockVersions })),
    };
});

import { persistResponseArtifacts } from '../request-artifacts';
import { ARTIFACT_NOT_UPDATED_NOTICE } from '../../config/artifact-notices';
import { resolveCleanedContent } from '../../sockets/ws-chat-completion';
import type { ChatUserContext } from '../request-handler-types';

const user = { authenticatedUserId: 'u1' } as unknown as ChatUserContext;
const ECHO = '막대 색을 모두 보조 강조색(`var(--second)`)으로 바꿨습니다.\n\n[[artifact:lt2362-sales-dashboard]]';

beforeEach(() => {
    mockInsert.mockReset();
    mockVersions.mockReset();
    mockVersions.mockImplementation(async (_s: string, id: string) => (id === 'lt2362-sales-dashboard' ? [{ version: 1 }] : []));
    mockInsert.mockImplementation(async (i: { artifactId: string; kind: string; title: string; content: string }) => ({
        artifact_id: i.artifactId, kind: i.kind, title: i.title, language: null, version: 2, content: i.content,
    }));
});

describe('persistResponseArtifacts — 기존 표기만 낸 답변', () => {
    it('라이브 모양 — 표기(칩)는 두고 답변 언어의 안내를 붙인다, 저장은 하지 않는다', async () => {
        const { cleanedResponse, extractedArtifacts } = await persistResponseArtifacts(ECHO, 's1', user, { language: 'ko' });
        expect(cleanedResponse).toBe(`${ECHO}\n\n${ARTIFACT_NOT_UPDATED_NOTICE.ko}`);
        expect(extractedArtifacts).toEqual([]);
        expect(mockInsert).not.toHaveBeenCalled();
        const en = await persistResponseArtifacts(ECHO, 's1', user, { language: 'en' });
        expect(en.cleanedResponse.endsWith(ARTIFACT_NOT_UPDATED_NOTICE.en)).toBe(true);
    });

    it('이번 턴에 새 아티팩트를 만들었으면 안내하지 않는다', async () => {
        const res = '고쳤습니다.\n\n<artifact id="lt2362-sales-dashboard" kind="html" title="대시보드">\n<html></html>\n</artifact>';
        const { cleanedResponse, extractedArtifacts } = await persistResponseArtifacts(res, 's1', user, { language: 'ko' });
        expect(extractedArtifacts).toHaveLength(1);
        expect(cleanedResponse).toBe('고쳤습니다.\n\n[[artifact:lt2362-sales-dashboard]]');
    });

    it('세션에 없는 표기(유령)는 종전대로 지우고 안내를 붙이지 않는다', async () => {
        const { cleanedResponse } = await persistResponseArtifacts('여기 있습니다.\n\n[[artifact:made-up]]', 's1', user, { language: 'ko' });
        expect(cleanedResponse).toBe('여기 있습니다.');
    });

    it('done 이 안내가 붙은 최종본으로 화면 본문을 바꾼다', async () => {
        const { cleanedResponse } = await persistResponseArtifacts(ECHO, 's1', user, { language: 'ko' });
        expect(resolveCleanedContent({ artifactCount: 0, streamedResponse: ECHO, finalResponse: cleanedResponse })).toBe(cleanedResponse);
        expect(resolveCleanedContent({ artifactCount: 0, streamedResponse: ECHO, finalResponse: ECHO })).toBeUndefined();
    });
});
