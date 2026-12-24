-- 248 되돌리기 — 사전 등록과 판정 기록을 지운다. 후보(246)와 거부 원장(247)은 그대로 둔다.
-- 249 가 적용돼 있으면 그것부터 되돌린다. 246 을 되돌리려면 이 파일을 먼저 적용한다(두 표가 rsi_candidates 를 가리킨다).
DROP TABLE IF EXISTS rsi_gate_reports;
DROP TABLE IF EXISTS rsi_preregistrations;
