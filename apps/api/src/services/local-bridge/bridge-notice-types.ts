/**
 * bridge_notice 와이어 타입 — 서버→디바이스 단방향 알림(registry.ts 의 notify 가 싣는 꼴).
 * registry.ts 가 그대로 re-export 하므로 종전 import 경로('./registry')도 그대로 쓴다.
 *
 * @module services/local-bridge/bridge-notice-types
 */

/**
 * 서버→디바이스 단방향 알림 종류 — 디바이스 코어 NOTICE_KINDS 와 1:1.
 * approval_pending: 로컬 실행 작업이 도구 승인·ask_human 응답을 기다리며 멈췄다(컴패니언이 네이티브 알림).
 */
export type BridgeNoticeKind = 'approval_pending';

/**
 * approval_pending 이 질문(사람의 답)을 기다릴 때 무엇을 묻는지 — 디바이스 코어 NOTICE_QUESTION_KINDS 와 1:1(2026-12-20, 추가 전용).
 * model_switch: 역할 모델 전환 질문 · ask: 그 밖의 질문(ask_human·외부 MCP 서버의 입력 요청).
 * 디바이스는 이 값으로 "답을 기다린다"는 글을 자기 언어로 만든다. 이 필드를 모르는 구 디바이스는 무시하고 toolName 으로 종전 글을 만든다.
 */
export type BridgeNoticeQuestion = 'model_switch' | 'ask';

/** 질문형 승인 대기에 더 싣는 정보 — questionExcerpt 는 질문 앞부분(서버가 접고 가리고 자른 글, 웹·iOS 푸시와 같은 글). 싣지 않는 질문도 있다. */
export interface BridgeNoticeQuestionInfo {
    question: BridgeNoticeQuestion;
    questionExcerpt?: string;
}

export interface BridgeNoticePayload {
    notice: BridgeNoticeKind;
    taskId: string;
    /** 표시 전용 — 디바이스가 제어문자·길이를 다시 정리한다. 질문이어도 싣는다(구 디바이스는 이것만 읽는다). */
    toolName: string;
    /** 질문형일 때만 — BridgeNoticeQuestionInfo. */
    question?: BridgeNoticeQuestion;
    questionExcerpt?: string;
}
