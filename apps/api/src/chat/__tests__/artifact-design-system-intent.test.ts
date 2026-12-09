/**
 * 디자인 시스템(Astryx) 아티팩트 턴 판정 — 이번 메시지, 최근 사용자 말, 최근 답변의 아티팩트 코드(펼친 이력)로 본다.
 */
import { wantsArtifactDesignSystem } from '../artifact-design-system-intent';

const ASTRYX_ARTIFACT = '<artifact id="sales" kind="react" title="매출">import { Button } from "@astryxdesign/core";\nexport default function App(){ return <Button label="a"/> }</artifact>';

describe('wantsArtifactDesignSystem', () => {
    it.each(['Astryx 디자인으로 대시보드 만들어줘', 'make it with astryx', '아스트릭스 스타일로', '애스트릭스로 바꿔줘'])('이번 메시지가 말하면: %s', (m) => {
        expect(wantsArtifactDesignSystem(m, [])).toBe(true);
    });

    it('말하지 않은 보통 턴은 아니다', () => {
        expect(wantsArtifactDesignSystem('매출 대시보드 html 로 만들어줘', [{ role: 'user', content: '안녕' }, { role: 'assistant', content: '안녕하세요' }])).toBe(false);
        expect(wantsArtifactDesignSystem(undefined, undefined)).toBe(false);
    });

    it('직전 답변의 아티팩트가 디자인 시스템을 쓰면 후속 수정 턴도 그렇다', () => {
        expect(wantsArtifactDesignSystem('버튼 색을 바꿔줘', [{ role: 'user', content: '대시보드' }, { role: 'assistant', content: ASTRYX_ARTIFACT }])).toBe(true);
    });

    it('되돌아보는 범위 밖의 언급은 세지 않고, 0 이면 이번 메시지만 본다', () => {
        const old = [{ role: 'user', content: 'astryx 로 만들어줘' }, { role: 'assistant', content: ASTRYX_ARTIFACT }];
        const filler = Array.from({ length: 6 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `잡담 ${i}` }));
        expect(wantsArtifactDesignSystem('다른 거', [...old, ...filler], 6)).toBe(false);
        expect(wantsArtifactDesignSystem('다른 거', [...old, ...filler], 8)).toBe(true);
        expect(wantsArtifactDesignSystem('다른 거', old, 0)).toBe(false);
    });

    it('system·tool 항목과 문자열이 아닌 내용은 보지 않는다', () => {
        expect(wantsArtifactDesignSystem('계속', [{ role: 'system', content: 'astryx' }, { role: 'tool', content: 'astryx' }, { role: 'user', content: ['astryx'] }])).toBe(false);
    });
});
