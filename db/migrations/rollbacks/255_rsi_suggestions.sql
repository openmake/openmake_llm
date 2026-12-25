-- Rollback 255 — 정리 제안과 그 결정이 사라진다. 합쳐서 만든 후보는 남지만, 무엇을 합친 것인지 알 수 없어 원본과 함께 실린다.
SET LOCAL lock_timeout = '5s';

DROP TABLE IF EXISTS rsi_suggestions;
