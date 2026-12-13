/**
 * @module lib/constants/folder-colors
 * @description 대화 폴더 색(227) — 서버가 주는 색 이름을 디자인 토큰(라이트 · 다크를 함께 따르는 모델 팔레트)으로 그린다.
 * 이름 목록은 `@openmake/config` CONVERSATION_FOLDER_COLORS 하나다 — 여기에는 이름 → Tailwind 클래스만 둔다(16진수 없음).
 * 시안 v2 폴더 점(`.x-folder-c`)의 세 색(파랑 · 초록 · 주황)은 다크 accent · success · warn 과 같은 값이라 같은 계열 토큰을 쓴다.
 */
import { CONVERSATION_FOLDER_COLORS, isConversationFolderColor, type ConversationFolderColor } from "@openmake/config";

/** 색 이름 → 바탕 클래스(Tailwind 가 소스에서 찾을 수 있게 글자 그대로) */
export const FOLDER_COLOR_CLASS: Record<ConversationFolderColor, string> = {
  blue: "bg-m-default",
  green: "bg-m-fast",
  amber: "bg-m-think",
  purple: "bg-m-pro",
  teal: "bg-m-code",
  pink: "bg-m-vision",
  gray: "bg-m-auto",
};

/** 색 고르기에 보이는 순서 — 서버 목록 순서 그대로 */
export const FOLDER_COLOR_CHOICES: readonly ConversationFolderColor[] = CONVERSATION_FOLDER_COLORS;

/** 폴더의 색 — 모르는 이름(새 서버가 더한 색 등)이거나 없으면 null(폴더 아이콘으로 그린다) */
export function folderColorOf(folder: { color?: string | null } | null | undefined): ConversationFolderColor | null {
  const color = folder?.color;
  return isConversationFolderColor(color) ? color : null;
}
