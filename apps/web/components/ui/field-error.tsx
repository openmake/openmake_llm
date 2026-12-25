/** 입력 칸 바로 아래의 오류 글 — 칸은 `aria-invalid` 와 `aria-describedby={id}` 로 이 글을 가리킨다. 글이 없으면 그리지 않는다 */
export function FieldError({ id, children }: { id: string; children?: string }) {
  if (!children) return null;
  return <p id={id} role="alert" className="mt-1 w-full text-xs text-danger">{children}</p>;
}
