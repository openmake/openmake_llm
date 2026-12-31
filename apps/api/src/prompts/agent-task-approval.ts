/**
 * 승인(HITL) 결과를 모델에 알리는 문구 — 부모 턴·task 도구·서브에이전트가 같은 문구를 쓴다.
 *
 * @module prompts/agent-task-approval
 */

/**
 * 승인을 받지 못한 호출의 도구 결과.
 * - timeout(무응답): 사용자 부재 — 승인이 필요 없는 길로 마무리하게 한다.
 * - unattended(무인 실행): 승인할 사람이 없어 기다리지 않고 끝낸 것 — 사용자가 거절한 것이 아니라고 알린다.
 * - policy_floor(정책 none 의 바닥 호출, S1): 무승인 작업에서는 쓸 수 없는 도구라고 알린다.
 * - server_unread·server_ambiguous: 서버를 고를 수 없어 묻지 않은 오류다. 뒤의 것은 userReason 자리에 맞는 서버들의 정확한 이름이 온다.
 * - 그 밖(명시 거절·중단):사용자가 동의하지 않은 것이다. 사유가 있으면 그대로 전하고,
 *   같은 결과를 다른 경로로 얻으려 하지 말라고 한다("다른 방법을 시도"는 우회를 권하는 문구였다).
 */
export function getApprovalRejectedNotice(toolName: string, reason?: string, userReason?: string): string {
    if (reason === 'timeout') {
        return `Error: 승인 대기 시간이 초과되었습니다(무응답, ${toolName}). 사용자가 자리를 비운 것으로 보입니다 — 승인이 필요 없는 방법으로 진행하거나, 지금까지 확보한 결과로 최종 산출물을 작성하세요.`;
    }
    if (reason === 'unattended') {
        return `Error: 이 호출(${toolName})은 승인이 필요한데, 지금은 승인할 사람이 없는 무인 실행(예약)이라 기다리지 않고 실행하지 않았습니다. 같은 결과를 다른 경로(다른 도구·명령)로 얻으려 하지 말고, 승인이 필요 없는 범위에서 작업을 마무리한 뒤 하지 못한 일과 그 이유를 결과에 적으세요.`;
    }
    if (reason === 'server_unread') {
        return `Error: 서버 목록을 읽지 못해 어느 서버로 가는 호출인지 정할 수 없어 실행하지 않았습니다(${toolName}). 일시적인 오류이고 사용자가 거절한 것이 아닙니다 — 잠시 뒤 같은 인자로 다시 호출하세요.`;
    }
    if (reason === 'server_ambiguous') {
        return `Error: 서버 이름이 여러 서버에 맞아 어느 서버로 가는 호출인지 정할 수 없어 실행하지 않았습니다(${toolName}). 사용자가 거절한 것이 아닙니다 — 맞는 서버: ${userReason ?? ''}. 이 가운데 하나의 이름을 그대로 적어 다시 호출하세요.`;
    }
    if (reason === 'policy_floor') {
        return `Error: 도구 ${toolName} 은(는) 승인 정책 'none'(무승인) 작업에서는 쓸 수 없습니다 — 외부 MCP 도구·자격증명 파일·에이전트 지시 파일 쓰기는 사람의 승인이 필요한 호출입니다. 이 도구 없이 목표를 진행하거나, 그럴 수 없으면 terminate 로 사유를 남기세요.`;
    }
    const said = userReason?.trim() ? ` 사용자가 밝힌 사유: "${userReason.trim()}".` : '';
    return `Error: 사용자가 도구 실행을 승인하지 않았습니다 (${toolName}).${said} 사용자는 이 동작에 동의하지 않았습니다 — 같은 호출을 되풀이하거나 인자만 바꿔 다시 요청하지 말고, 같은 결과를 다른 경로(다른 도구·명령)로 얻으려 하지도 마세요. 이 동작 없이 할 수 있는 범위에서 이어가고, 더 진행할 수 없으면 지금까지의 결과로 마무리하세요.`;
}

/**
 * 사용자가 기기에서 브라우저 작업을 직접 중지한 호출의 결과 끝에 붙이는 안내 — 거절 안내와 같은 수준으로 재시도를 막는다.
 * 안내가 없으면 모델이 같은 주소·다른 액션으로 다시 호출해 승인 카드가 되풀이된다(재시도 카드).
 */
export function getBrowserUserStoppedNotice(): string {
    return '사용자가 이 브라우저 작업을 직접 중지했습니다 — 같은 호출을 다시 요청하거나 다른 경로(다른 액션·도구)로 같은 결과를 얻으려 하지 마세요. 지금까지의 결과로 마무리하고, 꼭 필요하면 ask_human 으로 사용자에게 물어보세요.';
}
