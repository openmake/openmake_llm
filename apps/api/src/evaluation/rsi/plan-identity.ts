/**
 * 두 계획이 같은가 — 실행기(봉인을 열 때)와 관리자 화면이 같은 셈을 쓴다. 케이스를 여는 모듈에 닿지 않으므로 서버도 부를 수 있다. PURE.
 *
 * @module evaluation/rsi/plan-identity
 */
import { isDeepStrictEqual } from 'util';

/** 견줄 부분 — 예산은 빼고, 저장된 것과 견줄 수 있게 JSON 에 남는 것만 본다. DB 의 jsonb 는 키의 차례를 지키지 않는다 */
const compared = (plan: object): unknown => JSON.parse(JSON.stringify({ ...plan, budgetTokens: undefined, groupBudgetTokens: undefined }));

/** 예산만 올려 다시 등록한 계획은 같은 계획으로 본다 */
export const isSamePlan = (a: object, b: object): boolean => isDeepStrictEqual(compared(a), compared(b));
