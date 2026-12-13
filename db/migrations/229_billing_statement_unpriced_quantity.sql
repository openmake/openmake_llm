-- 229: 월 명세서 라인의 단가 미등록 수량 (2026-12-13, 비용 원장 정합성 후속)
-- 원장 meta.rateSource = 'unpriced' 행은 단가가 없어 0 으로 쌓인다 — 그 0 은 무료가 아니다. 명세서 라인(kind×rate_key×unit)이
-- 합계 0 만 보이면 미등록과 명시적 0(DB 단가표에 0 으로 등록)을 가를 수 없어, 물질화본에도 미등록 수량을 함께 남긴다.
-- 이 열 이전에 물질화한 라인은 NULL(근거 미기록) — 화면·CSV 는 표시하지 않는다. 금액·합계는 바꾸지 않는다(소급 청구 없음).
ALTER TABLE billing_statement_lines ADD COLUMN IF NOT EXISTS unpriced_quantity NUMERIC(20,6)
    CONSTRAINT billing_statement_lines_unpriced_quantity_range CHECK (unpriced_quantity IS NULL OR (unpriced_quantity >= 0 AND unpriced_quantity <= quantity));
COMMENT ON COLUMN billing_statement_lines.unpriced_quantity IS '그 라인 중 단가 미등록(원장 meta.rateSource=unpriced) 수량(229) — 이 열 이전 물질화본은 NULL';
