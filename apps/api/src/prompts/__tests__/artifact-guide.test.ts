/**
 * 아티팩트 가이드 (간결본이 기본 — 2026-12-09) — 규칙 보존·순서·길이 상한을 고정한다.
 *
 * 간결본은 종전 가이드(ko 7,854자 / en 8,493자)에서 규칙은 그대로 두고 중복만 접었다.
 * 아래 항목 중 하나라도 빠지면 그 규칙이 모델에게 더는 전달되지 않는다.
 */
import { DESIGN_TOKEN_CSS_BLOCK, getArtifactGuide } from '../artifact-guide';

const KINDS = ['markdown', 'code', 'html', 'svg', 'mermaid', 'chart', 'csv', 'slide', 'react', 'excalidraw'];
const LANGS = ['ko', 'en'] as const;

/** 채팅 턴(산출물 전달 절 포함) 기준 글자 상한 — 늘려야 하면 근거와 함께 이 값을 올린다(매 턴 실리는 정적 블록). */
const MAX_CHARS: Record<(typeof LANGS)[number], number> = { ko: 4200, en: 5800 };

describe('getArtifactGuide', () => {
    it.each(LANGS)('%s: KIND 10종·토큰 블록·태그 형식·내부 표기 경고를 모두 싣는다', (lang) => {
        const g = getArtifactGuide(lang);
        for (const k of KINDS) expect(g).toContain(`\`${k}\``);
        expect(g).toContain(DESIGN_TOKEN_CSS_BLOCK);
        expect(g).toContain('<artifact id="kebab-case-id" kind="KIND"');
        expect(g).toContain('[[artifact:id]]');
        expect(g).toContain('</artifact id>');
        expect(g).toContain('linear-gradient');
        expect(g).toContain('[data-theme="dark"]');
        expect(g).toContain('tabular-nums');
    });

    it.each(LANGS)('%s: 감싸기 기준은 10줄이고, markdown 은 보고서·블로그 글은 감싸고 요약·설명은 inline 이다', (lang) => {
        const g = getArtifactGuide(lang);
        if (lang === 'ko') {
            expect(g).toContain('**10줄 이상**');
            expect(g).toMatch(/보고서·가이드·명세/);
            expect(g).toMatch(/블로그 글/);
            expect(g).toMatch(/요약·개요·브레인스토밍/);
        } else {
            expect(g).toContain('**10+ lines**');
            expect(g).toMatch(/reports, guides, specs/);
            expect(g).toMatch(/blog posts/);
            expect(g).toMatch(/summaries, outlines, brainstorms/);
        }
    });

    it.each(LANGS)('%s: 정확성·데이터 임베드 규칙을 싣는다', (lang) => {
        const g = getArtifactGuide(lang);
        expect(g).toMatch(/GeoJSON/);
        expect(g).toMatch(/fetch/);
        expect(g).toMatch(lang === 'ko' ? /\*\*전부\*\*/ : /\*\*all\*\*/);
    });

    it.each(LANGS)('%s: 이벤트는 addEventListener 로 걸게 한다(스크립트가 만든 요소의 인라인 핸들러는 공유 뷰어가 막는다)', (lang) => {
        const g = getArtifactGuide(lang);
        expect(g).toContain('`addEventListener`');
        expect(g).toMatch(/innerHTML.*`onclick`|`onclick`.*innerHTML/);
    });

    it.each(LANGS)('%s: html 최종 점검은 가이드 맨 끝이다(코드 작성 직전에 가장 가까이 읽히도록)', (lang) => {
        for (const deliverableClause of [true, false]) {
            const g = getArtifactGuide(lang, { deliverableClause });
            const check = g.indexOf(lang === 'ko' ? '## 🎨 html 디자인 최종 점검' : '## 🎨 html design final check');
            expect(check).toBeGreaterThan(0);
            expect(g.indexOf(DESIGN_TOKEN_CSS_BLOCK)).toBeGreaterThan(check);
            // 최종 점검 뒤에는 다른 절(##·**…:**)이 오지 않는다
            expect(g.slice(check + 3)).not.toMatch(/\n## |\n\*\*[^*\n]+:\*\*/);
        }
    });

    it.each(LANGS)('%s: 채팅 전용 절은 deliverableClause 를 따른다(에이전트 작업은 빠진다)', (lang) => {
        const chat = getArtifactGuide(lang, { deliverableClause: true });
        const task = getArtifactGuide(lang, { deliverableClause: false });
        expect(chat).toContain('`create_artifact`');
        expect(task).not.toContain('create_artifact');
        expect(chat.length).toBeGreaterThan(task.length);
    });

    // 모든 사용자·모든 턴의 공유 정적 블록이라 특정 서버 이름을 싣지 않는다 — 서버별 안내는 add-on 의 사용자별 조각(2026-12-21)
    it.each(LANGS)('%s: MCP 서버 이름(`서버::도구`)을 싣지 않는다', (lang) => {
        for (const deliverableClause of [true, false]) {
            expect(getArtifactGuide(lang, { deliverableClause })).not.toMatch(/[a-z0-9-]+::[a-z_]+/i);
        }
    });

    it.each(LANGS)('%s: 길이 상한 안에 있다', (lang) => {
        expect(getArtifactGuide(lang).length).toBeLessThanOrEqual(MAX_CHARS[lang]);
    });

    it('ko 외 언어는 영문판을 쓴다', () => {
        expect(getArtifactGuide('ja')).toBe(getArtifactGuide('en'));
        expect(getArtifactGuide()).toBe(getArtifactGuide('en'));
    });
});
