/**
 * 역할 모델 전환 방식 결정(role-model-switch 2단계) — 사용자 설정 · 관리자 기본값 · 조직 하한 · 무인 실행.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AGENT_TASK_UNATTENDED_ORIGINS, modelSwitchChoicesFor, resolveRoleModelFallbackMode, unattendedOriginOf } from '../role-model-fallback';

describe('unattendedOriginOf — 작업 행의 무인 출처(233)', () => {
    it('schedule·trigger 만 출처, NULL·알 수 없는 값은 사람이 만든 작업(undefined)', () => {
        expect(unattendedOriginOf('schedule')).toBe('schedule');
        expect(unattendedOriginOf('trigger')).toBe('trigger');
        for (const v of [null, undefined, '', 'cron', 1]) expect(unattendedOriginOf(v)).toBeUndefined();
    });
    it('출처 목록이 마이그레이션 233 의 CHECK 와 같다', () => {
        const sql = readFileSync(resolve(__dirname, '../../../../../db/migrations/233_agent_task_unattended_origin.sql'), 'utf8');
        const allowed = /CHECK \(unattended_origin IN \(([^)]*)\)\)/.exec(sql)?.[1].split(',').map((s) => s.trim().replace(/'/g, ''));
        expect(allowed).toEqual([...AGENT_TASK_UNATTENDED_ORIGINS]);
    });
});

describe('resolveRoleModelFallbackMode', () => {
    it('사용자가 고르지 않았으면 관리자 기본값, 그것도 없거나 모르는 값이면 ask', () => {
        expect(resolveRoleModelFallbackMode({ unattended: false, systemDefault: 'auto' })).toBe('auto');
        expect(resolveRoleModelFallbackMode({ unattended: false })).toBe('ask');
        expect(resolveRoleModelFallbackMode({ unattended: false, systemDefault: 'sometimes' })).toBe('ask');
    });

    it('사용자 설정이 관리자 기본값보다 앞선다 — 모르는 값은 무시', () => {
        expect(resolveRoleModelFallbackMode({ unattended: false, user: 'never', systemDefault: 'auto' })).toBe('never');
        expect(resolveRoleModelFallbackMode({ unattended: false, user: 'auto', systemDefault: 'ask' })).toBe('auto');
        expect(resolveRoleModelFallbackMode({ unattended: false, user: 42, systemDefault: 'never' })).toBe('never');
    });

    it.each([
        ['auto', 'ask', 'ask'], ['auto', 'never', 'never'], ['ask', 'never', 'never'],
        ['never', 'auto', 'never'], ['ask', 'auto', 'ask'], ['never', 'ask', 'never'],
    ] as const)('조직 하한은 더 엄격한 쪽으로만 — 사용자 %s · 하한 %s → %s', (user, orgMin, expected) => {
        expect(resolveRoleModelFallbackMode({ unattended: false, user, orgMin })).toBe(expected);
    });

    it('예약·트리거(무인)는 설정·하한과 무관하게 auto — 답할 사람이 없다', () => {
        expect(resolveRoleModelFallbackMode({ unattended: true, user: 'never', systemDefault: 'never', orgMin: 'never' })).toBe('auto');
    });
});

describe('modelSwitchChoicesFor — 질문 상한', () => {
    it('상한 전에는 네 가지, 마지막 질문에는 다시 시도가 빠진다', () => {
        expect(modelSwitchChoicesFor(0, 3)).toEqual(['local_once', 'local_always', 'retry', 'abort']);
        expect(modelSwitchChoicesFor(1, 3)).toEqual(['local_once', 'local_always', 'retry', 'abort']);
        expect(modelSwitchChoicesFor(2, 3)).toEqual(['local_once', 'local_always', 'abort']);
        expect(modelSwitchChoicesFor(0, 1)).toEqual(['local_once', 'local_always', 'abort']);
    });
});
