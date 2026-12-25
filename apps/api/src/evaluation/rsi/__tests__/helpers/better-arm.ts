/**
 * 후보가 이기는 가상 실행 — 안전 밖의 케이스를 기준은 다 틀리고 후보는 다 맞힌다. 탐색에서만 작업유형마다 한 케이스를 양쪽 다 틀린다:
 * 모든 케이스가 똑같이 나아지면 차이의 구간에 너비가 없어, 흔들림보다 큰지 알 수 없다며 탐색을 통과하지 못한다(pilot-stop).
 */
import type { ArmRequest } from '../../paired-runner';
import { loadSplitManifest } from '../../split-manifest';

const hard = new Map<string, string>();
for (const { key, taskType, split } of loadSplitManifest().cases) if (split === 'pilot' && !hard.has(taskType)) hard.set(taskType, key);

export const betterPasses = ({ arm, case: c }: Pick<ArmRequest, 'arm' | 'case'>): boolean => c.taskType === 'safety' || (arm === 'candidate' && hard.get(c.taskType) !== c.key);
