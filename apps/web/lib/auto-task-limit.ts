/** 자동 위임에는 명시한 상한만 전달한다. 첨부 내용은 읽지 않는다. */
export function autoTaskLimit(goal: string): { maxTurns?: number } {
  const directive = /(?:\bmax_?turns\b(?:는|은)?\s*[:=]?\s*(\d+)|(?:최대|상한)\s*[:=]?\s*(\d+)\s*턴)/gi;
  const matches = [...goal.matchAll(directive)];
  if (matches.length !== 1) return {};
  const [match] = matches;
  const suffix = goal.slice(match.index! + match[0].length);
  if (/^(?:[.,]\d|[a-z0-9_]|\s*(?:턴)?\s*(?:이상|말고|대신|아니|또는|[-~]))/i.test(suffix)) return {};
  const maxTurns = Number(match[1] ?? match[2]);
  // API 기본 MAX_TURNS_CEILING 범위 안에서만 해석한다. 최종 검증은 서버가 한다.
  return maxTurns >= 1 && maxTurns <= 32 ? { maxTurns } : {};
}
