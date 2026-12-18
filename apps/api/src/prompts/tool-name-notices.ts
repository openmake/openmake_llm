/**
 * 도구 이름 안내 문구 — 서버는 맞고 도구 이름만 틀렸을 때 그 서버의 도구 이름을 알려 준다(2026-12-19).
 *
 * 모델에게 돌아가는 도구 결과 문구다(화면 로케일 문자열이 아니다). 결과가 not_found 로 분류되도록
 * "찾을 수 없습니다" 를 담는다(tool-error-classifier — 서킷이 세지 않는 분류).
 * 목록만 알려 주고 이름을 대신 고르지 않는다(없는 도구 이름은 후보만 안내 — 자동 치환 금지).
 *
 * @module prompts/tool-name-notices
 */

/** 이름 목록을 상한까지 잇고, 넘치면 "외 N개" 를 붙인다. */
function listNames(names: readonly string[], max: number): string {
    const shown = names.slice(0, Math.max(0, max));
    const rest = names.length - shown.length;
    return `${shown.join(', ')}${rest > 0 ? ` 외 ${rest}개` : ''}`;
}

/**
 * `서버::도구` 로 직접 부른 이름이 없을 때 not-found 메시지 끝에 붙이는 줄.
 * @param server 모델이 적은 서버 이름(목록의 서버와 같은 서버)
 * @param toolNames 그 서버의 도구 원본 이름
 * @param max 알려 줄 이름 수 상한(config/tool-name-suggest maxServerToolsListed)
 */
export function serverToolListNote(server: string, toolNames: readonly string[], max: number): string {
    return `'${server}' 서버의 도구(${toolNames.length}개): ${listNames(toolNames, max)}. `
        + `\`${server}::<도구>\` 형식으로 이 목록에 있는 이름 그대로 다시 호출하세요(목록에 없는 이름을 지어내지 마세요).`;
}

/**
 * 서버를 따로 지목해 도구를 부르는 형태(서버·도구 인자)에서 그 서버에 없는 도구를 불렀을 때의 결과 문구.
 * @param server 서버 표시 이름
 * @param tool 모델이 부른 도구 이름
 * @param toolNames 그 서버의 도구 원본 이름
 * @param max 알려 줄 이름 수 상한
 */
export function serverToolNotFoundMessage(server: string, tool: string, toolNames: readonly string[], max: number): string {
    return `'${server}' 서버에서 '${tool}' 도구를 찾을 수 없습니다. 이 서버의 도구(${toolNames.length}개): ${listNames(toolNames, max)}. `
        + '이 목록에 있는 이름 그대로 다시 호출하세요(목록에 없는 이름을 지어내지 마세요).';
}
