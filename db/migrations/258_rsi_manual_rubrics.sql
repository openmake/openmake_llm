-- Migration 258 — 관리자가 직접 쓴 RSI 후보의 출처와 비평 (2026-12-25)
--
-- 사이클이 낸 후보는 실패 증거로 만든 루브릭에서 나온다. 관리자가 직접 쓴 후보에는 증거가 없어, 그 루브릭이 사람의 것임을 여기에 적는다.
--   · rsi_manual_rubrics — 행이 있는 루브릭은 증거가 없어도 지우지 않고, 승인된 지침을 "근거를 잃었다" 고 내리지 않는다(data/repositories/rsi-promotion-repository 의 SUPPORTED).
--       merged       직접 쓴 지침끼리 모델이 합친 글
--       critique     다른 역할의 모델이 본 결과. 비어 있으면 아직 보지 않았고, passed 가 아니면 승인할 수 없다
--       created_by   올린 관리자 — 직접 쓴 이, 합친 글이면 합치기를 받아들인 이. 계정이 지워지면 비고, 비어 있으면 승인할 수 없다
--       author_tags  이 글을 만든 관리자들의 표시 — created_by 와, 합친 글이면 원본을 쓴 이들까지. 계정 id 의 HMAC(rsi/author-tag)이라 id 로 되돌릴 수 없고
--                    계정이 지워져도 남는다. 여기에 있는 관리자는 승인할 수 없다
--   · rsi_manual_critiques — 비평 모델을 부른 기록. 하루에 쓴 토큰을 서버 전체와 관리자별(admin_tag, 위와 같은 표시)로 세는 데만 쓰고 며칠 뒤 지운다. 무엇을 비평했는지는 적지 않는다.
--   · rsi_manual_checks — 지금 비평 중이거나(refused = false) 지난 하루 안에 비평 모델이 물린(true) 글의 지문. 같은 글을 통과할 때까지 되풀이해 내거나 한 글을 동시에 두 번 비평하는 것을 막는다.
--       글은 적지 않는다. 물린 것은 하루가 지나면 지운다 — 영구 거부 원장(rsi_rejections)이 아니다
-- 후보·평가·승인의 순서는 사이클이 낸 후보와 같다. 이 표에 있다고 프롬프트에 들어가지 않는다.
-- 채우는 곳: apps/api/src/data/repositories/rsi-manual-repository.ts(직접 쓰기·비평)와 rsi-suggestion-repository.ts(직접 쓴 것끼리 합칠 때).
--
-- 멱등: 표는 IF NOT EXISTS. 기존 표는 바꾸지 않는다. 243(rsi_rubrics)이 먼저 있어야 한다.
-- 되돌리기: rollbacks/258_rsi_manual_rubrics.sql — 코드를 먼저 되돌린다

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS rsi_manual_rubrics (
    rubric_id         BIGINT PRIMARY KEY REFERENCES rsi_rubrics(id) ON DELETE CASCADE,
    created_by        TEXT REFERENCES users(id) ON DELETE SET NULL,
    author_tags       TEXT[] NOT NULL CHECK (cardinality(author_tags) > 0),
    merged            BOOLEAN NOT NULL DEFAULT FALSE,
    critique          TEXT CHECK (critique IN ('passed', 'rejected')),
    critique_reasons  TEXT[] NOT NULL DEFAULT '{}',
    critiqued_at      TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE rsi_manual_rubrics IS 'RSI — 관리자가 직접 쓴 후보의 루브릭. 증거 대신 이 행이 출처다(258)';

CREATE TABLE IF NOT EXISTS rsi_manual_critiques (
    id          BIGSERIAL PRIMARY KEY,
    admin_tag   TEXT NOT NULL,
    tokens      INTEGER NOT NULL CHECK (tokens >= 0),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE rsi_manual_critiques IS 'RSI — 직접 쓴 후보의 비평에 쓴 토큰. 하루 예산을 센다(258)';

CREATE TABLE IF NOT EXISTS rsi_manual_checks (
    candidate_hash  TEXT PRIMARY KEY,
    refused         BOOLEAN NOT NULL DEFAULT FALSE,
    checked_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE rsi_manual_checks IS 'RSI — 비평 중이거나 지난 하루 안에 비평에서 물린 글의 지문(258)';
