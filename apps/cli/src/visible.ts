/**
 * 서버·에이전트가 준 글의 표시. 그대로 찍으면 제어 문자로 앞 글자를 지우거나 순서를 뒤집어, 본 것과 실행되는 것이 달라질 수
 * 있다. 보이지 않는 글자를 보이는 꼴(`\x1b`·`\u{202e}`)로 바꾼다. **표시에만** 쓴다 — 실행하거나 서버에 보내는 값은 원문이다.
 * Rust 판(openmake_code `omk-bridge-host/src/visible.rs`)과 같은 규칙이다 — 같은 입력에 같은 글이 나온다
 * (`visibleDiff`·`visibleCount` 는 Rust 판에 없다).
 */

/**
 * 화면을 고치거나 보이지 않는 글자: C0·DEL·C1, 보이지 않는 붙임표, 폭 없는 글자·방향 표시, 줄·문단 나눔과 방향 바꿈, 폭 없는
 * 이음·방향 격리·폐기된 서식 문자, BOM, 꼬리표 글자. 탭도 넣는다 — 줄 끝의 탭은 커서를 마지막 칸에 묶어 다음 글자가 앞 글자를 덮는다.
 */
const HIDDEN = /[\u{0}-\u{1f}\u{7f}-\u{9f}\u{ad}\u{61c}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{206f}\u{feff}\u{e0000}-\u{e007f}]/gu;

const NAMED: Readonly<Record<string, string>> = { '\n': '\\n', '\r': '\\r', '\t': '\\t' };

function escape(c: string): string {
    const code = c.codePointAt(0) ?? 0;
    return NAMED[c] ?? (code < 0x80 ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u{${code.toString(16)}}`);
}

/** 서버가 준 숫자(횟수·번호·길이) — 형은 약속일 뿐이라 글이 올 수 있다. 정수로 읽히지 않으면 0 으로 찍는다. */
export function visibleCount(v: unknown): number {
    const n = typeof v === 'number' || typeof v === 'string' ? Number(v) : NaN;
    return Number.isSafeInteger(n) ? n : 0;
}

/** 한 줄이어야 하는 글(폴더·도구 이름·선택지) — 줄바꿈도 `\n` 으로 보인다. 선택지 하나가 둘로 보이지 않는다. */
export function visibleLine(s: string): string {
    return s.replace(HIDDEN, escape);
}

/** 줄바꿈이 뜻을 갖는 긴 글(결과·오류·게시 미리보기) — 줄바꿈만 그대로 둔다. */
export function visibleText(s: string): string {
    return s.split('\n').map(visibleLine).join('\n');
}

/** `show --diff` 의 변경분 — 탭도 그대로 둔다(탭으로 들여 쓰는 코드를 읽는다). 허용·거절을 정하는 자리에는 쓰지 않는다. */
export function visibleDiff(s: string): string {
    return s.split('\t').map(visibleText).join('\t');
}

/** 질문 글 — 둘째 줄부터 앞에 `│` 를 붙인다. 글 안에 CLI 의 안내 줄을 흉내 내도 구별되고, 빈 줄로 앞을 밀어내도 보인다. */
export function visibleQuestion(s: string): string {
    return s.split('\n').map(visibleLine).join('\n  │ ');
}

/** 여러 줄 명령의 줄마다 번호를 붙인 글(줄 앞 두 칸). 번호의 폭은 명령 전체의 줄 수 `lines` 에 맞춘다 — `shown` 은 앞부분만일 수 있다. */
export function visibleNumbered(shown: string, lines: number): string {
    const width = String(lines).length;
    return shown.split('\n').map((l, i) => `  ${String(i + 1).padStart(width)} │ ${visibleLine(l)}`).join('\n');
}
