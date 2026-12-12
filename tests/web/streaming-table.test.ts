/**
 * 흐르는 답의 덜 온 표 감추기(lib/streaming-table) — 머리만 온 표 줄만 감추고, 표가 됐거나 표가 아닌 `|` 줄 ·
 * 코드 블록 안의 `|` 줄은 그대로 둔다.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { hidePendingTableTail as hide } from '../../apps/web/lib/streaming-table';

const lead = '앞 단락이에요.\n\n';

test('머리 줄이 오는 중 · 머리만 다 왔을 때 · 구분 줄이 덜 왔을 때는 감춘다', () => {
  assert.equal(hide(`${lead}| 상황 | 첫`), lead);
  assert.equal(hide(`${lead}| 상황 | 첫 토큰 지연 |`), lead);
  assert.equal(hide(`${lead}| 상황 | 첫 토큰 지연 |\n`), lead);
  assert.equal(hide(`${lead}| 상황 | 첫 토큰 지연 | 메모리 |\n|---|--`), lead, '칸 수가 모자란 구분 줄');
  assert.equal(hide(`${lead}| 상황 | 첫 토큰 지연 |\n|`), lead);
  assert.equal(hide('| 상황 | 첫'), '', '본문이 표로 시작해도');
});

test('표가 된 묶음은 그대로 — 구분 줄이 끝났거나 칸 수만큼 왔으면 덜 온 행도 행으로', () => {
  const t = `${lead}| 상황 | 지연 |\n|---|---|`;
  assert.equal(hide(t), t, '칸 수만큼 온 구분 줄 — 줄바꿈 전이라도 표');
  assert.equal(hide(`${t}\n`), `${t}\n`);
  assert.equal(hide(`${t}\n| 긴 공통`), `${t}\n| 긴 공통`);
  const aligned = `${lead}| a | b | c |\n|:--|:-:|--:|\n| 1 | 2 | 3 |\n`;
  assert.equal(hide(aligned), aligned);
});

test('표가 아닌 `|` 줄 · 코드 블록 안 · 끝이 아닌 줄은 건드리지 않는다', () => {
  const notTable = `${lead}| 이건 인용처럼 쓴 글\n이어지는 글`;
  assert.equal(hide(notTable), notTable, '끝 묶음이 아니다');
  const second = `${lead}| 이건 표가 아님\n| 둘째 줄도 글`;
  assert.equal(hide(second), second, '둘째 줄에 구분 줄이 될 수 없는 글자 — 표가 아니다');
  const secondDone = `${lead}| 이건 표가 아님\n| 둘째 줄\n`;
  assert.equal(hide(secondDone), secondDone);
  const fenced = `${lead}\`\`\`bash\n| grep foo`;
  assert.equal(hide(fenced), fenced, '``` 코드 블록 안');
  const tilde = `${lead}~~~\n| a | b |\n`;
  assert.equal(hide(tilde), tilde, '~~~ 코드 블록 안');
  const closed = `${lead}\`\`\`\ncode\n\`\`\`\n\n| 상황 |`;
  assert.equal(hide(closed), `${lead}\`\`\`\ncode\n\`\`\`\n\n`, '닫힌 코드 블록 뒤의 머리 줄은 감춘다(앞 원문은 그대로)');
  assert.equal(hide('그냥 글'), '그냥 글');
  assert.equal(hide(''), '');
});
