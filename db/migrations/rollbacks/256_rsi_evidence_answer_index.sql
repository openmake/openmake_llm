-- Rollback 256 — 색인만 지운다. 데이터는 그대로고, 답에 실린 지침을 찾는 조회가 느려진다.
SET LOCAL lock_timeout = '5s';

DROP INDEX IF EXISTS idx_rsi_evidence_answer;
