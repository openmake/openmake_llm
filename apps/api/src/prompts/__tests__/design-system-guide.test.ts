/**
 * 디자인 시스템(Astryx) 아티팩트 가이드 — 참조는 웹이 고정한 판에서 뽑은 것이어야 하고(판을 올리면 다시 뽑기),
 * 예시는 참조에 있는 컴포넌트만 쓰며 렌더러가 디자인 시스템 런타임으로 그리는 코드여야 한다.
 * (예시가 실제로 그려지는지는 infra/artifact-runtime/runtime.test.mjs 가 본다.)
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { usesArtifactDesignSystem } from '@openmake/config';
import { ASTRYX_COMPONENT_REFERENCE, ASTRYX_REFERENCE_VERSION } from '../astryx-reference.generated';
import { ASTRYX_ARTIFACT_EXAMPLE, getDesignSystemGuide } from '../design-system-guide';

const webPkg = JSON.parse(readFileSync(join(__dirname, '../../../../web/package.json'), 'utf8'));
const referenced = new Set([...ASTRYX_COMPONENT_REFERENCE.matchAll(/^- (\w+)\(/gm)].map((m) => m[1]));

describe('디자인 시스템 아티팩트 가이드', () => {
    it('참조는 apps/web 이 고정한 @astryxdesign/core 판에서 뽑았다 — 판을 올리면 gen-reference.mjs 로 다시', () => {
        expect(ASTRYX_REFERENCE_VERSION).toBe(webPkg.dependencies['@astryxdesign/core']);
    });

    it('참조는 컴포넌트마다 한 줄이고 label 을 받는 컴포넌트에 필수 표시가 있다', () => {
        expect(referenced.size).toBeGreaterThan(30);
        expect(ASTRYX_COMPONENT_REFERENCE).toMatch(/^- Button\(label\*: string/m);
        expect(ASTRYX_COMPONENT_REFERENCE).toMatch(/^- Table\(data: T\[\]/m);
    });

    it('예시는 디자인 시스템 런타임 경로로 그려지고, 참조에 있는 컴포넌트만 import 한다', () => {
        expect(usesArtifactDesignSystem(ASTRYX_ARTIFACT_EXAMPLE)).toBe(true);
        expect(ASTRYX_ARTIFACT_EXAMPLE).toMatch(/export default function App\(\)/);
        const imported = ASTRYX_ARTIFACT_EXAMPLE.match(/import \{([^}]+)\} from "@astryxdesign\/core"/)?.[1]
            .split(',').map((s) => s.trim()).filter(Boolean) ?? [];
        expect(imported.length).toBeGreaterThan(5);
        expect(imported.filter((n) => !referenced.has(n))).toEqual([]);
        expect(ASTRYX_ARTIFACT_EXAMPLE).not.toMatch(/style=|className=/);
    });

    it.each([['ko', '디자인 시스템(Astryx) 아티팩트'], ['en', 'Design system (Astryx) artifact'], [undefined, 'Design system (Astryx) artifact']])(
        '%s: kind="react" 지시 + 참조 + 예시를 싣는다',
        (lang, heading) => {
            const guide = getDesignSystemGuide(lang);
            expect(guide).toContain(heading);
            expect(guide).toContain('kind="react"');
            expect(guide).toContain('@astryxdesign/core');
            expect(guide).toContain(ASTRYX_COMPONENT_REFERENCE);
            expect(guide).toContain(ASTRYX_ARTIFACT_EXAMPLE);
        },
    );
});
