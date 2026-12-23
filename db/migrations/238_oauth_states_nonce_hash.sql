-- Migration 238 — OAuth state 를 시작한 브라우저에 묶는다 (2026-12-23, 보안 점검 A1-2)
--
-- 시작할 때 브라우저 쿠키(oauth_state)에 심은 무작위 값의 SHA-256. 콜백은 쿠키 값의 해시가 이 열과 같을 때만 통과한다 —
-- 남이 시작한 흐름의 state 로 다른 사람의 브라우저를 로그인시키지 못하게 한다(로그인 CSRF).
-- NULL(적용 전에 시작한 흐름)은 거절된다 — state 수명이 5분이라 로그인을 다시 누르면 된다.
-- 코드: apps/api/src/controllers/auth-oauth-helpers.ts
--
-- additive 만 — 열 추가. 멱등(IF NOT EXISTS). 되돌리기: rollbacks/238_oauth_states_nonce_hash.sql

ALTER TABLE oauth_states ADD COLUMN IF NOT EXISTS nonce_hash TEXT;
