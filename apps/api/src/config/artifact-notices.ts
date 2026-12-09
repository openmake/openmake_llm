/**
 * 아티팩트 저장 단계(chat/request-artifacts)가 답변 끝에 붙이는 안내 — 답변 언어가 ko 면 ko, 그 밖은 en.
 *
 * @module config/artifact-notices
 */

/**
 * 이번 답변이 새 `<artifact>` 없이 이미 있는 아티팩트의 `[[artifact:id]]` 표기만 냈을 때. 화면의 칩은 그 아티팩트의
 * 이전 버전이라, 답변 글이 "고쳤다" 고 해도 바뀐 것이 없다(2026-12-09 운영 라이브 — 고쳐 달라는 요청에 v1 칩만 다시 떴다).
 */
export const ARTIFACT_NOT_UPDATED_NOTICE = {
    ko: '⚠️ 이번 답변에서는 아티팩트가 새로 만들어지지 않았습니다. 위 아티팩트는 이전 버전입니다.',
    en: '⚠️ No new artifact was created in this answer — the artifact above is the previous version.',
} as const;

/** 답변 언어에 맞는 안내 */
export function artifactNotUpdatedNotice(language?: string): string {
    return language === 'ko' ? ARTIFACT_NOT_UPDATED_NOTICE.ko : ARTIFACT_NOT_UPDATED_NOTICE.en;
}

/** 저장 단계가 안내를 덧붙였나 — 스트리밍 화면엔 없으니 done 이 최종 본문으로 바꾼다(sockets/ws-chat-completion) */
export function artifactNoticeWasAppended(streamed: string, final: string): boolean {
    return Object.values(ARTIFACT_NOT_UPDATED_NOTICE).some((n) => final.endsWith(n) && !streamed.includes(n));
}
