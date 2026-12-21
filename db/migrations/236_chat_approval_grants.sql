-- 236: 채팅 승인 — 이 대화에서 계속 허용한 묶음 (chat-approval-allow-server)
--
-- 채팅의 도구 승인은 호출 단위라, 외부 서버 하나를 여러 번 부르면 같은 카드가 되풀이된다. 사용자가 승인 카드에서
-- "이 대화에서 이 서버 계속 허용" 을 고르면 여기 한 행을 남기고, 그 대화에서 그 묶음의 호출은 다시 묻지 않는다
-- (판정: services/chat-service/chat-approval-grant). 도구별 예외 목록이 아니라 사용자가 고른 기록이다.
--
-- scope_key 는 승인 대상 묶음의 열쇠 — 지금은 외부 도구 서버의 id 다(Tool Runtime 포트가 알려 준다). 이름이 아니라 id 라
-- 서버를 지우고 같은 이름으로 다시 설치하면 새 id 가 되어 이어지지 않는다. scope_label 은 고를 때의 표시 이름(감사·화면용).
-- FK 는 대화·사용자에만 둔다 — 서버 행은 add-on 이 소유하고, 지워진 서버의 id 는 다시 쓰이지 않아 남은 행이 무엇도 허용하지 않는다.
-- 대화를 지우면 함께 지워지고(CASCADE), 대화 복제·분기는 이 표를 복사하지 않는다(새 대화는 다시 묻는다).
-- 멱등(CREATE TABLE IF NOT EXISTS). 되돌리기: rollbacks/236_chat_approval_grants.sql

CREATE TABLE IF NOT EXISTS chat_approval_grants (
    session_id  TEXT NOT NULL REFERENCES conversation_sessions(id) ON DELETE CASCADE,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scope_key   TEXT NOT NULL,
    scope_label TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (session_id, user_id, scope_key)
);

COMMENT ON TABLE chat_approval_grants IS '채팅 승인 — 사용자가 이 대화에서 계속 허용한 승인 대상 묶음(236). 대화마다 따로이고 새 대화·복제본에는 이어지지 않는다';
COMMENT ON COLUMN chat_approval_grants.scope_key IS '승인 대상 묶음의 열쇠 — 외부 도구 서버 id';
COMMENT ON COLUMN chat_approval_grants.scope_label IS '고를 때의 표시 이름';
