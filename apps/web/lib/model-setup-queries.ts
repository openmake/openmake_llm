import type { QueryClient, QueryFilters } from "@tanstack/react-query";

/** 모델 배정·공급자 키에 따라 답이 바뀌는 조회의 표시 — `useQuery` 의 `meta` 에 싣는다. 같은 key 를 쓰는 곳에는 모두 싣는다. */
export const MODEL_SETUP_META = { dependsOnModelSetup: true } as const;

const DEPENDENTS: QueryFilters = { predicate: (q) => q.meta?.dependsOnModelSetup === true };

/**
 * 모델 배정이나 공급자 키를 저장한 뒤에 부른다. 보고 있지 않은 화면의 답은 지워, 돌아갔을 때 고치기 전의 "막힘" 이
 * 잠깐 보이지 않게 한다. 보고 있는 화면은 비우지 않고 다시 읽는다.
 */
export function refreshModelSetupDependents(queryClient: QueryClient): void {
  void queryClient.resetQueries({ ...DEPENDENTS, type: "inactive" });
  void queryClient.invalidateQueries({ ...DEPENDENTS, type: "active" });
}
