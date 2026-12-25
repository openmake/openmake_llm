-- Rollback 258 — 관리자가 직접 쓴 후보의 출처가 사라진다. 되돌린 코드는 그것들을 근거를 잃은 것으로 보아, 다음 보존 정리에서 후보는 지우고 승인된 지침은 내린다.
SET LOCAL lock_timeout = '5s';

DROP TABLE IF EXISTS rsi_manual_rubrics;
