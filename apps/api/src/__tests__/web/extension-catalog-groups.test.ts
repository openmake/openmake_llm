/** 갤러리 카탈로그 원본 묶음(apps/web/addons/extension-curation/catalog-groups.ts) — 순수 함수라 api Jest 에서 검증한다. */
// apps/api tsconfig rootDir 밖 파일이라 require 로 런타임만 불러온다(ts-jest 가 변환)
export {};
const lib = require('../../../../web/addons/extension-curation/catalog-groups') as {
    catalogGroups: (s: unknown[]) => Array<{ id: string; name: string; installable: number; mcp: number }>;
    isGroupedCatalogView: (selected: string, q: string) => boolean;
};
const fs = require('fs') as typeof import('fs');
const path = require('path') as typeof import('path');

describe('catalogGroups', () => {
    it('설치 가능 플러그인 2개 이상인 원본만, MCP 수는 hasMcp=true 만 센다', () => {
        const groups = lib.catalogGroups([
            { id: 'ruflo', name: 'ruflo', plugins: [{ hasMcp: true }, { hasMcp: false }, {}, { installable: false, hasMcp: true }] },
            { id: 'one', name: 'single', plugins: [{}] },
            { id: 'two-hidden', name: 'x', plugins: [{}, { installable: false }] },
        ]);
        expect(groups).toEqual([{ id: 'ruflo', name: 'ruflo', installable: 3, mcp: 1 }]);
    });
});

describe('isGroupedCatalogView', () => {
    it('원본·카테고리 미선택 + 검색어 없음일 때만', () => {
        expect(lib.isGroupedCatalogView('', '')).toBe(true);
        expect(lib.isGroupedCatalogView('', '  ')).toBe(true);
        expect(lib.isGroupedCatalogView('src-1', '')).toBe(false);
        expect(lib.isGroupedCatalogView('', 'swarm')).toBe(false);
    });
});

describe('갤러리 배선(정적)', () => {
    const read = (name: string) => fs.readFileSync(path.join(__dirname, `../../../../web/addons/extension-curation/components/${name}`), 'utf8');
    it('묶음·MCP 표시는 조건 없이 늘 켜져 있다', () => {
        expect(read('extensions-section.tsx')).not.toMatch(/grouping/i);
        const browser = read('catalog-browser.tsx');
        expect(browser).toContain('isGroupedCatalogView(catalogSource || catalogCategory, searchQuery)');
        // 출처 안쪽 카드(X7)의 배지 줄 — MCP 배지는 hasMcp 하나로만 켜진다(다른 스위치 없음)
        expect(browser).toContain('{p.hasMcp && <StatusBadge tone="outline" label="MCP" />}');
    });
    it('번역 키 3개가 5개 언어에 있다', () => {
        for (const lang of ['ko', 'en', 'ja', 'zh', 'de']) {
            const m = JSON.parse(fs.readFileSync(path.join(__dirname, `../../../../web/messages/${lang}.json`), 'utf8'));
            for (const k of ['groupSummary', 'groupMcp', 'groupOpen']) expect(m.extensions.catalog[k]).toEqual(expect.any(String));
        }
    });
});
