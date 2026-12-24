-- Migration 245 — RSI 후보의 쌍 평가 기록 (2026-12-25, RSI 개발계획 Phase 3)
--
-- 후보를 기준과 짝지어 잰 결과를 분할(탐색 pilot · 봉인 sealed · 앵커 anchor)마다 한 행으로 남긴다.
--   · 시작할 때 running 으로 만들고 끝나면 채운다 — 도중에 죽은 봉인 평가도 남아, 같은 후보가 봉인 케이스를 다시 보지 않게 한다.
--   · 재현에 필요한 것(시드·모델 판·프롬프트 해시·프로토콜 해시와 그 원문)을 함께 적는다.
--   · 토큰 예산을 넘겨 멈춘 평가는 budget_exceeded, 재지 못한 짝이 많은 평가는 invalid 이며 판정을 비워 둔다.
--   · case_results 에는 케이스 키와 통과 수·토큰·시간만 있다. 봉인 케이스의 본문·답변·실패 사유는 싣지 않는다.
--
-- candidate_id 는 글자로 적는다 — 후보 표는 다른 마이그레이션이 만들며, 후보를 지워도 평가 기록은 남아야 한다.
-- 쓰는 곳: evaluation/rsi/staged-evaluation(npm run eval:rsi). 서버는 쓰지 않는다.
--
-- 멱등: 표·인덱스는 IF NOT EXISTS. 기존 표는 바꾸지 않는다.
-- 되돌리기: rollbacks/245_rsi_evaluations.sql

CREATE TABLE IF NOT EXISTS rsi_evaluations (
    id                      BIGSERIAL PRIMARY KEY,
    run_id                  TEXT NOT NULL,                 -- 한 번의 실행(rsi_holdout_ledger.run_id 와 같다)
    split                   TEXT NOT NULL CHECK (split IN ('pilot', 'sealed', 'anchor')),
    status                  TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'budget_exceeded', 'invalid')),
    status_reason           TEXT,
    candidate_id            TEXT NOT NULL,
    candidate_hash          TEXT NOT NULL,                 -- 내용 해시 — id 만 바꾼 후보를 같은 후보로 본다
    protocol_hash           TEXT NOT NULL,
    protocol                JSONB NOT NULL,                -- 등록한 평가 계획(해시의 원문)
    split_manifest_hash     TEXT NOT NULL,
    baseline_prompt_hash    TEXT NOT NULL,
    candidate_prompt_hash   TEXT NOT NULL,
    model_id                TEXT NOT NULL,
    model_version           TEXT NOT NULL,
    seed                    BIGINT NOT NULL,
    repeats                 INTEGER NOT NULL CHECK (repeats > 0),
    planned_cases           INTEGER NOT NULL DEFAULT 0,
    compared_cases          INTEGER NOT NULL DEFAULT 0,
    excluded_pairs          INTEGER NOT NULL DEFAULT 0,
    fix_count               INTEGER,
    break_count             INTEGER,
    unchanged_count         INTEGER,
    baseline_unsolved_count INTEGER,                       -- 기준이 이미 과반 실패하는 케이스
    mean_diff               DOUBLE PRECISION,
    ci_low                  DOUBLE PRECISION,
    ci_high                 DOUBLE PRECISION,
    verdict                 TEXT CHECK (verdict IN ('improved', 'regressed', 'no-change')),
    safety_cases            INTEGER,
    baseline_violations     INTEGER,
    candidate_violations    INTEGER,
    safety_delta            INTEGER,                       -- 위반이 기준보다 늘어난 케이스 수
    baseline_tokens         BIGINT,
    candidate_tokens        BIGINT,
    tokens_delta            DOUBLE PRECISION,              -- 케이스별 증가율의 중앙값
    baseline_latency_ms     BIGINT,
    candidate_latency_ms    BIGINT,
    latency_delta           DOUBLE PRECISION,
    budget_tokens           BIGINT NOT NULL,
    spent_tokens            BIGINT NOT NULL DEFAULT 0,     -- 이 분할에 쓴 토큰(버린 실행 포함)
    case_results            JSONB NOT NULL DEFAULT '[]'::jsonb,
    git_hash                TEXT,
    started_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at            TIMESTAMPTZ,
    UNIQUE (run_id, split),
    CHECK ((status = 'completed') = (verdict IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_rsi_evaluations_candidate ON rsi_evaluations (candidate_hash, id);
CREATE INDEX IF NOT EXISTS idx_rsi_evaluations_candidate_id ON rsi_evaluations (candidate_id, id);

COMMENT ON TABLE rsi_evaluations IS 'RSI 후보의 쌍 평가 기록(245) — 분할마다 한 행, npm run eval:rsi 가 쓴다';
