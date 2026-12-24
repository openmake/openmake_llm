-- 244 되돌리기 — 노출 원장. 표를 지우면 어떤 케이스가 이미 노출됐는지 알 수 없으므로, 되돌리기 전에 disclosure 행을 따로 남긴다.
-- 원장이 없으면 봉인 케이스를 열 수 없다(sealed-cases 는 적지 못하면 열지 않는다) — 봉인 평가만 멈추고 서비스에는 영향이 없다.
DROP TABLE IF EXISTS rsi_holdout_ledger;
