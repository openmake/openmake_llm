/**
 * context-xml-helpers.ts 단위 테스트
 */

import { xmlTag } from '../chat/context-xml-helpers';

// ===== xmlTag =====

describe('xmlTag', () => {
    test('기본 태그 래핑', () => {
        const result = xmlTag('user', 'hello world');
        expect(result).toBe('<user>\nhello world\n</user>');
    });

    test('기본값은 escapeContent=true — XML 특수문자 이스케이프', () => {
        const result = xmlTag('context', '<script>alert("xss")</script>');
        expect(result).toContain('&lt;script&gt;');
        expect(result).not.toContain('<script>');
    });

    test('escapeContent=false — 이스케이프 없음', () => {
        const result = xmlTag('system', '<b>bold</b>', undefined, false);
        expect(result).toContain('<b>bold</b>');
    });

    test('attributes 포함', () => {
        const result = xmlTag('tag', 'content', { type: 'system', id: '1' });
        expect(result).toContain('type="system"');
        expect(result).toContain('id="1"');
        expect(result).toMatch(/^<tag /);
    });

    test('attributes 없으면 속성 없는 태그', () => {
        const result = xmlTag('simple', 'text');
        expect(result).toMatch(/^<simple>/);
    });

    test('& 이스케이프', () => {
        const result = xmlTag('q', 'a&b');
        expect(result).toContain('&amp;');
    });

    test('따옴표 이스케이프', () => {
        const result = xmlTag('q', '"double" \'single\'');
        expect(result).toContain('&quot;');
        expect(result).toContain('&apos;');
    });

    test('빈 content 처리', () => {
        const result = xmlTag('empty', '');
        expect(result).toBe('<empty>\n\n</empty>');
    });

    test('닫는 태그 형식', () => {
        const result = xmlTag('test', 'content');
        expect(result).toMatch(/<\/test>$/);
    });
});
