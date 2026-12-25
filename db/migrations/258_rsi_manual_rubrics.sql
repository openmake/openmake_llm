-- Migration 258 — 관리자가 직접 쓴 RSI 후보의 출처와 비평 (2026-12-25)
--
-- 사이클이 낸 후보는 실패 증거로 만든 루브릭에서 나온다. 관리자가 직접 쓴 후보에는 증거가 없어, 그 루브릭이 사람의 것임을 여기에 적는다.
--   · rsi_manual_rubrics — 행이 있는 루브릭은 증거가 없어도 지우지 않고, 승인된 지침을 "근거를 잃었다" 고 내리지 않는다(data/repositories/rsi-promotion-repository 의 SUPPORTED).
--       merged       직접 쓴 지침끼리 모델이 합친 글. 쓴 사람이 없어 created_by 는 비어 있다
--       critique     다른 역할의 모델이 본 결과. 비어 있으면 아직 보지 않았고, passed 가 아니면 승인할 수 없다
--       created_by   올린 관리자. 계정이 지워지면 비운다. 글은 관리 업무로 쓴 것이라 남는다
--   · rsi_manual_critiques — 비평 모델을 부른 기록. 하루에 쓴 토큰을 세는 데만 쓰고 며칠 뒤 지운다. 무엇을 비평했는지는 적지 않는다.
-- 후보·평가·승인의 순서는 사이클이 낸 후보와 같다. 이 표에 있다고 프롬프트에 들어가지 않는다.
-- 채우는 곳: apps/api/src/data/repositories/rsi-manual-repository.ts(직접 쓰기·비평)와 rsi-suggestion-repository.ts(직접 쓴 것끼리 합칠 때).
--
-- 멱등: 표는 IF NOT EXISTS. 기존 표는 바꾸지 않는다. 243(rsi_rubrics)이 먼저 있어야 한다.
-- 되돌리기: rollbacks/258_rsi_manual_rubrics.sql — 코드를 먼저 되돌린다

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS rsi_manual_rubrics (
    rubric_id         BIGINT PRIMARY KEY REFERENCES rsi_rubrics(id) ON DELETE CASCADE,
    created_by        TEXT REFERENCES users(id) ON DELETE SET NULL,
    merged            BOOLEAN NOT NULL DEFAULT FALSE,
    critique          TEXT CHECK (critique IN ('passed', 'rejected')),
    critique_reasons  TEXT[] NOT NULL DEFAULT '{}',
    critiqued_at      TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE rsi_manual_rubrics IS 'RSI — 관리자가 직접 쓴 후보의 루브릭. 증거 대신 이 행이 출처다(258)';

CREATE TABLE IF NOT EXISTS rsi_manual_critiques (
    id          BIGSERIAL PRIMARY KEY,
    tokens      INTEGER NOT NULL CHECK (tokens >= 0),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE rsi_manual_critiques IS 'RSI — 직접 쓴 후보의 비평에 쓴 토큰. 하루 예산을 센다(258)';
