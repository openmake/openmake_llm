import { KNOWLEDGE_CUTOFF, knowledgeCutoffFor, resolveKnowledgeCutoffLabels } from '../../config/knowledge-cutoff';
import { buildBasePrompt } from '../prompt-locales';
import { getPromptConfig } from '../prompt';
import { ContextEngineeringBuilder } from '../context-engineering';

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

/**
 * 한국어 외 언어의 기준일 표기 — 2026-12-03 정리(e9908d02c)로 규칙문이 기준일을 인자로 받게 되면서
 * ja·zh·es·de·fr 프롬프트에 영어 표기("December 2024")가 섞여 실렸다. 판정 언어의 표기가 실려야 한다.
 */
describe('한국어 외 언어의 지식 기준일 표기', () => {
    it('기본 표기는 7개 언어 모두 그 언어로 쓴다', () => {
        expect(resolveKnowledgeCutoffLabels({})).toEqual({
            ko: '2024년 12월',
            en: 'December 2024',
            ja: '2024年12月',
            zh: '2024年12月',
            es: 'diciembre de 2024',
            de: 'Dezember 2024',
            fr: 'décembre 2024',
        });
    });

    it.each([
        ['ja', '知識の基準日'],
        ['zh', '知识截止日期'],
        ['es', 'Fecha de Corte del Conocimiento'],
        ['de', 'Wissensstand'],
        ['fr', "Connaissances à jour jusqu'au"],
    ] as const)('%s 대화 프롬프트(어시스턴트)의 기준일은 그 언어 표기다', (lang, label) => {
        const { type, systemPrompt } = getPromptConfig('hello', lang);
        expect(type).toBe('assistant');
        expect(systemPrompt).toContain(`${label}: ${KNOWLEDGE_CUTOFF[lang]}`);
        expect(systemPrompt).not.toContain(KNOWLEDGE_CUTOFF.en);
    });

    it('기반 프롬프트를 쓰는 역할도 정보 줄과 규칙문 모두 판정 언어 표기다 (de)', () => {
        const { type, systemPrompt } = getPromptConfig('tell me the news', 'de');
        expect(type).not.toMatch(/^(assistant|coder|reasoning)$/);
        expect(systemPrompt).toContain(`Wissensstand: ${KNOWLEDGE_CUTOFF.de}`);
        expect(systemPrompt).toContain(`Daten bis **${KNOWLEDGE_CUTOFF.de}**`);
        expect(systemPrompt).not.toContain(KNOWLEDGE_CUTOFF.en);
    });

    it('템플릿을 빌려 쓰는 언어(pt → es)는 빌린 템플릿 언어의 표기를 쓴다', () => {
        const prompt = new ContextEngineeringBuilder().setMetadata({ userLanguage: 'pt' }).build();
        expect(prompt).toContain(`Fecha de Corte del Conocimiento: ${KNOWLEDGE_CUTOFF.es}`);
    });

    it('LLM_KNOWLEDGE_CUTOFF(YYYY-MM) 하나로 모든 언어 표기가 그 달이 되고, 언어별 값이 우선한다', () => {
        const labels = resolveKnowledgeCutoffLabels({ LLM_KNOWLEDGE_CUTOFF: '2025-06', LLM_KNOWLEDGE_CUTOFF_FR: 'mi-2025' });
        expect(labels.ko).toBe('2025년 6월');
        expect(labels.en).toBe('June 2025');
        expect(labels.ja).toBe('2025年6月');
        expect(labels.de).toBe('Juni 2025');
        expect(labels.fr).toBe('mi-2025');
    });

    it('ko·en 값만 바꾼 기존 배포는 다른 언어가 기본 달이 아니라 영어 값과 같은 달을 말한다', () => {
        const labels = resolveKnowledgeCutoffLabels({ LLM_KNOWLEDGE_CUTOFF_KO: '2025년 3월', LLM_KNOWLEDGE_CUTOFF_EN: 'March 2025' });
        expect(labels.ko).toBe('2025년 3월');
        expect(labels.en).toBe('March 2025');
        expect(labels.ja).toBe('March 2025');
        expect(labels.de).toBe('March 2025');
    });

    it('LLM_KNOWLEDGE_CUTOFF 가 YYYY-MM 이 아니면 던진다', () => {
        expect(() => resolveKnowledgeCutoffLabels({ LLM_KNOWLEDGE_CUTOFF: '2025년 6월' })).toThrow(/YYYY-MM/);
        expect(() => resolveKnowledgeCutoffLabels({ LLM_KNOWLEDGE_CUTOFF: '2025-13' })).toThrow(/YYYY-MM/);
    });

    it('knowledgeCutoffFor — 지역 꼬리표는 떼고, 표기가 없는 언어와 빈 값은 영어', () => {
        expect(knowledgeCutoffFor('de-AT')).toBe(KNOWLEDGE_CUTOFF.de);
        expect(knowledgeCutoffFor('ZH')).toBe(KNOWLEDGE_CUTOFF.zh);
        expect(knowledgeCutoffFor('pt')).toBe(KNOWLEDGE_CUTOFF.en);
        expect(knowledgeCutoffFor(undefined)).toBe(KNOWLEDGE_CUTOFF.en);
    });
});
