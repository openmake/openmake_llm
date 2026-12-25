-- Migration 256 — 답 하나에 실린 RSI 지침을 찾는 색인 (2026-12-25)
--
-- 사용자가 답에 좋아요·싫어요를 누르면 그 답에 어떤 지침이 실렸는지를 메시지 id 로 찾는다. 색인이 없으면 그때마다 rsi_evidence 를 모두 읽는다.
-- 읽는 곳: apps/api/src/data/repositories/rsi-evidence-repository.ts 의 guidanceOfAnswer. 조건이 이 색인의 WHERE 와 같아야 색인을 쓴다.
--   · 지침이 실린 채팅 신호만 담는다.
--   · CONCURRENTLY 를 쓰지 않는다 — 마이그레이션은 트랜잭션 안에서 돌고, 이 표는 RSI_ENABLED 를 켜기 전에는 비어 있다.
--
-- 멱등: IF NOT EXISTS. 표와 데이터는 바꾸지 않는다. 242(rsi_evidence)가 먼저 있어야 한다.
-- 되돌리기: rollbacks/256_rsi_evidence_answer_index.sql

SET LOCAL lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS idx_rsi_evidence_answer ON rsi_evidence ((masked_payload->>'message_id'))
    WHERE surface = 'chat' AND masked_payload ? 'guidance_ids';
