-- 246 되돌리기 — RSI 후보와 제안 사이클 기록 제거. 루브릭(243)과 증거(242)는 그대로 둔다.
-- 243 을 되돌리려면 이 파일을 먼저 적용한다(후보 표가 rsi_rubrics 를 가리킨다).
-- 새 코드가 도는 동안 적용하면 루브릭 보존 정리가 실패 로그를 남긴다 — 코드를 먼저 이전 버전으로 되돌린다.
DROP TABLE IF EXISTS rsi_candidates;
DROP TABLE IF EXISTS rsi_cycles;
