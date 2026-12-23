/**
 * worktree diff 에서 자격증명 파일의 **내용**을 뺀다 — 2026-12-23 보안 점검 B-5, 12-24 F-4.
 *
 * 변경분은 서버로 가서 저장되고 화면에 보인다. read·code_nav 가 막는 파일이라도 에이전트가 고치거나(추적 파일) 새로 만들면(`add -N`)
 * 내용이 그대로 실렸다. 자격증명 이름은 본문을 빼고 "내용 생략"만 적은 머리를 붙인다.
 *
 * 이름 목록과 본문은 **git 한 번**의 출력(`--raw -p`)에서 나온다 — 두 번 부르면 그 사이 고친 파일이 본문에만 실린다. 출력은 바이트 그대로
 * (latin1) 견준다 — UTF-8 로 읽으면 깨진 바이트가 든 이름이 달라져 맞지 않는다. 목록의 이름과 맞지 않는 본문은 싣지 않는다(닫히는 쪽).
 */
import * as path from 'path';
import { DIFF_SECRET_OMITTED_LINE, GIT_DIFF_FIXED_ARGS } from './constants';
import { isReadRestricted } from './code-nav';

/** `redactDiff` 가 읽는 꼴로 내는 diff — 머리의 접두사와 색을 정하는 사용자 설정을 덮는다. */
export const worktreeDiffArgs = (base: string): string[] =>
    ['diff', ...GIT_DIFF_FIXED_ARGS, '--no-color', '--src-prefix=a/', '--dst-prefix=b/', '--raw', '-p', base];

const C_ESCAPES: Readonly<Record<string, string>> = { a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r' };
/** git 이 인용한 이름(`"…"`, C 방식) → 바이트(latin1). 인용하지 않은 이름은 그대로. */
const unquote = (t: string): string => (t.startsWith('"')
    ? t.slice(1, -1).replace(/\\([0-7]{3}|.)/g, (_m, e: string) => (e.length === 3 ? String.fromCharCode(parseInt(e, 8)) : C_ESCAPES[e] ?? e)) : t);
const utf8 = (latin1: string): string => Buffer.from(latin1, 'latin1').toString('utf8');
/** 본문 머리에 나오는 꼴 — 인용한 이름은 접두사까지 따옴표 안에 든다. */
const prefixed = (prefix: string, t: string): string => (t.startsWith('"') ? `"${prefix}${t.slice(1)}` : prefix + t);

/**
 * PURE: `worktreeDiffArgs` 출력 → 자격증명 내용을 뺀 diff. 이름 바꾸기는 한쪽만 자격증명이어도 둘 다 뺀다 — 한쪽만 빼면 남은 쪽이 전체
 * 내용의 추가·삭제로 나온다. 줄은 `\n` 으로만 나눈다(내용의 `\r` 뒤에 적은 가짜 머리에 속지 않게) — 본문의 내용 줄은 늘 ` `·`+`·`-` 로
 * 시작하고 이름의 줄바꿈은 git 이 늘 인용하므로, `\n` 바로 뒤의 `diff --git ` 은 git 이 쓴 머리뿐이다.
 */
export function redactDiff(out: Buffer): string {
    let rest = out.toString('latin1');
    const headers = new Map<string, boolean>(); // 본문 머리 → 뺄 것인가. 같은 머리가 여럿이면 하나만 걸려도 뺀다
    const secrets = new Set<string>();
    while (rest.startsWith(':')) { // `:모드 모드 해시 해시 상태\t이름[\t새 이름]`
        const end = rest.indexOf('\n');
        const names = rest.slice(0, end).split('\t').slice(1);
        const secret = names.some((n) => isReadRestricted(path.posix.basename(utf8(unquote(n)))));
        if (secret) for (const n of names) secrets.add(utf8(unquote(n)));
        const header = `diff --git ${prefixed('a/', names[0])} ${prefixed('b/', names[names.length - 1])}`;
        headers.set(header, secret || headers.get(header) === true);
        rest = rest.slice(end + 1);
    }
    const body = rest.replace(/^\n/, '').split(/(?<=\n)(?=diff --git |\* Unmerged path )/).map((section) => {
        if (section === '' || section.startsWith('* Unmerged path ')) return section; // 이름뿐이다
        const header = section.slice(0, section.indexOf('\n'));
        const secret = headers.get(header);
        if (secret === undefined) return `${header.startsWith('diff --git ') ? header : 'diff --git a/? b/?'}\n${Buffer.from(DIFF_SECRET_OMITTED_LINE).toString('latin1')}\n`;
        return secret ? '' : section;
    });
    return utf8(body.join('')) + omittedSections([...secrets]);
}

/** 뺀 파일의 diff 머리 — 화면(diff-view)은 `diff --git a/… b/…` 로 파일을 나누고 본문이 한 줄 이상이어야 보인다. 이름의 줄바꿈은 이스케이프한다. */
export function omittedSections(paths: readonly string[]): string {
    const shown = (p: string): string => p.replace(/[\x00-\x1f\x7f]/g, (c) => JSON.stringify(c).slice(1, -1));
    return paths.map((p) => `diff --git a/${shown(p)} b/${shown(p)}\n${DIFF_SECRET_OMITTED_LINE}\n`).join('');
}
