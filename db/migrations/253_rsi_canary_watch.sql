-- Migration 253 — RSI 카나리 감시 (2026-12-25)
--
-- 적용 중인 지침의 성공률·거부율·토큰을 기준선과 견주고, 나빠지면 자동으로 강등한다.
--   · rsi_promotions.observed: 마지막으로 견준 수치. 화면이 읽고, 기준선을 매번 다시 세지 않게 한다. 글과 사용자 id 는 없다.
--   · rsi_promotions.paused_at: 단계를 둔 채 주입만 멈춘 때. 안전 규칙에 막힌 도구 호출이 한 건 나면 감시가 멈추고 관리자가 재개하거나 강등한다.
--   · rsi_rejections.stage: 감시가 내린 것(canary)과 만료로 내린 것(expiry)을 구분한다.
--   · rsi_evidence 의 부분 인덱스: 지침이 실린 턴·작업만 담는다. 주입을 켜기 전에는 비어 있다.
-- 채우는 곳: apps/api/src/rsi/canary-watch.ts. 주입이 꺼져 있으면 아무것도 읽거나 쓰지 않는다.
--
-- 멱등: 열·인덱스는 IF NOT EXISTS, 제약은 지우고 다시 건다. 바꾸는 표는 모두 242~249 에서 만든 RSI 표다.
-- 되돌리기: rollbacks/253_rsi_canary_watch.sql

SET LOCAL lock_timeout = '5s';

ALTER TABLE rsi_promotions ADD COLUMN IF NOT EXISTS observed JSONB, ADD COLUMN IF NOT EXISTS paused_at TIMESTAMPTZ;

ALTER TABLE rsi_rejections DROP CONSTRAINT IF EXISTS rsi_rejections_stage_check;
ALTER TABLE rsi_rejections ADD CONSTRAINT rsi_rejections_stage_check CHECK (stage IN ('critic', 'gate', 'admin', 'canary', 'expiry'));

CREATE INDEX IF NOT EXISTS idx_rsi_evidence_guided ON rsi_evidence (surface, ts) WHERE masked_payload ? 'guidance_ids';

COMMENT ON COLUMN rsi_promotions.observed IS '카나리 감시가 마지막으로 견준 수치(253)';
COMMENT ON COLUMN rsi_promotions.paused_at IS '주입을 멈춘 때 — 멈추지 않았으면 NULL(253)';
