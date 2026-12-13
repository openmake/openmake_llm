-- Rollback 229 — 2단계 원칙: 미등록 수량을 쓰고 읽는 코드(billing-statement-repository 의 unpriced_quantity)를 되돌려 배포한 뒤 실행한다.
ALTER TABLE billing_statement_lines DROP COLUMN IF EXISTS unpriced_quantity;
