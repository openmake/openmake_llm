/**
 * 대화 폴더 색(227) — 정해진 이름 목록. 서버(Zod enum · 저장 검증)와 웹(색 고르기 · 디자인 토큰 매핑)이 같은 목록을 쓴다.
 * 16진수 등 자유 입력은 받지 않는다 — 실제 색은 웹이 이름을 디자인 토큰(라이트 · 다크)으로 그린다(apps/web lib/constants/folder-colors).
 * 이름을 더하면 웹 토큰 매핑 · 다섯 언어 색 이름(`folderColors.*`)도 함께 더한다. 빼면 저장된 옛 값은 서버가 색 없음으로 내려 준다.
 */
export const CONVERSATION_FOLDER_COLORS = ["blue", "green", "amber", "purple", "teal", "pink", "gray"] as const;

export type ConversationFolderColor = (typeof CONVERSATION_FOLDER_COLORS)[number];

/** 목록에 있는 색 이름인가 — 모르는 값(옛 이름 · 손으로 넣은 값)은 false */
export function isConversationFolderColor(value: unknown): value is ConversationFolderColor {
  return typeof value === "string" && (CONVERSATION_FOLDER_COLORS as readonly string[]).includes(value);
}
