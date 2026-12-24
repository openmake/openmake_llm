-- Migration 255 — RSI 가 관리자에게 올리는 제안 (2026-12-25)
--
-- 쌓인 지침의 정리(합치기·충돌·은퇴)와, 코드 결함으로 보이는 것의 이슈 초안. 제안만 담고, 결정은 관리자가 한다.
--   · 합치기를 받아들이면 새 후보가 생겨 평가와 승인을 처음부터 거친다(result_candidate_id).
--   · 같은 것을 다시 올리지 않게 fingerprint 를 남긴다. 결정한 뒤에는 글(detail)을 비운다.
--   · 대상 지침이 내려갔거나 지워진 열린 제안은 보존 정리가 지운다.
-- 채우는 곳: apps/api/src/rsi/sleep.ts. 결정: routes/rsi-admin.routes.ts. 읽는 곳: 지침 조회와 게이트(합친 것이 대신한 원본을 찾는다).
--
-- 멱등: 표와 인덱스는 IF NOT EXISTS. 기존 표는 바꾸지 않고, 참조하는 표 둘에 짧은 잠금만 건다.
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS rsi_suggestions (
    id                   BIGSERIAL PRIMARY KEY,
    kind                 TEXT NOT NULL CHECK (kind IN ('merge', 'conflict', 'retire', 'issue')),
    surface              TEXT NOT NULL CHECK (surface IN ('agent_task', 'chat', 'code_agent')),
    scope_type           TEXT CHECK (scope_type IN ('agent', 'task_type', 'repo', 'model')),   -- 구성원이 여러 범위에 걸치면 NULL
    scope_id             TEXT,
    member_ids           BIGINT[] NOT NULL DEFAULT '{}',   -- 대상 후보(rsi_candidates). 사라진 후보가 있으면 제안도 지운다
    rubric_id            BIGINT REFERENCES rsi_rubrics(id) ON DELETE CASCADE,   -- 이슈 초안의 근거
    reasons              TEXT[] NOT NULL CHECK (cardinality(reasons) > 0),
    detail               JSONB NOT NULL DEFAULT '{}'::jsonb,   -- 합친 글, 이슈 초안
    fingerprint          CHAR(64) NOT NULL UNIQUE,
    status               TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'dismissed')),
    decided_by           TEXT,   -- 관리자 계정 id. 계정이 지워져도 결정은 남긴다
    decided_at           TIMESTAMPTZ,
    note                 TEXT,
    result_candidate_id  BIGINT REFERENCES rsi_candidates(id) ON DELETE CASCADE,   -- 합치기를 받아들여 만든 후보
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK ((scope_type IS NULL) = (scope_id IS NULL)),
    CHECK ((kind = 'issue') = (rubric_id IS NOT NULL)),
    CHECK ((status = 'open') = (decided_at IS NULL)),
    CHECK (result_candidate_id IS NULL OR (kind = 'merge' AND status = 'accepted'))
);
CREATE INDEX IF NOT EXISTS idx_rsi_suggestions_open ON rsi_suggestions (id) WHERE status = 'open';
-- 지침을 고를 때마다 "합친 것이 대신한 원본" 을 찾는다
CREATE UNIQUE INDEX IF NOT EXISTS idx_rsi_suggestions_result ON rsi_suggestions (result_candidate_id) WHERE result_candidate_id IS NOT NULL;

COMMENT ON TABLE rsi_suggestions IS 'RSI 가 관리자에게 올리는 제안 — 지침 합치기·충돌·은퇴, 이슈 초안. 결정은 관리자가 한다(255)';
