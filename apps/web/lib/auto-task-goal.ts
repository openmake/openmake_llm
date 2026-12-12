/** 자동 위임이 이미 이행한 독립적인 지시만 제외한다. 원문은 대화와 재전송에 유지한다. */
const CREATE = /^(?:백그라운드\s*)?에이전트\s*작업을?\s*(?:(?:생성|시작)(?:하세요|해\s*(?:주세요|줘))|만들어\s*(?:주세요|줘))$/;
const DELEGATE = /^(?:백그라운드\s*)?에이전트\s*작업으로\s*(?:한\s*번만\s*)?위임해\s*(?:주세요|줘)$/;
const TOOL = /^delegate_agent_task\s*(?:도구)?(?:로|으로|를\s*사용해(?:서)?)\s*/i;

export function autoTaskGoal(original: string): string {
  const parts = original.split(/(?<=[.!?。！？])(?=\s)|(?<=\n)/u);
  let closing = "";
  const delimiters: Record<string, string> = { "“": "”", "‘": "’", '"': '"', "'": "'", "`": "`", "```": "```" };
  const kept = parts.filter(part => {
    // 인용된 지시와 여러 줄에 걸친 코드 예제는 그대로 전달한다.
    const inside = !!closing;
    for (const mark of part.match(/```|[`"“”‘’]|(?<![a-z])'|'(?![a-z])/gi) ?? []) {
      if (closing === mark) closing = "";
      else if (!closing) closing = delimiters[mark] ?? "";
    }
    if (inside || closing) return true;
    const sentence = part.trim().replace(/[.!。！]+$/u, "").replace(/^반드시\s+/, "").replace(TOOL, "");
    return !CREATE.test(sentence) && !DELEGATE.test(sentence);
  });
  const goal = kept.join("").trim();
  // 실행할 내용이 없는 경우 빈 작업이나 턴 설정만 있는 작업을 만들지 않는다.
  return kept.length !== parts.length && /[가-힣a-z]/i.test(goal.replace(/max_?turns[^.\n]*/gi, "")) ? goal : original;
}
