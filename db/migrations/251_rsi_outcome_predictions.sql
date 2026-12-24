-- Migration 251 — RSI 봉인 결과의 예측 (2026-12-25, RSI 개발계획 Phase 6)
--
-- 봉인을 열기 전에 "이 후보가 봉인에서 향상으로 나올 확률" 을 적고, 뒤에 나온 결과와 견준다.
--   · 실제 결과는 여기에 옮겨 적지 않는다. rsi_evaluations(245)의 같은 run_id·sealed 행이 단일 출처다.
--   · decision = skip 은 거부가 아니라 "평가 안 함" 이다. 후보의 상태를 바꾸지 않고, 사람이 다시 평가할 수 있다.
--   · audit 은 걸렀을 후보를 확인하려고 평가한 것, override 는 사람이 거름을 무시하고 평가한 것이다.
--
-- 예측에는 앞선 후보들의 봉인 결과가 쓰인다. 제안기 쪽(src/rsi)은 이 표를 읽지 않는다.
-- 쓰는 곳: npm run eval:rsi. 서버는 쓰지 않는다.
--
-- 멱등: 표·인덱스는 IF NOT EXISTS. 기존 표는 바꾸지 않는다.
-- 되돌리기: rollbacks/251_rsi_outcome_predictions.sql

CREATE TABLE IF NOT EXISTS rsi_outcome_predictions (
    id                BIGSERIAL PRIMARY KEY,
    run_id            TEXT NOT NULL UNIQUE,          -- 봉인을 열려던 실행 — 열었으면 rsi_evaluations 에 같은 run_id 가 있다
    candidate_id      TEXT NOT NULL,
    candidate_hash    TEXT NOT NULL,
    protocol_hash     TEXT NOT NULL,
    surfaces          TEXT[] NOT NULL,
    predictor         TEXT NOT NULL,                 -- 규칙의 판
    features          JSONB NOT NULL,                -- 예측에 쓴 값(탐색 효과·흔들림·앞선 후보들의 평균 등)
    rule_probability  DOUBLE PRECISION NOT NULL CHECK (rule_probability BETWEEN 0 AND 1),
    judge_probability DOUBLE PRECISION CHECK (judge_probability BETWEEN 0 AND 1),   -- LLM 판정을 켰을 때만
    probability       DOUBLE PRECISION NOT NULL CHECK (probability BETWEEN 0 AND 1),
    decision          TEXT NOT NULL CHECK (decision IN ('evaluate', 'audit', 'override', 'skip')),
    reason            TEXT NOT NULL,
    estimated_tokens  BIGINT NOT NULL,               -- 봉인·앵커에 들 토큰의 어림 — 걸렀으면 아낀 양이다
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rsi_outcome_predictions_candidate ON rsi_outcome_predictions (candidate_hash, id);

COMMENT ON TABLE rsi_outcome_predictions IS 'RSI 봉인 결과의 예측(251) — 봉인을 열기 전에 적고 rsi_evaluations 의 결과와 견준다';
