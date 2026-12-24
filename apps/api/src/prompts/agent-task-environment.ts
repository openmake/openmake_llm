/**
 * 서버 샌드박스의 환경 안내 문구 — 설치 목록, 파일 산출물의 전달 방식. agent-task-prompt 의 작업환경 안내에 끼운다.
 *
 * @module prompts/agent-task-environment
 */

/**
 * 네트워크·쓰기 가능한 곳과 설치 목록. 네트워크 문구는 설정값이 아니라 실제로 뜨는 컨테이너를 따른다 — TASK_SANDBOX_NETWORK 가 무엇이든
 * buildRunArgs 는 `--network none` 으로 띄운다(sandbox-environment.test 가 둘을 함께 지킨다). 목록은 이미지가 빌드 때 스스로 적은 것(infra/task-runtime/inventory.py)이라 Dockerfile 과 어긋나지 않는다 —
 * 옛 이미지라 목록이 없으면 앞 줄만 낸다. 도구를 찾고 설치를 시도하는 데 여러 턴을 쓰고 실패한 작업이 있었다(2026-12-24).
 */
export function getSandboxInventoryLines(inventory?: string): string[] {
    return [
        '- bash·python 에는 네트워크가 없습니다 — pip·npm·apt 설치와 HTTP 요청은 반드시 실패하니 시도하지 마세요. 쓸 수 있는 곳은 /workspace 와 /tmp 뿐입니다(홈 폴더도 읽기 전용).',
        ...(inventory ? [
            '- 설치된 도구는 아래와 같습니다(이 이미지에서 직접 읽은 목록). 있는지 찾아보는 데 턴을 쓰지 말고, "없음" 인 것은 있는 것으로 대신하세요:',
            ...inventory.split('\n').map((line) => `  ${line}`),
        ] : []),
    ];
}

/** 파일이 결과물인 작업의 최종 답변 — 만든 스크립트를 산출물로 내면 검증기가 그것을 검사하고, 사용자는 파일 안내를 받지 못한다 */
export const FILE_DELIVERABLE_LINES: readonly string[] = [
    '- 목표가 파일(.pptx·.xlsx·.docx·.pdf·이미지 등)이면 /workspace 에 저장한 그 파일이 산출물입니다 — 최종 답변에는 파일 이름, 담긴 내용, 확인한 것과 확인하지 못한 것을 적으세요.',
    '  파일을 만드는 데 쓴 스크립트는 <artifact> 로 싣지 마세요(목표가 코드를 달라고 했을 때만 싣습니다).',
];

/** 코드 산출물 검사 실패 — 작업 공간에 결과 파일이 있으면(files) 코드 전문이 아니라 파일 안내로 마치게 한다 */
export function getAgentTaskVerifyFailedNudge(report: string, files: readonly string[] = []): string {
    const failed = ['작성한 코드 산출물을 검사했더니 오류가 났습니다:', '', report, ''];
    if (files.length === 0) {
        return [
            ...failed,
            '위 오류를 수정한 완전한 코드 산출물 전문을 다시 <artifact> 태그로 감싸 작성하세요.',
            '오류 설명이 아니라 수정된 코드 자체를 작성해야 합니다.',
        ].join('\n');
    }
    return [
        ...failed,
        `작업 공간에는 결과 파일이 있습니다: ${files.join(', ')}`,
        '목표가 이 파일이고 코드는 그것을 만든 수단이면, 코드를 다시 싣지 마세요. 파일이 온전한지 확인하고(필요하면 고치고) 최종 답변에 파일 이름, 담긴 내용, 확인한 것과 확인하지 못한 것을 적으세요.',
        '목표가 코드 자체를 달라는 것이었을 때만, 오류를 고친 코드 전문을 <artifact> 태그로 다시 제출하세요.',
    ].join('\n');
}
