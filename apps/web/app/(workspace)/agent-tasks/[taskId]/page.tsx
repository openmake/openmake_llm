import { notFound } from "next/navigation";
import { AgentTaskDetailScreen } from "@/components/agent-tasks/task-detail-screen";

/** 작업 id 로 받을 수 있는 최대 길이 — 이보다 긴 주소는 작업이 아니다 */
const TASK_ID_MAX_CHARS = 200;

/** 에이전트 작업 상세 — 계획 스테퍼·단계 안 승인·목표·산출물·방향 지시(시안 07). params 는 Promise(Next 16). */
export default async function Page({ params }: { params: Promise<{ taskId: string }> }) {
  const { taskId } = await params;
  if (!taskId || taskId.length > TASK_ID_MAX_CHARS) notFound();
  // 작업이 바뀌면(체크포인트 분기 등) 새로 그린다 — 이전 작업의 파일·편집·분기 선택이 남지 않게.
  return <AgentTaskDetailScreen key={taskId} taskId={taskId} />;
}
