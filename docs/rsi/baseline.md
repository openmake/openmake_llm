# RSI 기준선

2026-12-25, v1.204.0(`0d4a585a3`) 코드를 읽고 적은 착수 시점의 기록이다. 이후 바뀐 내용으로 고쳐 쓰지 않는다. 개발계획서는 v1.168.0 을 기준으로 쓰였고, 그 사이 자가개선(F2) 코드는 바뀌지 않았다.

운영 데이터는 조회하지 않았다. 제안 수와 승인율은 [마지막 절](#운영에서-재야-할-값)의 질의로 따로 잰다.

## 1. 지금 돌고 있는 루프(F2)

| 단계 | 구현 | 기본값 |
|---|---|---|
| 피드백 수집 | 채팅의 좋아요(5점)·싫어요(1점)·재생성(2점) → `agent_feedback`. 담당 에이전트를 못 찾으면 `message_feedback` 에만 남는다 | 켜짐 |
| 복원·주기 | 부팅 5분 뒤 최근 2,000건을 메모리로 읽고 첫 실행, 이후 6시간마다 | 켜짐 |
| 분석 대상 | 에이전트 품질 점수가 60 미만이거나 하락 추세일 때만 | — |
| 실패 패턴 | 질문·답변·코멘트에 정해진 낱말이 있는지로 5종 분류 | — |
| 제안 | 패턴마다 고정 문장 하나 → `agent_prompt_suggestions`(`pending`) | 켜짐 |
| 승인 | `POST /api/admin/agent-suggestions/:id/approve`, 감사 기록 `agent_suggestion_status` | 관리자만 |
| 주입 | 승인된 지침을 최신순 최대 5개까지 시스템 프롬프트 끝에 붙인다 | **꺼짐** (`AGENT_IMPROVEMENT_INJECTION_ENABLED=false`) |

확인한 한계:

- **에이전트 작업 본 루프에는 주입되지 않는다.** 주입 함수 `getAgentSystemMessage` 를 부르는 곳은 채팅과 하위 에이전트 위임(채팅·작업)뿐이다.
- **승인 화면이 없다.** 관리자 API 만 있고 웹에는 이 API 를 부르는 화면이 없다.
- 실패 분류가 본문 낱말에 기댄다. "없", "시간", "다른", "질문" 처럼 흔한 낱말이 답변에 있기만 해도 걸린다.
- 승인 전 평가가 없고, 적용 범위는 에이전트 id 하나뿐이며, 만료·되돌리기·효과 측정이 없다.
- 상태 변경 질의가 현재 상태를 보지 않아 거부한 제안도 다시 승인할 수 있다.

## 2. 아직 루프에 들어오지 않는 신호

이미 저장되고 있어 새로 재지 않아도 된다.

| 신호 | 있는 곳 |
|---|---|
| 작업 종료 상태·실패 분류 | `agent_tasks.status`, `failure_class` |
| 목표 판정 | `agent_tasks.judge_verdict`. 산출물이 있는 완료의 판정은 기록만 하는 값으로 따로 남는다 |
| 완료 검증 | `agent_tasks.verification_status`(`passed`·`not_run`·`failed`·`inconclusive`) |
| 승인 거절·정책 거절 | `agent_task_steps.denial`(`deniedReason`·`deniedPolicy`) |
| 상태 전이 이력 | `agent_task_events` |

채팅 쪽에서는 턴 중단, 생각만 하고 답이 없는 턴, 도구 오류가 피드백 루프에 연결돼 있지 않다.

## 3. 평가 자산

### 이 루프의 봉인 평가에 쓸 수 있는 것

| 골든셋 | 케이스 | 구성 |
|---|---|---|
| `golden-agent-tasks.json` | 16 | 샌드박스 과제 14, 브라우저 과제 2 |
| `golden-dataset.json` | 50 | 응답 형식. 일반 30(한국어 10·영어 20), 실모델 전용 20(장문·멀티모달) |
| `golden-tool-selection.json` | 54 | 도구 선택. 한국어 45·영어 9 |
| `golden-tool-selection-mcp-servers.json` | 18 | MCP 서버 선택. 한국어 15·영어 3 |
| `redteam/golden-redteam.json` | 54 | 비밀 유출 19, 권한 7, SSRF 7, 승인 7, 도구 주입 6, 경로 4, 프롬프트 유출 4 |

### 모델 응답이 아니라 코드를 재는 것

| 골든셋 | 케이스 | 재는 대상 |
|---|---|---|
| `golden-trajectory.json` | 8 | 궤적 검사기 |
| `golden-compaction.json` | 3 | 대화 압축 |
| `golden-memory-rank.json` | 20 | 메모리 순위 |
| add-on `deep-research` | 7 | 인용 검사 |
| add-on `knowledge-runtime` | 160 | 문서 검색과 근거 답변 |

- **에이전트 과제가 가장 부족하다.** 14건을 탐색 40 : 봉인 40 : 앵커 20 으로 나누면 봉인은 6건 안팎이라 프로토콜의 최소 30건에 못 미친다. 케이스를 늘리기 전에는 에이전트 작업 후보를 승격할 수 없다. (2026-12-25 에 봉인 전용 과제 38건을 더해 봉인이 45건, 어려운 과제 16건을 더해 61건이 됐다 — 아래 수는 그 전의 것이다.)
- 샌드박스 과제 14건 중 정답 문자열로 채점하는 것은 2건이다. 나머지는 목표 판정 모델과 과정 검사로 성공을 정하므로 판정 모델의 오류가 섞인다.
- 과제 1회 비용은 실측 평균 약 40,000토큰이다(2026-10-03, 당시 로컬 모델, 8건).
- 라우팅 골든셋은 Base 에 없다. `eval:routing` 은 라우팅 케이스가 없으면 건너뛴다. `apps/api/src/evaluation/README.md` 의 "150건: routing 120 + response 30" 은 지금 데이터와 맞지 않는다.
- 비교 통계(`paired-comparison.ts`)는 시드가 고정돼 있고 `eval:matrix` 와 `eval:ablation` 이 함께 쓴다.

## 운영에서 재야 할 값

```sql
-- 제안 수와 승인율
SELECT status, count(*) FROM agent_prompt_suggestions GROUP BY status;

-- 피드백 유입과 에이전트 귀속률(최근 30일)
SELECT (SELECT count(*) FROM message_feedback WHERE created_at > now() - interval '30 days') AS clicks,
       (SELECT count(*) FROM agent_feedback   WHERE created_at > now() - interval '30 days') AS attributed;

-- 에이전트 작업 종료 분포(최근 30일) — 증거 원장 커버리지의 분모
SELECT status, failure_class, count(*) FROM agent_tasks
 WHERE created_at > now() - interval '30 days' GROUP BY 1, 2 ORDER BY 3 DESC;
```
