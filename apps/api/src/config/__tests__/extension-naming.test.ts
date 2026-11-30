import { mcpServerNameCandidates } from '../extension-naming';

describe('확장 MCP 서버 이름 후보', () => {
    it('선언한 서버 키가 먼저, 차 있으면 <확장>-<키>', () => {
        expect(mcpServerNameCandidates('ruflo-core', 'ruflo')).toEqual(['ruflo', 'ruflo-core-ruflo']);
        expect(mcpServerNameCandidates('ruflo-ai-team', 'ruflo-ai-team')).toEqual(['ruflo-ai-team', 'ruflo-ai-team-ruflo-ai-team']);
    });
});
