/**
 * 메시지 이미지 고아 스윕의 판정(decideSessionImageDirSweep) — 살아 있는 행이 가리키는 파일은 어떤 입력에서도 지우지 않는다.
 *
 * 살아 있는 행이 가리키는 파일 = `<세션 행의 user_id>/<세션 id>/<행 images 의 file>`(라우트·복제가 쓰는 위치).
 * 계정 삭제(deleteUser)·대화 삭제 함수를 거치지 않은 삭제가 남긴 디렉토리·파일만 지우는지 경우별로 고정하고,
 * 마지막에 입력 조합 전체를 돌려 불변식(가리키는 파일 ∩ 지울 파일 = ∅, 소유자가 같은 세션 디렉토리는 통째로 지우지 않음)을 확인한다.
 */
import { decideSessionImageDirSweep, type SessionImageDirSweepDecision } from '../message-image-refs';

const NOW = 1_700_000_000_000;
const CUTOFF = NOW - 3_600_000;
const OLD = CUTOFF - 1;
const FRESH = CUTOFF + 1;
const f = (c: string, ext = 'png') => `${c.repeat(32)}.${ext}`;
const A = f('a');
const B = f('b');
const C = f('c', 'jpg');

function decide(over: Partial<Parameters<typeof decideSessionImageDirSweep>[0]>): SessionImageDirSweepDecision {
    return decideSessionImageDirSweep({
        dirOwnerUserId: 'u1',
        dirMtimeMs: OLD,
        cutoffMs: CUTOFF,
        sessionOwner: 'u1',
        referenced: new Set<string>(),
        staleFiles: [],
        ...over,
    });
}

describe('decideSessionImageDirSweep — 살아 있는 세션(소유자 같음)', () => {
    it('행이 가리키는 파일은 오래돼도 남기고, 가리키지 않는 오래된 파일만 지운다(메시지 행 직접 삭제 뒤)', () => {
        expect(decide({ referenced: new Set([A]), staleFiles: [A, B] })).toEqual({ kind: 'remove-files', files: [B] });
    });

    it('모두 가리키면 아무것도 지우지 않는다', () => {
        expect(decide({ referenced: new Set([A, B]), staleFiles: [A, B] })).toEqual({ kind: 'keep' });
    });

    it('디렉토리째 지우지 않는다 — 행이 하나도 이미지를 가리키지 않아도(모든 이미지 메시지 삭제 뒤) 파일만 지운다', () => {
        expect(decide({ referenced: new Set(), staleFiles: [A, C], dirMtimeMs: OLD })).toEqual({ kind: 'remove-files', files: [A, C] });
    });

    it('저장 파일 이름 형식이 아닌 항목은 지울 목록에 넣지 않는다', () => {
        expect(decide({ staleFiles: ['../escape.png', 'notes.txt', `${'A'.repeat(32)}.png`, B] })).toEqual({ kind: 'remove-files', files: [B] });
    });

    it('유예 안의 파일은 호출자가 staleFiles 에서 뺀다 — 없으면 남긴다', () => {
        expect(decide({ staleFiles: [], dirMtimeMs: FRESH })).toEqual({ kind: 'keep' });
    });
});

describe('decideSessionImageDirSweep — 어느 행의 위치도 아닌 디렉토리', () => {
    it('세션 행이 없으면(사용자·세션 행 직접 삭제 — 메시지도 CASCADE) 오래된 디렉토리를 지운다', () => {
        expect(decide({ sessionOwner: undefined, staleFiles: [A] })).toEqual({ kind: 'remove-dir' });
    });

    it('세션 행이 없어도 유예 안에 손댄 디렉토리(커밋 전 복제·막 만든 디렉토리)는 남긴다', () => {
        expect(decide({ sessionOwner: undefined, dirMtimeMs: FRESH })).toEqual({ kind: 'keep' });
    });

    it('소유자가 다른 세션의 디렉토리는 지운다 — 그 세션 행은 자기 소유자 디렉토리를 가리킨다', () => {
        expect(decide({ sessionOwner: 'u2', referenced: new Set([A]), staleFiles: [A] })).toEqual({ kind: 'remove-dir' });
    });

    it('소유자 없는 세션(null)의 디렉토리도 어느 행의 위치가 아니다(라우트가 읽을 위치가 없다)', () => {
        expect(decide({ sessionOwner: null })).toEqual({ kind: 'remove-dir' });
    });
});

describe('decideSessionImageDirSweep — 불변식(입력 조합 전체)', () => {
    const owners: Array<string | null | undefined> = ['u1', 'u2', null, undefined];
    const fileSets = [[], [A], [A, B], [A, B, C]];
    const mtimes = [OLD, FRESH];

    it('소유자가 같은 세션: 가리키는 파일·형식이 아닌 이름은 지울 목록에 없고, 디렉토리째 지우지 않는다', () => {
        let cases = 0;
        for (const referenced of fileSets) {
            for (const stale of fileSets) {
                for (const dirMtimeMs of mtimes) {
                    const staleFiles = [...stale, 'junk.txt'];
                    const d = decide({ sessionOwner: 'u1', referenced: new Set(referenced), staleFiles, dirMtimeMs });
                    expect(d.kind).not.toBe('remove-dir');
                    const removed = d.kind === 'remove-files' ? d.files : [];
                    for (const r of referenced) expect(removed).not.toContain(r);
                    expect(removed).not.toContain('junk.txt');
                    // 가리키지 않는 오래된 저장 파일은 빠짐없이 지운다(남는 고아가 없다)
                    expect([...removed].sort()).toEqual(stale.filter((x) => !referenced.includes(x)).sort());
                    cases += 1;
                }
            }
        }
        expect(cases).toBe(fileSets.length * fileSets.length * mtimes.length);
    });

    it('디렉토리째 지우는 것은 세션 행이 없거나 소유자가 다를 때, 그리고 디렉토리가 유예 밖일 때뿐이다', () => {
        for (const sessionOwner of owners) {
            for (const dirMtimeMs of mtimes) {
                for (const referenced of fileSets) {
                    const d = decide({ sessionOwner, dirMtimeMs, referenced: new Set(referenced), staleFiles: referenced });
                    const notThisOwnersRow = sessionOwner !== 'u1';
                    expect(d.kind === 'remove-dir').toBe(notThisOwnersRow && dirMtimeMs < CUTOFF);
                    if (notThisOwnersRow) expect(d.kind).not.toBe('remove-files');
                }
            }
        }
    });
});
