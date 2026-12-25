// 임베딩 주·예비 서버가 같은 모델인지 견준다 — 두 서버에 같은 글을 보내 벡터의 차원과 코사인을 본다.
// 다른 모델이면 예비로 넘어간 동안 만든 벡터가 한 색인에 섞이고, 첫 색인이 틀린 차원으로 만들어질 수 있다.
//
//   node scripts/vllm/embed-pair-check.mjs <모델 이름>
//   환경 변수: BGE_VLLM_API_BASE · VLLM_API_KEY(주), BGE_STANDBY_API_BASE · BGE_STANDBY_API_KEY(예비)
//   끝 코드: 0 같다 · 3 다르다 · 4 답하지 않은 서버가 있어 견주지 못했다. 표준 출력은 까닭 한 줄 — 주소와 키는 적지 않는다.
//
// 부르는 곳: scripts/env/omk.sh litellm_standby_mismatch (게이트웨이 config 를 다시 만들 때)
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** 같은 모델로 보는 코사인의 아래 끝 — 같은 가중치라도 구현·양자화가 다르면 1 에서 조금 벗어난다(실측 0.9997~0.9999) */
export const MIN_COSINE = 0.999;
/** 서버마다 기다리는 시간 — 쉬던 서버가 모델을 올리는 시간까지. 둘을 함께 부르므로 전체도 이만큼이다 */
export const TIMEOUT_MS = 15_000;
/** 언어와 길이가 다른 글 — 한 글만 보면 다른 모델이 우연히 비슷할 수 있다 */
const TEXTS = ['연차 휴가는 1년에 15일이다.', 'The quarterly report is due on Friday.', '서버 점검 안내: 오늘 밤 11시부터 30분 동안 접속할 수 없습니다. 급한 문의는 담당자에게 연락해 주세요.'];

export const SAME = 0;
export const DIFFERENT = 3;
export const UNKNOWN = 4;

function cosine(a, b) {
  let dot = 0; let aa = 0; let bb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; }
  return dot / Math.sqrt(aa * bb);
}

/** 글마다 벡터 하나 — 답이 없거나 모양이 다르면 던진다 */
async function embed(server, model, timeoutMs) {
  const res = await fetch(`${server.base.replace(/\/+$/, '')}/embeddings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${server.key || 'unset'}` },
    body: JSON.stringify({ model, input: TEXTS }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const rows = (await res.json()).data;
  const vectors = TEXTS.map((_, i) => rows?.find((r) => r.index === i)?.embedding);
  if (!vectors.every((v) => Array.isArray(v) && v.length > 0 && v.every(Number.isFinite))) throw new Error('벡터가 아닌 답');
  return vectors;
}

/** 오류 글에는 주소가 들어갈 수 있다 — 갈래만 적는다 */
function reason(err) {
  if (err.name === 'TimeoutError') return '시간 초과';
  return /^(HTTP \d+|벡터가 아닌 답)$/.test(err.message) ? err.message : '연결 실패';
}

export async function comparePair({ main, standby, model, timeoutMs = TIMEOUT_MS }) {
  const [a, b] = await Promise.allSettled([embed(main, model, timeoutMs), embed(standby, model, timeoutMs)]);
  const silent = [['주', a], ['예비', b]].filter(([, r]) => r.status === 'rejected').map(([who, r]) => `${who} 서버 ${reason(r.reason)}`);
  if (silent.length > 0) return { code: UNKNOWN, detail: silent.join(', ') };
  const [da, db] = [a.value[0].length, b.value[0].length];
  if (a.value.some((v, i) => v.length !== b.value[i].length)) return { code: DIFFERENT, detail: `차원 ${da} · ${db}` };
  const low = Math.min(...a.value.map((v, i) => cosine(v, b.value[i])));
  // 영벡터의 코사인은 NaN 이다 — 같다고 보지 않는다
  return { code: low >= MIN_COSINE ? SAME : DIFFERENT, detail: `코사인 ${low.toFixed(4)}` };
}

// 링크를 지난 경로로 불러도 돈다 — import.meta.url 은 실제 경로다
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const e = process.env;
  const { code, detail } = await comparePair({
    model: process.argv[2],
    main: { base: e.BGE_VLLM_API_BASE, key: e.VLLM_API_KEY },
    standby: { base: e.BGE_STANDBY_API_BASE, key: e.BGE_STANDBY_API_KEY },
  });
  console.log(detail);
  process.exitCode = code;
}
