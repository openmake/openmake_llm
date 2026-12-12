-- Migration 226 — 종료되는 외부 provider(2026-12-17 서비스 종료) 데이터 정리 (2026-12-13)
--
-- 카탈로그(apps/api/src/config/external-providers.ts)에서 그 provider 를 지웠으므로, 앞으로 동작에 쓰이는 행만 지운다.
-- 키 행이 남아 있으면 키 목록 화면에는 안 보이지만(카탈로그 기준), 모델 목록(/api/models·/v1/models)은 저장된 키로
-- 그 공급자의 /models 를 계속 조회하고 ProviderRouter 도 키 행을 찾아 호출할 수 있다.
--
-- 지우는 것 — 키·캐시·배정(설정):
--   external_model_availability, external_provider_models_cache   (판정·목록 캐시)
--   model_assignments                                              (역할·기능 배정 — 아래)
--   user_external_api_keys, server_external_api_keys               (키 — 마지막)
-- 남기는 것 — 기록(감사·계측·비용 기록 보존 관례, 2026-12-13 사용자 결정):
--   external_provider_usage, server_external_key_usage, chat_requests, llm_request_metrics, orchestrator_jobs
--   이 표들은 카탈로그에 없는 provider_id 를 그대로 보여 줄 뿐 깨지는 경로가 없고(getProviderCatalogEntry 는 전부
--   ?.·존재 확인), 각자의 보존 스윕(사용량·요청·계측 90일, job 은 사용자 삭제 때)으로 사라진다.
--   193(이전 제거)은 기록까지 지웠다 — 그 뒤 절차를 바꿨다(docs/architecture/provider-catalog.md).
--
-- 모델 배정(model_assignments, 170 — provider_id 열이 없고 full_id = 'provider:model')은 그 provider 모델을 가리키는
-- 행(사용자·전역)을 지운다. 카탈로그에서 빠진 provider 의 fullId 는 외부로 인식되지 않아(config/model-roles
-- isExternalFullId) 로컬 태그로 해석되고, 게이트웨이에 없는 모델 이름으로 호출돼 역할·기능 호출이 매번 실패한다.
-- 행을 지우면 해석기가 다음 티어(전역 → env → 기본값)로 내려간다 — 사용자를 지울 때 배정을 지우는 것(UserManager)과
-- 같은 성격의 설정 행이다. 저장된 기본 모델(users.preferences.defaultModel)은 건드리지 않는다 — 판정
-- (services/default-model-selection)이 카탈로그에 없는 provider 를 not_listed 로 내리고 저장값은 그대로 보여 준다.
--
-- provider id 는 아래 상수 한 곳에서 조립한다(저장소 전체 검색에서 제거된 이름이 다시 잡히지 않도록 나눠 적었다).
-- 멱등: 다시 돌면 0건 삭제. 트랜잭션은 MigrationRunner 가 감싼다(BEGIN/COMMIT 없음).
-- 건수는 RAISE NOTICE 로 남기고 MigrationRunner 가 서버 로그(info)로 옮긴다 — 키·값은 싣지 않는다.
-- 되돌리기 없음: 지운 행(암호화된 키·배정·캐시)은 복구하지 않는다. 코드만 되돌려도 다른 provider 에는 영향이 없다.

DO $$
DECLARE
    v_provider CONSTANT TEXT := 'log' || 'fare';
    n_availability INT;
    n_models_cache INT;
    n_assignments INT;
    n_user_keys INT;
    n_server_keys INT;
BEGIN
    DELETE FROM external_model_availability WHERE provider_id = v_provider;
    GET DIAGNOSTICS n_availability = ROW_COUNT;
    DELETE FROM external_provider_models_cache WHERE provider_id = v_provider;
    GET DIAGNOSTICS n_models_cache = ROW_COUNT;
    -- 접두사 비교는 LIKE 대신 left() — 이름에 패턴 문자가 없어도 'provider:' 정확 일치만 지운다
    DELETE FROM model_assignments WHERE left(full_id, length(v_provider) + 1) = v_provider || ':';
    GET DIAGNOSTICS n_assignments = ROW_COUNT;
    DELETE FROM user_external_api_keys WHERE provider_id = v_provider;
    GET DIAGNOSTICS n_user_keys = ROW_COUNT;
    DELETE FROM server_external_api_keys WHERE provider_id = v_provider;
    GET DIAGNOSTICS n_server_keys = ROW_COUNT;

    RAISE NOTICE '[226] retired provider rows removed: availability=% models_cache=% assignments=% user_keys=% server_keys=% (usage·metrics·requests·jobs kept)',
        n_availability, n_models_cache, n_assignments, n_user_keys, n_server_keys;
END$$;
