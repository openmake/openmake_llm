-- 253 되돌리기 — 감시가 남긴 수치와 인덱스를 지운다. 멈춘 것을 모르는 코드로 돌아가므로, 멈춰 둔 지침은 승인된 단계로 물려 아무에게도 실리지 않게 한다. 자동 강등의 원장 줄은 남겨야 같은 제안을 막으므로 admin 으로 바꿔 둔다.
SET LOCAL lock_timeout = '5s';
DROP INDEX IF EXISTS idx_rsi_evidence_guided;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'rsi_promotions' AND column_name = 'paused_at') THEN
        UPDATE rsi_candidates SET status = 'approved' WHERE id IN (SELECT candidate_id FROM rsi_promotions WHERE paused_at IS NOT NULL AND stage IN ('canary', 'active'));
        UPDATE rsi_promotions SET stage = 'approved', canary_stage = NULL, stage_changed_at = NOW() WHERE paused_at IS NOT NULL AND stage IN ('canary', 'active');
    END IF;
END $$;
ALTER TABLE rsi_promotions DROP COLUMN IF EXISTS observed, DROP COLUMN IF EXISTS paused_at;
UPDATE rsi_rejections SET stage = 'admin' WHERE stage IN ('canary', 'expiry');
ALTER TABLE rsi_rejections DROP CONSTRAINT IF EXISTS rsi_rejections_stage_check;
ALTER TABLE rsi_rejections ADD CONSTRAINT rsi_rejections_stage_check CHECK (stage IN ('critic', 'gate', 'admin'));
