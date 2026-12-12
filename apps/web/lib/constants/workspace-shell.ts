/**
 * @module lib/constants/workspace-shell
 * @description 워크스페이스 셸(명령 팔레트 · 토스트) 상수 (No-Hardcoding L2). 시안 v2 기준.
 */

/** 팔레트 대화 본문 검색을 보내기까지 기다리는 시간(ms) — 대화 기록 화면의 본문 검색과 같다 */
export const PALETTE_SEARCH_DEBOUNCE_MS = 300;

/** 본문 검색을 서버에 묻는 최소 글자 수 — 대화 기록 화면과 같다(그보다 짧으면 최근 대화 제목에서만 찾는다) */
export const PALETTE_SEARCH_MIN_CHARS = 2;

/** 본문 검색 한 번에 받는 대화 수 */
export const PALETTE_SEARCH_LIMIT = 20;

/** 팔레트 "대화" 묶음에 보이는 수 — 검색어가 있을 때 */
export const PALETTE_CONVERSATION_LIMIT = 6;

/** 팔레트 "대화" 묶음 아래 폴더 결과 수 — 이름이 검색어와 맞는 것 */
export const PALETTE_FOLDER_LIMIT = 3;

/** 팔레트 "대화" 묶음에 보이는 수 — 검색어가 없을 때(최근 대화) */
export const PALETTE_RECENT_LIMIT = 5;

/** 한 번에 보이는 토스트 수 */
export const TOAST_MAX_VISIBLE = 3;

/** 되돌리기 단추가 있는 토스트가 떠 있는 시간(ms) — 그 밖의 알림은 Astryx 기본(5초) */
export const TOAST_ACTION_HIDE_MS = 8000;

/**
 * 토스트 아래 여백(px) — 시안 v2 `.x-toast{bottom:22px}`(assets/v2/app.css): 본문 열 아래 끝에서 토스트 아래 끝까지.
 * 아래에 붙은 요소(탭바·입력창)가 없을 때 쓴다 — 데스크톱의 설정·확장처럼 입력창이 없는 화면, 입력창이 가운데 뜬 새 대화 화면.
 */
export const TOAST_BOTTOM_GAP_PX = 22;

/**
 * 토스트와 그 아래 비켜 선 요소(탭바·아래 붙은 입력창) 사이(px) — 화면 폭과 상관없이 같은 간격.
 * 시안은 토스트를 입력창에 겹쳐 그렸지만 2026-12-12 사용자 결정("토스트는 입력창 위로 올려")으로 데스크톱도 입력창 위에 띄운다.
 */
export const TOAST_CLEARANCE_GAP_PX = 12;

/**
 * 비켜 설 요소가 "아래에 붙어 있다"고 보는 오차(px) — 요소 아래 끝이 바로 아래 층(화면 끝·탭바 위)에서 이만큼 안이면 붙은 것.
 * 새 대화 화면(데스크톱·태블릿)처럼 입력창이 세로 가운데 떠 있으면 붙은 것이 아니라 비켜 서지 않는다.
 */
export const TOAST_DOCK_SLACK_PX = 16;
