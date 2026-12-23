/**
 * worktree diff 에서 자격증명 파일의 **내용**을 뺀다 — 2026-12-23 보안 점검 B-5.
 *
 * 변경분은 서버로 가서 저장되고 화면에 보인다. read·code_nav 가 막는 파일이라도 에이전트가 고치거나(추적 파일) 새로 만들면(`add -N`)
 * 내용이 그대로 실렸다. 바뀐 파일 이름을 먼저 뽑아, 자격증명 이름은 본문 diff 에서 빼고 "내용 생략"만 적은 머리를 붙인다.
 */
import * as path from 'path';
import { DIFF_SECRET_OMITTED_LINE } from './constants';
import { isReadRestricted } from './code-nav';

/**
 * PURE: `git diff --name-status -z` 출력 → 내용을 뺄 경로(레포 맨 위 기준). 항목은 `상태\0경로\0`, 이름 바꾸기·복사(R·C)는
 * `상태\0옛 경로\0새 경로\0`. 이름 바꾸기는 한쪽만 자격증명이어도 둘 다 뺀다 — 한쪽만 빼면 남은 쪽이 전체 내용의 추가·삭제로 나온다.
 */
export function secretDiffPaths(nameStatus: string): string[] {
    const t = nameStatus.split('\0');
    const out = new Set<string>();
    for (let i = 0; i + 1 < t.length;) {
        const n = /^[RC]/.test(t[i]) ? 2 : 1;
        const paths = t.slice(i + 1, i + 1 + n);
        if (paths.some((p) => isReadRestricted(path.posix.basename(p)))) for (const p of paths) out.add(p);
        i += 1 + n;
    }
    return [...out];
}

/** 그 경로들을 뺀 pathspec — 글롭으로 읽히지 않게 글자 그대로(literal), 레포 맨 위 기준(top). 뺄 것이 없으면 빈 목록. */
export function excludePathspec(paths: readonly string[]): string[] {
    return paths.length === 0 ? [] : ['--', ':(top)', ...paths.map((p) => `:(top,exclude,literal)${p}`)];
}

/** 뺀 파일의 diff 머리 — 화면(diff-view)은 `diff --git a/… b/…` 로 파일을 나누고 본문이 한 줄 이상이어야 보인다. 이름의 줄바꿈은 이스케이프한다. */
export function omittedSections(paths: readonly string[]): string {
    const shown = (p: string): string => p.replace(/[\x00-\x1f\x7f]/g, (c) => JSON.stringify(c).slice(1, -1));
    return paths.map((p) => `diff --git a/${shown(p)} b/${shown(p)}\n${DIFF_SECRET_OMITTED_LINE}\n`).join('');
}
