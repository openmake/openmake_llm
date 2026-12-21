/**
 * 서버별 산출물 안내 문구 — 프롬프트 파일(인라인 금지).
 *
 * 키 = 서버 이름(별칭 규칙으로 맞춘다 — 확장 번들의 `<확장명>-<키>`·충돌 접미도 같은 서버로 본다), 값 = 언어별 글(ko 외는 en).
 * 그 서버를 이 턴에 부를 수 있을 때만 사용자별 조각으로 싣는다(`server-guides`). 종전에는 Base 산출물 안내(정적 블록)에
 * 고정으로 실려, 그 서버가 없는 사용자의 산출물 턴에서도 모델이 없는 서버를 조회했다(2026-12-21 앞 묶음 실측).
 *
 * 글은 종전 산출물 안내의 문장을 **글자 그대로** 옮겼다(채팅 전용 저장 규칙 포함). 문구를 고쳐 가며 맞추지 않는다 —
 * 로컬 모델은 안내문을 바꾸면 더 나빠진 선례가 있다(15~46%). 좌우하는 것은 싣는 때다.
 *
 * @module addons/mcp-runtime/server-guides-prompt
 */
export interface ServerGuideText {
    ko: string;
    en: string;
}

export const SERVER_ARTIFACT_GUIDES: Readonly<Record<string, ServerGuideText>> = {
    'open-design': {
        ko: '**open-design:: 도구가 있으면** HTML 작성 전에 `open-design::get_artifact`·`list_projects` 로 기존 디자인 토큰을 조회해 맞추세요. 완성본은 응답 아티팩트로 내고, 워크스페이스 저장(`open-design::create_artifact`·`write_file`)은 사용자가 명시적으로 요청할 때만 하세요.',
        en: '**If open-design:: tools are available**, call `open-design::get_artifact` / `list_projects` before writing HTML and match the existing design tokens. Deliver the finished design as a response artifact; save to the workspace (`open-design::create_artifact` / `write_file`) only when the user explicitly asks.',
    },
};
