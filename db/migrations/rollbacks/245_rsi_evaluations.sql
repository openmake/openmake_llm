-- 245 되돌리기 — RSI 쌍 평가 기록. 표를 지우면 어떤 후보가 봉인 평가를 이미 거쳤는지 알 수 없으므로, 되돌리기 전에 행을 따로 남긴다.
-- 표가 없으면 eval:rsi --real 이 시작하지 못한다. 서비스에는 영향이 없다.
DROP TABLE IF EXISTS rsi_evaluations;
