-- 253 되돌리기 — 감시가 남긴 수치와 인덱스를 지운다. 자동 강등의 원장 줄은 남겨야 같은 제안을 막으므로 admin 으로 바꿔 둔다.
SET LOCAL lock_timeout = '5s';
DROP INDEX IF EXISTS idx_rsi_evidence_guided;
ALTER TABLE rsi_promotions DROP COLUMN IF EXISTS observed;
UPDATE rsi_rejections SET stage = 'admin' WHERE stage IN ('canary', 'expiry');
ALTER TABLE rsi_rejections DROP CONSTRAINT IF EXISTS rsi_rejections_stage_check;
ALTER TABLE rsi_rejections ADD CONSTRAINT rsi_rejections_stage_check CHECK (stage IN ('critic', 'gate', 'admin'));
