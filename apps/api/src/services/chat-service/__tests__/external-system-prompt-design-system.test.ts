/**
 * 디자인 시스템(Astryx) 아티팩트 가이드의 자리 — 그 디자인을 원하는 턴에만 DYNAMIC BOUNDARY 뒤에 붙고(정적 prefix 는
 * 보통 턴과 바이트 단위로 같다), 아티팩트 가이드가 빠진 턴(아티팩트 끔·보고서 턴)엔 붙지 않는다.
 */
import type { ChatMessageRequest } from '../../chat-service-types';
import type { ResolvedProvider } from '../../../providers/provider-router';
import { buildExternalSystemPromptParts } from '../external-system-prompt';
import { getDesignSystemGuide } from '../../../prompts/design-system-guide';

const resolved = { fullId: 'local-llm:qwen3.8-flash-next' } as ResolvedProvider;
const ctx = (artifactGuideBlock = 'ARTIFACT_GUIDE_BLOCK') => ({ resolvedLanguage: 'ko', artifactGuideBlock }) as never;
const parts = (req: Partial<ChatMessageRequest>, c = ctx()) =>
    buildExternalSystemPromptParts({ req: req as ChatMessageRequest, resolved, ctx: c, orchestration: { contributedTools: [], taskDelegate: false } });
const guide = getDesignSystemGuide('ko');

describe('디자인 시스템 아티팩트 가이드 자리', () => {
    it('그 디자인을 원하는 턴: 동적 구역에만 붙고 정적 prefix 는 보통 턴과 같다', () => {
        const astryx = parts({ message: 'Astryx 디자인으로 매출 대시보드 만들어줘' });
        const plain = parts({ message: '매출 대시보드 만들어줘' });
        expect(astryx.dynamicParts).toContain(guide);
        expect(astryx.staticParts.join('\n')).not.toContain(guide);
        expect(astryx.staticParts).toEqual(plain.staticParts);
        expect(plain.dynamicParts).not.toContain(guide);
    });

    it('후속 수정 턴: 펼친 이력의 아티팩트가 디자인 시스템을 쓰면 붙는다', () => {
        const history = [{ role: 'assistant', content: '<artifact id="a" kind="react" title="t">import { Button } from "@astryxdesign/core";</artifact>' }];
        expect(parts({ message: '버튼을 하나 더 넣어줘', history }).dynamicParts).toContain(guide);
    });

    it('아티팩트 가이드가 없는 턴(아티팩트 끔·보고서 턴)엔 붙지 않는다', () => {
        expect(parts({ message: 'Astryx 로 만들어줘' }, ctx('')).dynamicParts).not.toContain(guide);
    });
});
