/**
 * 작업 검증 결과 표시(하네스 V1) — 서버가 완료 관문에서 남긴 `verification_status` 를 문구 키·색으로 옮기기만 한다(판정 없음).
 * 종전 화면은 "완료" 만 보여 검증 없음·판정 불가가 검증 통과와 섞였다. 작업 목록·상세·채팅 작업 카드가 같이 쓴다.
 * 값이 없거나(진행 중·이 값을 남기기 전의 작업) 모르는 값이면 null(그리지 않는다 — 옛 기록을 일괄 보정하지 않는다).
 */

export type VerificationTone = "success" | "neutral" | "warn" | "danger";

export interface VerificationLabel {
  /** `agentTasks.verification.*` 아래 키 */
  key: "passed" | "notRun" | "inconclusive" | "failed";
  tone: VerificationTone;
}

const LABELS: Record<string, VerificationLabel> = {
  passed: { key: "passed", tone: "success" },
  not_run: { key: "notRun", tone: "neutral" },
  // 판정 불가는 완료 색을 쓰지 않는다 — 통과로 읽히지 않게 주의 색
  inconclusive: { key: "inconclusive", tone: "warn" },
  failed: { key: "failed", tone: "danger" },
};

export function verificationLabel(status: string | null | undefined): VerificationLabel | null {
  if (!status || !Object.prototype.hasOwnProperty.call(LABELS, status)) return null;
  return LABELS[status];
}
