"use client";

import { useQuery } from "@tanstack/react-query";
import { CLIENT_TIMING } from "@/lib/config";
import { MODEL_SETUP_META } from "@/lib/model-setup-queries";
import { knowledgeApi } from "./api";
import { qk } from "./constants";

/**
 * 요청 사용자가 지금 Knowledge 를 쓸 수 있는가 — 단추를 누르기 전에 막힌 까닭을 보이는 데 쓴다.
 * 막혀 있는 동안에는 캐시를 믿지 않는다: 설정에서 배정하고 돌아오면(화면 이동·창 전환) 바로 다시 읽어 풀린다.
 */
export function useKnowledgeCapabilities(enabled = true) {
  return useQuery({
    queryKey: qk.capabilities(),
    queryFn: knowledgeApi.capabilities,
    retry: false,
    enabled,
    meta: MODEL_SETUP_META,
    staleTime: (q) => (q.state.data?.ready === false ? 0 : CLIENT_TIMING.QUERY_STALE_MS),
  }).data;
}
