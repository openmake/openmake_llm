/**
 * 에이전트 작업의 결과물로 보는 파일 확장자 — 코드 산출물 검사가 실패했을 때 "사용자가 받을 것은 이 파일" 인지 가리는 데 쓴다.
 * 코드·데이터 중간 파일(py·js·json·txt …)은 넣지 않는다.
 *
 * @module config/agent-task-result-files
 */
export const AGENT_TASK_RESULT_FILE_EXTS: readonly string[] = [
    'pptx', 'ppt', 'docx', 'doc', 'xlsx', 'xls', 'pdf', 'hwp', 'hwpx', 'odt', 'ods', 'odp', 'epub',
    'png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'mp3', 'wav', 'mp4', 'zip',
];
