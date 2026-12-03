import { KNOWLEDGE_CUTOFF } from '../../config/knowledge-cutoff';
import { buildBasePrompt } from '../prompt-locales';
import { getPromptConfig } from '../prompt';

describe('시스템 프롬프트의 지식 기준일', () => {
    it('한국어 대화 프롬프트는 환경의 공통 기준일을 표시한다', () => {
        const { systemPrompt } = getPromptConfig('안녕하세요', 'ko');
        expect(systemPrompt).toContain(`지식 기준일: ${KNOWLEDGE_CUTOFF.ko}`);
    });

    it('한국어 번역 프롬프트도 한국어 기준일을 사용한다', () => {
        const { type, systemPrompt } = getPromptConfig('프랑스어로 번역해줘', 'ko');
        expect(type).toBe('translator');
        expect(systemPrompt).toContain(`지식 기준일: ${KNOWLEDGE_CUTOFF.ko}`);
    });

    it('기반 프롬프트의 정보와 응답 규칙이 같은 기준일을 사용한다', () => {
        const prompt = buildBasePrompt('fr', {
            currentDate: '2026-12-03', knowledgeCutoff: 'mai 2026', userLanguage: 'fr',
        });
        expect(prompt).toContain("Connaissances à jour jusqu'au: mai 2026");
        expect(prompt).toContain('données jusqu\'en **mai 2026**');
        expect(prompt).not.toContain('undefined');
    });
});
