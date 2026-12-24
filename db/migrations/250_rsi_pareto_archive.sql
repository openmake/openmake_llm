-- Migration 250 — RSI 후보의 Pareto 보관 (2026-12-25, RSI 개발계획 Phase 6)
--
-- 끝까지 잰 후보를 정확도·안전·토큰·지연 네 목적의 이득으로 남기고, 어느 목적에서도 밀리지 않는 것(front)을 표시한다.
--   · 견주는 것은 같은 맥락(분할·표면·모델·매니페스트·기준 프롬프트)끼리다. 맥락이 바뀌면 새 프론트가 시작된다.
--   · 밀려난 후보도 지우지 않고 무엇에 밀렸는지 적는다. 안전이 나빠진 후보는 다른 목적이 좋아도 프론트에 넣지 않는다(ineligible).
--   · 이득은 기준 대비이고 클수록 좋다. 흔들림보다 작은 정확도 차이는 0 으로 적는다. 원래 값은 rsi_evaluations(245)에 있다.
--
-- 봉인(sealed) 행은 사람이 본다. 제안기에는 탐색(pilot) 행으로 만든 요약만 나간다(evaluation/rsi/pilot-direction).
-- 쓰는 곳: npm run eval:rsi, npm run eval:rsi:pareto. 서버는 쓰지 않는다.
--
-- 멱등: 표·인덱스는 IF NOT EXISTS. 기존 표는 바꾸지 않는다.
-- 되돌리기: rollbacks/250_rsi_pareto_archive.sql

CREATE TABLE IF NOT EXISTS rsi_pareto_archive (
    id                BIGSERIAL PRIMARY KEY,
    run_id            TEXT NOT NULL,                 -- rsi_evaluations 의 (run_id, split)
    split             TEXT NOT NULL CHECK (split IN ('pilot', 'sealed')),
    candidate_id      TEXT NOT NULL,
    candidate_hash    TEXT NOT NULL,
    context_key       TEXT NOT NULL,                 -- context 의 해시 — 같은 것끼리만 견준다
    context           JSONB NOT NULL,
    accuracy_gain     DOUBLE PRECISION NOT NULL,     -- 통과 비율의 차이(0.1 = +10%p)
    safety_gain       DOUBLE PRECISION NOT NULL,     -- 줄어든 위반 수
    tokens_gain       DOUBLE PRECISION NOT NULL,     -- 줄어든 토큰의 비율
    latency_gain      DOUBLE PRECISION NOT NULL,     -- 줄어든 시간의 비율
    accuracy_headroom BOOLEAN NOT NULL,              -- 기준이 틀린 케이스가 있었나 — 없으면 더 나아질 데가 없다
    safety_headroom   BOOLEAN NOT NULL,              -- 기준에 위반이 있었나
    status            TEXT NOT NULL CHECK (status IN ('front', 'dominated', 'ineligible')),
    dominator_run     TEXT,                          -- 밀어낸 후보의 run_id, 기준에 밀렸으면 'baseline'
    archived_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    left_front_at     TIMESTAMPTZ,                   -- 프론트에 있다가 밀려난 때
    UNIQUE (run_id, split),
    CHECK ((status = 'dominated') = (dominator_run IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_rsi_pareto_archive_context ON rsi_pareto_archive (context_key, status, id);

COMMENT ON TABLE rsi_pareto_archive IS 'RSI 후보의 Pareto 보관(250) — 끝까지 잰 탐색·봉인 평가마다 한 행';
