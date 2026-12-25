/**
 * 모델 배정 UI 상수 — 역할·기능을 합친 슬롯 단위 배정 화면(사용자 설정·관리자 전역 공용).
 * 서버 계약은 packages/shared-types/src/model-assignments.ts, 슬롯 정의는 apps/api/src/config/model-slots.ts.
 */
import type { ModelSlotGroup } from "@openmake/shared-types";

/** 배정 미지정 select 값 — 전역/기본값으로 자동 해석됨 */
export const DEFAULT_VALUE = "";

/** 임베딩 슬롯 id — 코드 기본값이 없어(개인 → 전역만) 빈 선택·초기화 문구를 scope 별로 다르게 보인다 */
export const EMBED_SLOT_ID = "text.embed";

/** 임베딩이 도구 목록을 채우는 동안 진행을 다시 읽는 간격(ms) */
export const EMBED_FILL_REFRESH_MS = 15_000;

/** 외부 키 등록 카드의 요소 id — 설정의 '모델' 탭에 있다 */
export const EXTERNAL_KEYS_ID = "external-keys";
export const EXTERNAL_KEYS_HREF = `/settings?tab=model#${EXTERNAL_KEYS_ID}`;

/** 그룹 렌더 순서(서버 slots 는 이미 화면 순서지만 그룹 묶음 순서는 이 배열로 고정) */
export const GROUP_ORDER: readonly ModelSlotGroup[] = ["agents", "quality", "multimodal"];

/** 배정 params 값 1개의 최대 길이 — 백엔드 PARAM_VALUE_MAX_CHARS 와 동일하게 유지 */
export const PARAM_VALUE_MAX_CHARS = 64;

/** 드롭다운 최소 폭 — 다른 설정 select 와 맞춘다 */
export const SELECT_MIN_WIDTH_CLASS = "min-w-52";

/** 다른 화면이 특정 슬롯으로 이끌 때 쓰는 `#` 이름 — 임베딩이면 `slot-text.embed` */
export const slotAnchorId = (slotId: string): string => `slot-${slotId}`;
/** 그 슬롯에서 모델을 고르는 칸 — 이끌려 온 사람의 초점을 여기로 옮긴다 */
export const slotControlId = (slotId: string): string => `${slotAnchorId(slotId)}-model`;

/** 로컬 모델 fullId 접두어 — 외부 모델과 달리 저장 전에 실제 호출로 확인하지 않는다 */
export const LOCAL_MODEL_PREFIX = "local-llm:";
