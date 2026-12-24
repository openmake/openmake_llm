-- Migration 252 — RSI editor 비교 기록 (2026-12-25, RSI 개발계획 Phase 7)
--
-- 제안기(editor)의 프롬프트·루브릭 템플릿을 고친 것이 정말 나은 후보를 내는지, 같은 대상·같은 예산에서 초기 editor 와 견준 결과다.
--   · decision = keep_frozen 은 실패가 아니다. 이득이 드러나지 않으면 초기 editor 를 그대로 두는 것이 정상 결과다.
--   · 시작할 때 먼저 적는다. 도중에 죽은 실행도 시도로 남아, 마음에 드는 결과가 나올 때까지 다시 돌리는 것이 드러난다.
--   · attempt 는 같은 초기 editor 에 대한 몇 번째 시도인가다. 많이 시도할수록 우연히 이기기 쉬워 판정을 그만큼 좁힌다.
--
-- 탐색 케이스만 쓴다. 봉인 결과는 들어가지 않는다. 쓰는 곳: npm run eval:rsi:editor. 서버는 쓰지 않는다.
--
-- 멱등: 표·인덱스는 IF NOT EXISTS. 기존 표는 바꾸지 않는다.
-- 되돌리기: rollbacks/252_rsi_editor_evaluations.sql

CREATE TABLE IF NOT EXISTS rsi_editor_evaluations (
    id                  BIGSERIAL PRIMARY KEY,
    run_id              TEXT NOT NULL UNIQUE,
    initial_editor      TEXT NOT NULL,
    revised_editor      TEXT NOT NULL,
    attempt             INTEGER NOT NULL CHECK (attempt >= 1),
    plan                JSONB NOT NULL,                -- 대상 id, 케이스 수·반복·예산·시드·모델·매니페스트 해시
    status              TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'budget_exceeded', 'invalid')),
    decision            TEXT CHECK (decision IN ('adopt_candidate', 'keep_frozen')),
    reason              TEXT,
    compared_targets    INTEGER,
    mean_advantage      DOUBLE PRECISION,              -- 대상별 통과 비율 차이(개정 − 초기)의 평균
    ci_low              DOUBLE PRECISION,
    ci_high             DOUBLE PRECISION,
    violations_delta    INTEGER,
    editor_tokens       JSONB,                         -- {"initial": n, "revised": n}
    spent_tokens        BIGINT,
    targets             JSONB,                         -- 대상별 결과 — 후보의 해시와 숫자만
    git_hash            TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at         TIMESTAMPTZ,
    UNIQUE (initial_editor, attempt),
    CHECK (initial_editor <> revised_editor),
    CHECK ((status = 'running') = (decision IS NULL)),
    -- 끝까지 재지 못한 비교로는 바꾸자고 하지 않는다
    CHECK (decision IS DISTINCT FROM 'adopt_candidate' OR status = 'completed')
);

COMMENT ON TABLE rsi_editor_evaluations IS 'RSI editor 비교(252) — 개정 editor 를 초기 editor 와 견준 기록. keep_frozen 은 정상 결과다';
