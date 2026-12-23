/**
 * 리소스 권한 판정 포트 — add-on 이 `security/authorize` 를 직접 import 하지 않고 소유자·관리자 판정을 묻는 문.
 * 판정 규칙은 Base 한곳(`config/resource-policy.ts`)에 있고 add-on 은 결과만 쓴다.
 *
 * `request-auth.ts` 와 나눈 이유: 그쪽은 사용자 관리·인증 미들웨어까지 불러와 저장 계층(`data/`)이 쓰기에 무겁다.
 *
 * @module runtime-ports/resource-access
 */
export { canAccess } from '../security/authorize';
