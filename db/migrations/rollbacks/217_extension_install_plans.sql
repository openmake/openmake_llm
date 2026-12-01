-- Rollback 217 — 설치 계획 표 제거(적용된 설치는 user_extensions·구성요소 표에 있어 영향 없음)
DROP TABLE IF EXISTS extension_install_plans;
