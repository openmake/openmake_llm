-- Migration 258 — 관리자가 직접 쓴 RSI 후보의 출처 (2026-12-25)
--
-- 사이클이 낸 후보는 실패 증거로 만든 루브릭에서 나온다. 관리자가 직접 쓴 후보에는 증거가 없어, 그 루브릭이 사람의 것임을 여기에 적는다.
--   · 행이 있는 루브릭은 증거가 없어도 지우지 않고, 승인된 지침을 "근거를 잃었다" 고 내리지 않는다(data/repositories/rsi-promotion-repository 의 SUPPORTED).
--   · critique_skipped 는 비평 모델을 거치지 않은 까닭이다. 비어 있으면 거쳤다. 게이트의 판정이 이것을 드러낸다.
--   · 후보·평가·승인의 순서는 사이클이 낸 후보와 같다. 이 표에 있다고 프롬프트에 들어가지 않는다.
--   · 올린 관리자의 계정이 지워지면 이름만 비운다. 글은 관리 업무로 쓴 것이라 남는다.
-- 채우는 곳: apps/api/src/data/repositories/rsi-manual-repository.ts(직접 쓰기)와 rsi-suggestion-repository.ts(직접 쓴 것끼리 합칠 때).
--
-- 멱등: 표는 IF NOT EXISTS. 기존 표는 바꾸지 않는다. 243(rsi_rubrics)이 먼저 있어야 한다.
-- 되돌리기: rollbacks/258_rsi_manual_rubrics.sql

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS rsi_manual_rubrics (
    rubric_id         BIGINT PRIMARY KEY REFERENCES rsi_rubrics(id) ON DELETE CASCADE,
    created_by        TEXT REFERENCES users(id) ON DELETE SET NULL,
    critique_skipped  TEXT CHECK (critique_skipped IN ('disabled', 'switched_off', 'same_model_critic')),
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE rsi_manual_rubrics IS 'RSI — 관리자가 직접 쓴 후보의 루브릭. 증거 대신 이 행이 출처다(258)';
