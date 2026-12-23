/**
 * 도구 자식의 확인 관문 — 샌드박스가 꺼진 기기(Linux·Windows, OMK_BRIDGE_SANDBOX=0 인 macOS)에서 폴더의 코드를 실행할 수 있는
 * 자식(lsp_diagnostics 의 tsc·python3, test_runner 의 python3)을 띄우기 전에 exec 와 같은 확인을 거친다(2026-12-23 보안 점검 B-1).
 *
 * macOS 는 이 자식을 도구 프로파일이 가둔다. 그 밖에는 가둘 것이 없어, 서버가 `write` 로 `node_modules/.bin/tsc` 를 바꾼 뒤
 * `lsp_diagnostics` 를 보내면 사용자 권한으로 임의 코드가 돌았다. 확인 창에는 **실제로 띄울 실행 파일과 인자**를 보인다 —
 * 부르는 쪽은 띄울 것을 모두 정한 뒤 한 번 묻고, 물은 그대로 띄운다.
 */
import type { BridgeResult } from './types';

/** 샌드박스 없이 띄울 자식 하나 — file 은 절대경로. */
export interface ToolCommand { file: string; args: readonly string[] }

/** 띄우기 직전의 관문 — 허용이면 돌아오고, 아니면 ToolRefusedError 를 던진다. 샌드박스가 켜져 있으면 넘기지 않는다(묻지 않는다). */
export type ToolGate = (commands: readonly ToolCommand[]) => Promise<void>;

/** 사용자가 거부했거나 그 사이 만료·취소됐다 — result 가 서버로 돌려줄 응답이다(exec 와 같은 글). */
export class ToolRefusedError extends Error {
    constructor(readonly result: BridgeResult) { super(result.error ?? ''); }
}

/** 따옴표 없이 보여도 한 인자로 읽히는 글자뿐인가. */
const PLAIN_ARG = /^[\p{L}\p{N}_@%+=:,./\\-]+$/u;

/** 확인 창에 보이는 인자 — 공백·따옴표·줄바꿈이 있으면 JSON 문자열로 감싼다(파일 이름의 줄바꿈이 다른 명령 줄로 보이지 않게). */
function shownArg(a: string): string {
    return PLAIN_ARG.test(a) ? a : JSON.stringify(a);
}

/** 업로드 확인 창의 글 — 어느 사이트에 어떤 파일을 올리는지(파일은 심링크를 푼 절대 경로, 보안 점검 B-6). */
export function uploadConfirmText(host: string | null, paths: readonly string[]): string {
    return [`# 이 파일을 웹사이트에 올립니다 — ${shownArg(host ?? '주소를 알 수 없는 페이지')}`, ...paths.map(shownArg)].join('\n');
}

/** 확인 창의 글 — 첫 줄은 무엇을 왜 띄우는지(`#` 로 시작), 이어서 자식마다 한 줄. */
export function toolConfirmText(title: string, commands: readonly ToolCommand[]): string {
    return [`# ${title}`, ...commands.map((c) => [c.file, ...c.args].map(shownArg).join(' '))].join('\n');
}
