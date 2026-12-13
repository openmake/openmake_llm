/**
 * swagger 는 스스로 선다 — CI Gate 0(계약 drift)이 패키지를 빌드하기 **전에** `npm run contracts:export` 로
 * swagger 소스를 읽는다(.github/workflows/ci.yml). 그래서 swagger 가 빌드된 dist 가 필요한 패키지(`@openmake/*` 등)를
 * import 하면 Gate 0 이 `Cannot find module …/dist/index.js` 로 죽는다(로컬은 dist 가 있어 지나간다).
 * 값 목록이 필요하면 swagger 안에 적고, 출처 목록과 같은지 여기서 고정한다.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { CONVERSATION_FOLDER_COLORS } from '@openmake/config';
import { SWAGGER_FOLDER_COLOR_NAMES } from '../../swagger/schemas-core';

const SWAGGER_DIR = path.resolve(__dirname, '../../swagger');

/** import · export from · require · 동적 import 의 모듈 이름 */
function moduleSpecifiers(source: string): string[] {
    const patterns = [
        /\b(?:import|export)\s[^;'"]*?\bfrom\s*['"]([^'"]+)['"]/g,
        /\bimport\s*['"]([^'"]+)['"]/g,
        /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
        /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g,
    ];
    return patterns.flatMap((re) => [...source.matchAll(re)].map((m) => m[1]));
}

describe('swagger 는 빌드 전 계약 내보내기에서 돈다', () => {
    it('폴더 색 이름 — swagger 의 목록이 config(CONVERSATION_FOLDER_COLORS)와 순서까지 같다', () => {
        expect([...SWAGGER_FOLDER_COLOR_NAMES]).toEqual([...CONVERSATION_FOLDER_COLORS]);
    });

    it('swagger 파일은 swagger 폴더 안(./)만 import 한다', () => {
        const files = fs.readdirSync(SWAGGER_DIR).filter((f) => f.endsWith('.ts'));
        expect(files.length).toBeGreaterThan(5);
        const outside = files.flatMap((file) =>
            moduleSpecifiers(fs.readFileSync(path.join(SWAGGER_DIR, file), 'utf8'))
                .filter((spec) => !spec.startsWith('./'))
                .map((spec) => `${file}: ${spec}`),
        );
        expect(outside).toEqual([]);
    });

    it('검사기 자체 — 패키지 import 를 잡는다', () => {
        expect(moduleSpecifiers("import { A } from '@openmake/config';\nimport x from './y';")).toEqual(['@openmake/config', './y']);
        expect(moduleSpecifiers("export * from '../z';\nconst q = require('pkg');")).toEqual(['../z', 'pkg']);
    });
});
