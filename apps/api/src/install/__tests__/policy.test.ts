/**
 * 적용 직전의 원본 정책 재확인 — 계획을 만들 때와 같은 기준으로 본다(실제 정책 판정, DB 는 흉내).
 */
import { resetConfig } from '../../config/env';
import { resetExtensionSourcePolicyState } from '../../services/extensions/source-policy';
import { recheckPolicies } from '../policy';
import { resolveInstallSource } from '../resolve';
import { isChoices } from '../source';
import type { InstallPlan } from '../types';
import { fakeGit, sourceDeps } from './stubs';

jest.mock('../../services/org/effective-policy', () => ({
    ...jest.requireActual('../../services/org/effective-policy'),
    resolveEffectivePolicyStrict: async () => ({ extensionSource: undefined }),
}));
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: async () => undefined }) }));

const KEYS = ['EXTENSION_SOURCE_POLICY_ENFORCED', 'EXTENSION_SOURCE_POLICY'] as const;
const ORIGINAL = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
function policy(value: object): void {
    process.env.EXTENSION_SOURCE_POLICY_ENFORCED = 'true';
    process.env.EXTENSION_SOURCE_POLICY = JSON.stringify(value);
    resetConfig();
}
afterEach(() => {
    for (const k of KEYS) { if (ORIGINAL[k] === undefined) delete process.env[k]; else process.env[k] = ORIGINAL[k]; }
    resetConfig();
    resetExtensionSourcePolicyState();
});

const MARKET = 'https://github.com/acme/market';
const git = () => fakeGit({
    'acme/market': { files: { '.claude-plugin/marketplace.json': JSON.stringify({ name: 'm', owner: { name: 'acme' }, plugins: [{ name: 'p', source: { source: 'url', url: 'https://github.com/acme/pack', ref: 'v1.2.3' } }] }) } },
    'acme/pack': { files: { '.claude-plugin/plugin.json': '{"name":"p","version":"1.2.3"}', 'skills/a/SKILL.md': '---\nname: a\ndescription: d\n---\nbody' }, refs: { 'v1.2.3': 'c'.repeat(40) } },
});

/** 원본을 읽어 적용할 계획의 원본 부분만 만든다 */
async function planOf(): Promise<InstallPlan> {
    const s = await resolveInstallSource(sourceDeps({ git: git() }), { userId: 'u1', isAdmin: false, url: MARKET, address: MARKET, choice: 'p' });
    if (isChoices(s)) throw new Error('하나로 정해지지 않았다');
    return { source: { url: s.url, request: s.request, trackingRef: s.trackingRef }, components: [] } as unknown as InstallPlan;
}

it('다른 저장소의 고정 판을 가리키는 항목 — 저장소를 허용했으면 계획도 적용도 된다', async () => {
    policy({ allow: [{ type: 'github', repo: 'acme/*' }] });
    const plan = await planOf();
    expect(plan.source).toMatchObject({ url: 'https://github.com/acme/pack', trackingRef: 'v1.2.3', request: { url: MARKET, choice: 'p' } });
    await expect(recheckPolicies(plan, new Set(), 'u1')).resolves.toBeUndefined();
});

it('카탈로그만 허용하면 그 항목의 다른 저장소는 읽기 전에 막힌다', async () => {
    policy({ allow: [{ type: 'github', repo: 'acme/market' }] });
    await expect(planOf()).rejects.toMatchObject({ code: 'EXTENSION_SOURCE_BLOCKED' });
});

it('계획을 만든 뒤 원본을 막으면 적용하지 않는다', async () => {
    policy({});
    const plan = await planOf();
    policy({ deny: [{ type: 'github', repo: 'acme/pack' }] });
    await expect(recheckPolicies(plan, new Set(), 'u1')).rejects.toMatchObject({ code: 'EXTENSION_SOURCE_BLOCKED' });
});
