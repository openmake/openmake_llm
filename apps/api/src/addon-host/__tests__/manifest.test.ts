import * as fs from 'fs';
import * as path from 'path';
import { addonManifestSchema, builtinAddonManifestSchema, satisfiesOpenmakeRange, parseInstallableAddonManifest } from '../manifest';
import { builtinAddonIds, builtinAddonDir, invalidBuiltinAddons } from '../builtin-registry';

const APP_VERSION: string = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'package.json'), 'utf-8')).version;

describe('내장 팩 매니페스트', () => {
    it('매니페스트를 못 읽어 빠진 디렉토리가 없다 (빠지면 그 add-on 은 조용히 로드되지 않는다)', () => {
        expect(invalidBuiltinAddons()).toEqual([]);
        expect(builtinAddonIds().length).toBeGreaterThan(0);
    });

    it.each(builtinAddonIds())('%s — 스키마에 맞고 id 가 디렉토리와 같으며 현재 버전과 호환된다', id => {
        const manifest = builtinAddonManifestSchema.parse(JSON.parse(fs.readFileSync(path.join(builtinAddonDir(id), 'openmake-addon.json'), 'utf-8')));
        expect(manifest.id).toBe(id);
        expect(manifest.scope).toBe('system');
        expect(satisfiesOpenmakeRange(APP_VERSION, manifest.requires.openmake)).toBe(true);
        for (const rel of Object.values(manifest.components)) {
            expect(fs.existsSync(path.join(builtinAddonDir(id), rel as string))).toBe(true);
        }
    });

    it('인프로세스 코드 구성요소는 거절하고, add-on 전용 스키마(migrations)는 받는다', () => {
        const base = { id: 'x', name: 'x', version: '1.0.0', requires: { openmake: '>=1.0.0' }, scope: 'user' };
        expect(addonManifestSchema.safeParse({ ...base, components: { skills: './skills' } }).success).toBe(true);
        // 2026-09-19 (§10-5): add-on 전용 마이그레이션은 네임스페이스 분리로 허용됐다.
        expect(addonManifestSchema.safeParse({ ...base, components: { migrations: './migrations' } }).success).toBe(true);
        for (const key of ['server', 'ui']) {
            expect(addonManifestSchema.safeParse({ ...base, components: { [key]: './x' } }).success).toBe(false);
        }
    });

    it('내장 add-on 은 components.skills 를 거절한다 (읽는 설치기가 없어 선언한 스킬이 조용히 빠진다)', () => {
        const base = { id: 'x', name: 'x', version: '1.0.0', requires: { openmake: '>=1.0.0' }, scope: 'system' };
        const rejected = builtinAddonManifestSchema.safeParse({ ...base, components: { skills: './skills' } });
        expect(rejected.success).toBe(false);
        expect(rejected.error?.issues.map(i => i.path.join('.'))).toEqual(['components.skills']);
        expect(builtinAddonManifestSchema.safeParse({ ...base, components: { agents: './agents.json' } }).success).toBe(true);
    });

    it('permissions 는 집행 지점이 있는 어휘만 받는다 (선언만 있는 권한은 거짓 안심)', () => {
        const base = { id: 'x', name: 'x', version: '1.0.0', requires: { openmake: '>=1.0.0' }, scope: 'user', components: {} };
        expect(addonManifestSchema.safeParse({ ...base, permissions: ['network:internet', 'database:addon'] }).success).toBe(true);
        expect(addonManifestSchema.safeParse({ ...base, permissions: ['files:read'] }).success).toBe(false);
        expect(addonManifestSchema.safeParse({ ...base, permissions: ['root'] }).success).toBe(false);
    });

    it('requires.model 은 정적 대조용 필드만 받는다', () => {
        const base = { id: 'x', name: 'x', version: '1.0.0', scope: 'user', components: {} };
        expect(addonManifestSchema.safeParse({ ...base, requires: { openmake: '>=1.0.0', model: { minContext: 131072, tools: true } } }).success).toBe(true);
        expect(addonManifestSchema.safeParse({ ...base, requires: { openmake: '>=1.0.0', model: { gpu: 'h100' } } }).success).toBe(false);
    });
});

describe('satisfiesOpenmakeRange', () => {
    it.each([
        ['1.73.1', '>=1.0.0 <2.0.0', true],
        ['2.0.0', '>=1.0.0 <2.0.0', false],
        ['1.73.1', '>=1.74.0', false],
        ['1.73.1', '=1.73.1', true],
        ['1.73.1', '^1.0.0', false],   // 미지원 식은 불충족
        ['1.73.1', '', false],
        ['garbage', '>=1.0.0', false],
    ])('%s ∈ "%s" → %s', (v, r, expected) => expect(satisfiesOpenmakeRange(v, r)).toBe(expected));
});

describe('설치형 add-on 매니페스트 (확장 설치 경로)', () => {
    const base = { id: 'com.example.pack', name: 'x', version: '1.0.0', requires: { openmake: '>=1.0.0 <2.0.0' }, scope: 'user', components: { skills: './skills' } };

    it('내장과 같은 스키마를 통과하면 설치를 막지 않는다', () => {
        expect(parseInstallableAddonManifest(JSON.stringify(base), '1.75.0').errors).toEqual([]);
    });

    it('components.skills 를 동봉한 공개 팩은 내장 전용 제약과 달리 그대로 설치할 수 있다', () => {
        const { errors, manifest } = parseInstallableAddonManifest(JSON.stringify({ ...base, scope: 'organization' }), '1.75.0');
        expect(errors).toEqual([]);
        expect(manifest?.components.skills).toBe('./skills');
    });

    it('인프로세스 코드 진입점·system 범위·호환 범위 밖은 거절한다', () => {
        const { errors } = parseInstallableAddonManifest(JSON.stringify({ ...base, scope: 'system', entry: { chatMode: 'mode#x' } }), '2.0.0');
        expect(errors.some(e => e.startsWith('entry'))).toBe(true);
        expect(errors.some(e => e.startsWith('scope'))).toBe(true);
        expect(errors.some(e => e.startsWith('requires.openmake'))).toBe(true);
    });

    it('깨진 JSON·스키마 위반(server 구성요소)은 사유와 함께 거절한다', () => {
        expect(parseInstallableAddonManifest('{', '1.75.0').errors).toEqual(['JSON 파싱 실패']);
        expect(parseInstallableAddonManifest(JSON.stringify({ ...base, components: { server: './server' } }), '1.75.0').errors.length).toBeGreaterThan(0);
    });
});

describe('전용 라우트 mountPath', () => {
    const base = { id: 'route-test', name: 'r', version: '1.0.0', requires: { openmake: '>=1.0.0' }, scope: 'system', components: {} };
    const parse = (mountPath: string) => addonManifestSchema.safeParse({ ...base, entry: { routes: [{ mountPath, module: 'routes#r' }] } }).success;

    it('종전 형식은 그대로 통과한다', () => {
        for (const p of ['/api/mcp', '/api/integrations/discord', '/', '/api/a_b-c']) expect(parse(p)).toBe(true);
    });
    it('세그먼트 전체가 경로 매개변수(`:name`)인 경로를 받는다 (§8-2 공유 토글)', () => {
        expect(parse('/api/users/me/extensions/:id/visibility')).toBe(true);
    });
    it('세그먼트 중간의 `:`·숫자로 시작하는 매개변수·와일드카드·질의는 거절한다', () => {
        for (const p of ['/api/a:b', '/api/:', '/api/:1x', '/api/*', '/api/x?y', 'api/x']) expect(parse(p)).toBe(false);
    });
});
