-- 249 되돌리기 — 승격 상태와 카나리 참여자를 지운다. 적용 중이던 후보는 승인 대기로 돌린다(다시 승인해야 적용된다).
UPDATE rsi_candidates SET status = 'gated', updated_at = NOW() WHERE status IN ('approved', 'canary', 'active');
DROP TABLE IF EXISTS rsi_canary_opt_ins;
DROP TABLE IF EXISTS rsi_promotions;
