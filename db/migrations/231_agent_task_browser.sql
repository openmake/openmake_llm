-- 231: 작업마다 하나인 공유 샌드박스 브라우저의 제어권·세대와 브라우저 호출 기록 (2026-12-17)
-- 호출이 실행됐는지를 대화 문구나 메모리가 아니라 이 기록으로 판단한다. 화면 내용·입력값·선택자는 넣지 않는다.
CREATE TABLE IF NOT EXISTS agent_task_browser_sessions (
    task_id          TEXT PRIMARY KEY REFERENCES agent_tasks(id) ON DELETE CASCADE,
    control          TEXT NOT NULL CHECK (control IN ('agent', 'handing_over', 'user')),
    epoch            INTEGER NOT NULL DEFAULT 1,
    epoch_reason     TEXT NOT NULL CHECK (epoch_reason IN ('start', 'restart', 'takeover')),
    takeover_epoch   INTEGER NOT NULL DEFAULT 0,
    observed_epoch   INTEGER NOT NULL DEFAULT 0,
    released_epoch   INTEGER NOT NULL DEFAULT 0,
    restored         BOOLEAN NOT NULL DEFAULT FALSE,
    instance_id      TEXT,
    owner_generation BIGINT NOT NULL DEFAULT 1,
    last_url         TEXT,
    last_agent_at    TIMESTAMPTZ,
    last_user_at     TIMESTAMPTZ,
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_task_browser_calls (
    call_id     TEXT PRIMARY KEY,
    task_id     TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
    seen_epoch  INTEGER NOT NULL,
    state       TEXT NOT NULL CHECK (state IN ('planned', 'not_run', 'running', 'done', 'failed', 'unknown')),
    reason      TEXT,
    spec_hash   TEXT,
    epoch       INTEGER,
    instance_id TEXT,
    unresolved  BOOLEAN NOT NULL DEFAULT FALSE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 미해결 쓰기 조회·이어가기 승계·실행 중 호출 종결이 모두 작업 단위로 훑는다.
CREATE INDEX IF NOT EXISTS idx_agent_task_browser_calls_task ON agent_task_browser_calls (task_id);
