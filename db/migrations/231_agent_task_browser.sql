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
