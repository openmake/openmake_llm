/**
 * 실행 확인 창(코어의 비우회 관문 — 셸 명령, 샌드박스 없이 띄우는 개발 도구, 웹사이트에 파일 올리기) — 대화형이면 y/a/n(a 는 일괄 승인을 받는 환경에서만), 비대화형(TTY 아님)이면 자동
 * 거부(fail-safe). index.ts 에서 분리.
 */
import type { ConfirmFn } from './bridge';
import { execConfirmAnswer, execConfirmChoices } from './cli-common';
import type { OpenDialog } from './tty';
import { visibleLine, visibleNumbered } from './visible';

/** 먼저 보이는 명령 글자 수 — 넘으면 전체 보기(v)를 안내한다. */
const CONFIRM_PREVIEW_CHARS = 800;

/** 확인 창 제목 — 코어가 알려 주는 종류로만 정한다(본문은 서버가 정할 수 있는 글이다). 모르는 종류는 셸 명령으로 본다. */
const CONFIRM_TITLE: Readonly<Record<string, string>> = {
    exec: '에이전트가 셸 명령을 실행하려 합니다',
    tool: '에이전트가 개발 도구를 실행하려 합니다',
    upload: '에이전트가 이 PC 의 파일을 웹사이트에 올리려 합니다',
};

/**
 * 이 PC 에서 허용한 것을 가두지 못할 때 제목 바로 아래에 보이는 줄 — 코어가 알려 줄 때만(confined=false). 막을 수 없는 것을 막는 것처럼 보이지 않게,
 * 허용하면 무엇을 읽을 수 있는지 그대로 적는다.
 */
export function unconfinedNotice(platform: NodeJS.Platform = process.platform, optedOut: boolean = process.env.OMK_BRIDGE_SANDBOX === '0'): string {
    const how = optedOut ? ' OMK_BRIDGE_SANDBOX=0 을 지우면 다시 가둡니다.' : platform === 'linux' ? ' bubblewrap(bwrap)이 설치돼 있고 사용자 네임스페이스가 허용된 PC 면 가둡니다(README).' : '';
    return `  \x1b[31m격리 없이 실행됩니다\x1b[0m — 허용하면 내 권한 그대로 돌아 로그인 토큰·대화 기록·SSH 키도 읽을 수 있습니다.${how}`;
}

/** 한 줄이면 그대로, 여러 줄이면 줄 수를 알리고 줄마다 번호를 붙인다. `lines` 는 명령 전체의 줄 수(`shown` 은 앞부분만일 수 있다). */
function visibleCommand(shown: string, lines: number, label: string): string {
    return lines <= 1 ? visibleLine(shown) : `${label} (${lines}줄):\n${visibleNumbered(shown, lines)}`;
}

/** 허용한 명령을 코어가 실행하지 않았다(기다리는 동안 만료·취소) — 확인 창 아래에 이어 찍는 줄. `error` 는 코어의 응답 글 그대로다. */
export function execAbandonedLine(error: string): string {
    return `  \x1b[33m${error}\x1b[0m`;
}

export function execConfirm(open: OpenDialog): ConfirmFn {
    return (command, taskId, folderRoot, kind = 'exec', confined = true) => open(async (term) => {
        if (!term.interactive) return 'no';
        // 긴 명령은 앞부분만 보이되 잘렸음을 알리고, 전문을 본 뒤 정하게 한다 — 뒤쪽을 못 본 채 허용하지 않게.
        // 원문을 자른 뒤 보이는 꼴로 바꾼다. 바꾼 뒤에 자르면 `\x1b` 한가운데서 끊겨 다른 글자로 보이고, 안내하는 글자 수가 실행되는
        // 명령의 것이 아니게 된다. 바꾼 글은 원문보다 짧아지지 않으므로 잘림 안내 없이 빠지는 글자는 없다.
        const cut = command.length > CONFIRM_PREVIEW_CHARS;
        const lines = command.split('\n').length;
        const label = kind === 'exec' ? '여러 줄 명령' : '내용';
        const shown = cut
            ? `${visibleCommand(command.slice(0, CONFIRM_PREVIEW_CHARS), lines, label)}\n  \x1b[33m… 전체 ${command.length}자 중 ${CONFIRM_PREVIEW_CHARS}자만 표시 (v=전체 보기)\x1b[0m`
            : visibleCommand(command, lines, label);
        term.say(`\n\x1b[33m⚠ ${CONFIRM_TITLE[kind] ?? CONFIRM_TITLE.exec}\x1b[0m (폴더: ${visibleLine(folderRoot)})${confined ? '' : `\n${unconfinedNotice()}`}\n  ${shown}`);
        const { line: opt, allowAll } = execConfirmChoices(taskId, cut);
        for (;;) {
            const ans = (await term.ask(`  ${opt}: `))?.toLowerCase();
            if (ans === undefined) return 'no'; // 입력이 끝났다 — 답할 사람이 없다.
            if (ans === 'v' && cut) { term.say(`\n${visibleCommand(command, lines, label)}\n`); continue; }
            return execConfirmAnswer(ans, allowAll);
        }
    });
}
