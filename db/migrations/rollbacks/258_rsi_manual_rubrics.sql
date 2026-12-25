-- Rollback 258 — 관리자가 직접 쓴 후보의 출처와 비평 결과가 사라진다.
--
-- 차례: ① 코드를 258 이전 판으로 되돌려 재시작한다 ② 이 파일을 돌린다.
--   거꾸로 하면 도는 코드가 없는 표를 읽어, 지침을 고르는 질의까지 실패한다.
-- 되돌린 코드는 직접 쓴 것을 근거를 잃은 것으로 보아, 다음 보존 정리에서 후보는 지우고 승인된 지침은 내린다.
-- 257(고지)까지 되돌릴 때는 258 을 먼저 되돌린다.
SET LOCAL lock_timeout = '5s';

DROP TABLE IF EXISTS rsi_manual_checks;
DROP TABLE IF EXISTS rsi_manual_critiques;
DROP TABLE IF EXISTS rsi_manual_rubrics;
