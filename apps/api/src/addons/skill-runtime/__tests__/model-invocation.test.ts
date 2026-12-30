/** 모델이 스스로 부를 수 없는 스킬의 표시 — 머리말의 값, 저장된 두 자리, SQL 조각, 동봉 스킬. 실제 조회는 model-invocation.db.test 가 본다. */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { modelInvocationOf } from '../../../config/skill-compat';
import { isModelInvocationDisabled, modelInvocationSql } from '../model-invocation';
import { readBundledSkill } from '../bundled-skills';

const old = (value: unknown) => ({ compat: { upstreamFrontmatter: { 'disable-model-invocation': value } } });

it('머리말은 참일 때만 막는다', () => {
    for (const value of [true, 'true']) expect(modelInvocationOf({ 'disable-model-invocation': value })).toBe('disabled');
    for (const value of [false, 'false', null, undefined, 1]) expect(modelInvocationOf({ 'disable-model-invocation': value })).toBe('enabled');
    expect(modelInvocationOf({})).toBe('enabled');
});

it('저장된 새 자리와 옛 자리를 같은 뜻으로 본다', () => {
    for (const meta of [{ modelInvocation: 'disabled' }, old(true), old('true')]) expect(isModelInvocationDisabled(meta)).toBe(true);
    for (const meta of [{ modelInvocation: 'enabled' }, old(false), { compat: null }, {}, null, undefined]) expect(isModelInvocationDisabled(meta)).toBe(false);
});

it('SQL 조각은 부르는 쪽의 별칭으로 두 자리를 함께 본다', () => {
    const disabled = modelInvocationSql('ags', 'disabled');
    expect(disabled).toContain("ags.manifest_meta->>'modelInvocation'");
    expect(disabled).toContain("ags.manifest_meta #>> '{compat,upstreamFrontmatter,disable-model-invocation}'");
    expect(modelInvocationSql('ags', 'enabled')).toBe(`NOT ${disabled}`);
});

it('동봉 스킬의 머리말에서도 읽는다', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bundled-'));
    const read = (extra: string) => {
        fs.writeFileSync(path.join(root, 'SKILL.md'), `---\nname: deep\ndescription: d\n${extra}---\n본문`);
        return readBundledSkill(root).modelInvocation;
    };
    try {
        expect([read('disable-model-invocation: true\n'), read('')]).toEqual(['disabled', 'enabled']);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
