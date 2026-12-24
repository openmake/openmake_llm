-- 243 되돌리기 — RSI 루브릭과 근거 링크 제거. 증거 원장(242)은 그대로 둔다.
-- 242 를 되돌리려면 이 파일을 먼저 적용한다(링크 표가 rsi_evidence 를 가리킨다).
-- 새 코드가 도는 동안 적용하면 증거 보존 정리가 실패 로그를 남긴다 — 코드를 먼저 이전 버전으로 되돌린다.
DROP TABLE IF EXISTS rsi_rubric_evidence;
DROP TABLE IF EXISTS rsi_rubrics;
