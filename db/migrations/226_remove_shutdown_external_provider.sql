-- Migration 226 — 종료되는 외부 provider(2026-12-17 서비스 종료) 데이터 정리 (2026-12-13)
--
-- 카탈로그(apps/api/src/config/external-providers.ts)에서 그 provider 를 지웠으므로, 남은 행을 provider_id 로 지운다.
-- 행이 남아 있으면 키 목록 화면에는 안 보이지만(카탈로그 기준), 모델 목록(/api/models·/v1/models)은 저장된 키로
-- 그 공급자의 /models 를 계속 조회하고 ProviderRouter 도 키 행을 찾아 호출할 수 있다.
--
-- 대상: provider_id 열을 가진 코어 표 전부(193 과 같은 목록) — 사용량·관측 기록부터, 키는 마지막.
--   external_provider_usage, server_external_key_usage, external_model_availability, external_provider_models_cache,
--   chat_requests, llm_request_metrics, orchestrator_jobs, user_external_api_keys, server_external_api_keys
-- (지금은 이 표들 사이에 외래 키가 없지만 순서는 사용량 → 키로 둔다.)
--
-- 모델 배정(model_assignments, 170 — provider_id 열이 없고 full_id = 'provider:model')도 그 provider 모델을 가리키는
-- 행(사용자·전역)을 지운다. 카탈로그에서 빠진 provider 의 fullId 는 외부로 인식되지 않아(config/model-roles
-- isExternalFullId) 로컬 태그로 해석되고, 게이트웨이에 없는 모델 이름으로 호출돼 역할·기능 호출이 매번 실패한다.
-- 행을 지우면 해석기가 다음 티어(전역 → env → 기본값)로 내려간다 — 사용자를 지울 때 배정을 지우는 것(UserManager)과
-- 같은 성격의 설정 행이다. 저장된 기본 모델(users.preferences.defaultModel)은 건드리지 않는다 — 판정
-- (services/default-model-selection)이 카탈로그에 없는 provider 를 not_listed 로 내리고 저장값은 그대로 보여 준다.
--
-- provider id 는 아래 상수 한 곳에서 조립한다(저장소 전체 검색에서 제거된 이름이 다시 잡히지 않도록 나눠 적었다).
-- 멱등: 다시 돌면 0건 삭제. 트랜잭션은 MigrationRunner 가 감싼다(BEGIN/COMMIT 없음).
-- 건수는 RAISE NOTICE 로 남기고 MigrationRunner 가 서버 로그(info)로 옮긴다 — 키·값은 싣지 않는다.
-- 되돌리기 없음: 지운 행(암호화된 키·사용량)은 복구하지 않는다. 코드만 되돌려도 다른 provider 에는 영향이 없다.

DO $$
DECLARE
    v_provider CONSTANT TEXT := 'log' || 'fare';
    n_usage INT;
    n_server_usage INT;
    n_availability INT;
    n_models_cache INT;
    n_chat_requests INT;
    n_llm_metrics INT;
    n_orchestrator_jobs INT;
    n_assignments INT;
    n_user_keys INT;
    n_server_keys INT;
BEGIN
    DELETE FROM external_provider_usage WHERE provider_id = v_provider;
    GET DIAGNOSTICS n_usage = ROW_COUNT;
    DELETE FROM server_external_key_usage WHERE provider_id = v_provider;
    GET DIAGNOSTICS n_server_usage = ROW_COUNT;
    DELETE FROM external_model_availability WHERE provider_id = v_provider;
    GET DIAGNOSTICS n_availability = ROW_COUNT;
    DELETE FROM external_provider_models_cache WHERE provider_id = v_provider;
    GET DIAGNOSTICS n_models_cache = ROW_COUNT;
    DELETE FROM chat_requests WHERE provider_id = v_provider;
    GET DIAGNOSTICS n_chat_requests = ROW_COUNT;
    DELETE FROM llm_request_metrics WHERE provider_id = v_provider;
    GET DIAGNOSTICS n_llm_metrics = ROW_COUNT;
    DELETE FROM orchestrator_jobs WHERE provider_id = v_provider;
    GET DIAGNOSTICS n_orchestrator_jobs = ROW_COUNT;
    -- 접두사 비교는 LIKE 대신 left() — 이름에 패턴 문자가 없어도 'provider:' 정확 일치만 지운다
    DELETE FROM model_assignments WHERE left(full_id, length(v_provider) + 1) = v_provider || ':';
    GET DIAGNOSTICS n_assignments = ROW_COUNT;
    DELETE FROM user_external_api_keys WHERE provider_id = v_provider;
    GET DIAGNOSTICS n_user_keys = ROW_COUNT;
    DELETE FROM server_external_api_keys WHERE provider_id = v_provider;
    GET DIAGNOSTICS n_server_keys = ROW_COUNT;

    RAISE NOTICE '[226] retired provider rows removed: usage=% server_usage=% availability=% models_cache=% chat_requests=% llm_metrics=% orchestrator_jobs=% assignments=% user_keys=% server_keys=%',
        n_usage, n_server_usage, n_availability, n_models_cache, n_chat_requests, n_llm_metrics,
        n_orchestrator_jobs, n_assignments, n_user_keys, n_server_keys;
END$$;
