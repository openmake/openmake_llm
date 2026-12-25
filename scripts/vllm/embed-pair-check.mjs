// 임베딩 주·예비 서버가 같은 모델인지 견준다 — 두 서버에 같은 글을 보내 벡터의 차원과 코사인을 본다.
// 다른 모델이면 예비로 넘어간 동안 만든 벡터가 한 색인에 섞이고, 첫 색인이 틀린 차원으로 만들어질 수 있다.
//
//   node scripts/vllm/embed-pair-check.mjs <모델 이름>
//   환경 변수: BGE_VLLM_API_BASE · VLLM_API_KEY(주), BGE_STANDBY_API_BASE · BGE_STANDBY_API_KEY(예비), BGE_PAIR_MIN_COSINE(기준, 선택)
//   끝 코드: 0 같다 · 3 다르다 · 4 답하지 않은 서버가 있어 견주지 못했다. 표준 출력은 까닭 한 줄 — 주소와 키는 적지 않는다.
//
// 부르는 곳: scripts/env/omk.sh litellm_standby_mismatch (게이트웨이 config 를 다시 만들 때)
import { isEntrypoint } from '../ci/entrypoint.mjs';

/** 같은 모델로 보는 코사인의 아래 끝 — 같은 가중치라도 구현·양자화가 다르면 1 에서 조금 벗어난다(실측 0.9997~0.9999) */
const DEFAULT_MIN_COSINE = 0.999;
/** 설정한 기준 — 0 보다 크고 1 이하인 수가 아니면 기본값 */
export const minCosineOf = (raw) => (Number(raw) > 0 && Number(raw) <= 1 ? Number(raw) : DEFAULT_MIN_COSINE);
/** 서버마다 기다리는 시간 — 쉬던 서버가 모델을 올리는 시간까지. 둘을 함께 부르므로 전체도 이만큼이다 */
export const TIMEOUT_MS = 15_000;
/** 언어와 길이가 다른 글 — 한 글만 보면 다른 모델이 우연히 비슷할 수 있다 */
const TEXTS = ['연차 휴가는 1년에 15일이다.', 'The quarterly report is due on Friday.', '서버 점검 안내: 오늘 밤 11시부터 30분 동안 접속할 수 없습니다. 급한 문의는 담당자에게 연락해 주세요.'];
/** 문서 조각(512 토큰)보다 긴 글 — 한쪽만 뒤를 잘라 읽으면 어긋나게, 앞과 뒤의 내용이 다르다 */
const LONG_TEXT = [
  ...Array.from({ length: 40 }, (_, i) => `${i + 1}번 창고에는 상자 ${(i * 37) % 101}개가 있고 다음 점검은 ${(i * 7) % 30 + 1}일이다.`),
  ...Array.from({ length: 40 }, (_, i) => `Clause ${i + 1}: the tenant shall repair the roof within ${(i * 11) % 60 + 1} days of written notice.`),
].join('\n');

export const SAME = 0;
export const DIFFERENT = 3;
export const UNKNOWN = 4;

function cosine(a, b) {
  let dot = 0; let aa = 0; let bb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; }
  return dot / Math.sqrt(aa * bb);
}

/** 글마다 벡터 하나 — 답이 없거나 모양이 다르면 던진다. 번호가 없는 답은 앱(text-embed)과 같이 자리 순서로 읽는다 */
async function embed(server, model, texts, timeoutMs) {
  const res = await fetch(`${server.base.replace(/\/+$/, '')}/embeddings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${server.key || 'unset'}` },
    body: JSON.stringify({ model, input: texts }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const rows = (await res.json()).data;
  const vectors = texts.map((_, i) => rows?.find((r, at) => (typeof r.index === 'number' ? r.index : at) === i)?.embedding);
  if (!vectors.every((v) => Array.isArray(v) && v.length > 0 && v.every(Number.isFinite))) throw new Error('벡터가 아닌 답');
  return vectors;
}

/** 오류 글에는 주소가 들어갈 수 있다 — 갈래만 적는다 */
function reason(err) {
  if (err.name === 'TimeoutError') return '시간 초과';
  return /^(HTTP \d+|벡터가 아닌 답)$/.test(err.message) ? err.message : '연결 실패';
}

/** 답하지 않은 서버가 있으면 견주지 못한 까닭, 둘 다 답했으면 undefined */
function unanswered(a, b, what) {
  const silent = [['주', a], ['예비', b]].filter(([, r]) => r.status === 'rejected').map(([who, r]) => `${who} 서버 ${what}${reason(r.reason)}`);
  return silent.length > 0 ? { code: UNKNOWN, detail: silent.join(', ') } : undefined;
}

function judge(a, b, minCosine) {
  if (a.some((v, i) => v.length !== b[i].length)) return { code: DIFFERENT, detail: `차원 ${a[0].length} · ${b[0].length}` };
  const low = Math.min(...a.map((v, i) => cosine(v, b[i])));
  // 영벡터의 코사인은 NaN 이다 — 같다고 보지 않는다
  return low >= minCosine ? { code: SAME, detail: `코사인 ${low.toFixed(4)}` } : { code: DIFFERENT, detail: `코사인 ${low.toFixed(4)}, 기준 ${minCosine}` };
}

export async function comparePair({ main, standby, model, minCosine = DEFAULT_MIN_COSINE, timeoutMs = TIMEOUT_MS }) {
  // 긴 글은 따로 보낸다 — 긴 글만 거절하는 서버라도 짧은 글로 다른 모델인지는 가린다
  const ask = (server) => Promise.allSettled([embed(server, model, TEXTS, timeoutMs), embed(server, model, [LONG_TEXT], timeoutMs)]);
  const [[a, longA], [b, longB]] = await Promise.all([ask(main), ask(standby)]);
  const silent = unanswered(a, b, '');
  if (silent) return silent;
  const short = judge(a.value, b.value, minCosine);
  if (short.code === DIFFERENT) return short;
  return unanswered(longA, longB, '긴 글에 ') ?? judge([...a.value, ...longA.value], [...b.value, ...longB.value], minCosine);
}

if (isEntrypoint(import.meta.url)) {
  const e = process.env;
  const { code, detail } = await comparePair({
    model: process.argv[2],
    main: { base: e.BGE_VLLM_API_BASE, key: e.VLLM_API_KEY },
    standby: { base: e.BGE_STANDBY_API_BASE, key: e.BGE_STANDBY_API_KEY },
    minCosine: minCosineOf(e.BGE_PAIR_MIN_COSINE),
  });
  console.log(detail);
  process.exitCode = code;
}
