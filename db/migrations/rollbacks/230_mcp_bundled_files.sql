-- Rollback 230 — 2단계 원칙: 동봉 파일을 쓰고 읽는 코드(install/blob-repository·plan-bundle, mcp-runtime 동봉 파일 저장·펼치기)를
-- 되돌려 배포한 뒤 실행한다. 동봉 파일로 실행하던 서버는 파일이 없어 연결에 실패한다 — 그 서버는 지우거나 다시 설치해야 한다.
DROP TABLE IF EXISTS mcp_server_files;
DROP TABLE IF EXISTS extension_install_blobs;
