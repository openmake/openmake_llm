/**
 * 관리자의 표시 — 계정 id 의 HMAC. 계정이 지워져도 "이 글을 만든 사람인가" 를 견줄 수 있게 id 대신 적는다. 표시에서 id 를 알아낼 수는 없다.
 *
 * 열쇠는 API 키의 것(API_KEY_PEPPER, 프로덕션 필수)을 함께 쓴다. 열쇠를 바꾸면 앞서 적은 표시와 맞지 않는다 —
 * 쓴 이의 계정이 남아 있는 동안은 id 로도 견주므로, 합친 글의 원본을 쓴 이만 알아보지 못한다.
 *
 * @module rsi/author-tag
 */
import { hashApiKey } from '../auth/api-key-utils';

export const authorTag = (userId: string): string => hashApiKey(`rsi-author:${userId}`);
