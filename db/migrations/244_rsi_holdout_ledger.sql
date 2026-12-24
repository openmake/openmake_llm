-- Migration 244 — RSI 봉인 케이스 노출 원장 (2026-12-25, RSI 개발계획 Phase 2)
--
-- 승격을 판정하는 봉인·앵커 케이스를 누가·언제·무슨 목적으로 읽었는지 남긴다. 케이스 본문은 싣지 않는다 — 키와 내용 해시만 적는다.
--   · exposure = 'evaluation' : 평가 실행기(eval:rsi)가 돌리려고 읽었다. 밖으로 나간 것은 집계뿐이라 케이스는 봉인으로 남는다.
--   · exposure = 'disclosure' : 사람이나 다른 코드가 본문을 봤다. 다음 분할에서 탐색으로 내리고 새 케이스로 채운다.
-- exposed_to 는 역할·프로그램 이름이다(사용자 이름·이메일을 적지 않는다).
--
-- 쓰는 곳: evaluation/rsi/sealed-cases(본문을 돌려주기 전에 적는다). 더하기만 하고 고치거나 지우지 않는다.
--
-- 멱등: 표·인덱스는 IF NOT EXISTS. 기존 표는 바꾸지 않는다.
-- 되돌리기: rollbacks/244_rsi_holdout_ledger.sql

CREATE TABLE IF NOT EXISTS rsi_holdout_ledger (
    id           BIGSERIAL PRIMARY KEY,
    split        TEXT NOT NULL CHECK (split IN ('sealed', 'anchor')),
    case_id      TEXT NOT NULL,             -- 분할 매니페스트의 키 <dataset>:<caseId>
    case_hash    TEXT NOT NULL,             -- 읽을 때의 내용 해시
    exposed_to   TEXT NOT NULL CHECK (exposed_to <> ''),
    exposure     TEXT NOT NULL CHECK (exposure IN ('evaluation', 'disclosure')),
    purpose      TEXT NOT NULL CHECK (purpose <> ''),
    candidate_id TEXT,                      -- 평가 노출이면 어느 후보 때문인지
    run_id       TEXT,                      -- 같은 평가 실행의 묶음(rsi_evaluations.run_id)
    exposed_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rsi_holdout_ledger_case ON rsi_holdout_ledger (case_id, exposed_at DESC);
CREATE INDEX IF NOT EXISTS idx_rsi_holdout_ledger_run ON rsi_holdout_ledger (run_id) WHERE run_id IS NOT NULL;

COMMENT ON TABLE rsi_holdout_ledger IS 'RSI 봉인·앵커 케이스 노출 원장(244) — evaluation/rsi/sealed-cases 가 본문을 열기 전에 적는다';
