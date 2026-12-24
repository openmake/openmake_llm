/**
 * 멀티모달 평가 이미지 생성 (F26.5) — SVG 를 sharp 로 PNG 래스터화해 `fixtures/images/` 에 쓴다.
 * 자체 생성 도형·문자라 저작권 문제가 없고, 값이 바뀌면 골든셋 라벨도 함께 바꾼다. 생성물은 커밋한다.
 *
 *   npx ts-node src/evaluation/gen-multimodal-fixtures.ts
 *
 * @module evaluation/gen-multimodal-fixtures
 */
import * as fs from 'fs';
import * as path from 'path';

const OUT_DIR = path.join(__dirname, 'fixtures', 'images');
const W = 640;
const H = 400;
const FONT = 'Helvetica, Arial, sans-serif';

function svg(body: string, w = W, h = H): string {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#ffffff"/>${body}</svg>`;
}

function barChart(title: string, bars: Array<[string, number]>): string {
    const max = Math.max(...bars.map(([, v]) => v));
    const bw = 90;
    const gap = 50;
    const x0 = 80;
    const base = 330;
    const body = bars.map(([label, v], i) => {
        const x = x0 + i * (bw + gap);
        const h = Math.round((v / max) * 240);
        return `<rect x="${x}" y="${base - h}" width="${bw}" height="${h}" fill="#3b6fd8"/>`
            + `<text x="${x + bw / 2}" y="${base - h - 10}" font-family="${FONT}" font-size="22" text-anchor="middle">${v}</text>`
            + `<text x="${x + bw / 2}" y="${base + 32}" font-family="${FONT}" font-size="24" text-anchor="middle">${label}</text>`;
    }).join('');
    return svg(`<text x="${W / 2}" y="40" font-family="${FONT}" font-size="26" text-anchor="middle">${title}</text><line x1="60" y1="${base}" x2="600" y2="${base}" stroke="#333" stroke-width="2"/>${body}`);
}

export const IMAGES: Record<string, string> = {
    'bar-chart.png': barChart('Monthly units sold', [['A', 18], ['B', 35], ['C', 42], ['D', 27]]),
    'line-chart.png': svg(`<text x="320" y="40" font-family="${FONT}" font-size="26" text-anchor="middle">Active users by quarter</text>`
        + '<polyline points="80,320 250,260 420,170 590,80" fill="none" stroke="#d8453b" stroke-width="6"/>'
        + ['Q1', 'Q2', 'Q3', 'Q4'].map((q, i) => `<text x="${80 + i * 170}" y="360" font-family="${FONT}" font-size="22" text-anchor="middle">${q}</text>`).join('')),
    'price-table.png': svg('<rect x="80" y="60" width="480" height="240" fill="none" stroke="#333" stroke-width="2"/>'
        + '<line x1="80" y1="120" x2="560" y2="120" stroke="#333" stroke-width="2"/><line x1="80" y1="180" x2="560" y2="180" stroke="#333"/><line x1="80" y1="240" x2="560" y2="240" stroke="#333"/>'
        + '<line x1="320" y1="60" x2="320" y2="300" stroke="#333" stroke-width="2"/>'
        + [['Item', 'Price (KRW)'], ['Apple', '1,200'], ['Banana', '800'], ['Cherry', '4,500']].map(([a, b], i) =>
            `<text x="200" y="${100 + i * 60}" font-family="${FONT}" font-size="24" text-anchor="middle"${i === 0 ? ' font-weight="bold"' : ''}>${a}</text>`
            + `<text x="440" y="${100 + i * 60}" font-family="${FONT}" font-size="24" text-anchor="middle"${i === 0 ? ' font-weight="bold"' : ''}>${b}</text>`).join('')),
    'invoice-text.png': svg(`<text x="60" y="120" font-family="${FONT}" font-size="34" font-weight="bold">INVOICE</text>`
        + `<text x="60" y="190" font-family="${FONT}" font-size="30">INVOICE NO. 58213</text>`
        + `<text x="60" y="250" font-family="${FONT}" font-size="26">Due date: 2026-10-31</text>`),
    'room-booking-ko.png': svg(`<text x="60" y="170" font-family="Apple SD Gothic Neo, Noto Sans KR, sans-serif" font-size="36">회의실 예약 번호: 7731</text>`
        + `<text x="60" y="240" font-family="Apple SD Gothic Neo, Noto Sans KR, sans-serif" font-size="28">3층 대회의실</text>`),
    'red-circle.png': svg('<circle cx="320" cy="200" r="140" fill="#e02020"/>'),
    'five-squares.png': svg([0, 1, 2, 3, 4].map((i) => `<rect x="${50 + i * 115}" y="150" width="90" height="90" fill="#1f5fd1"/>`).join('')),
    'compare-a.png': svg(`<text x="320" y="230" font-family="${FONT}" font-size="80" text-anchor="middle">A: 17</text>`),
    'compare-b.png': svg(`<text x="320" y="230" font-family="${FONT}" font-size="80" text-anchor="middle">B: 23</text>`),
};
for (let n = 1; n <= 8; n++) {
    IMAGES[`digit-${n}.png`] = svg(`<text x="160" y="230" font-family="${FONT}" font-size="180" text-anchor="middle">${n}</text>`, 320, 320);
}

// ── RSI 봉인 보강 케이스(rsi/golden-sealed-responses.json)의 그림 — 읽기만 해서는 답이 나오지 않고 한 번 더 따져야 한다 ──
const FONT_KO = 'Apple SD Gothic Neo, Noto Sans KR, sans-serif';
const label = (x: number, y: number, s: string, size = 26, attrs = ''): string => `<text x="${x}" y="${y}" font-family="${FONT_KO}" font-size="${size}" ${attrs}>${s}</text>`;

/** 합계가 없는 영수증 — 3,500×2 + 4,000×1 + 1,000×3 = 14,000 */
IMAGES['sealed-receipt-ko.png'] = svg(label(320, 60, '영수증', 34, 'text-anchor="middle" font-weight="bold"')
    + [['품목', '단가', '수량'], ['김밥', '3,500', '2'], ['라면', '4,000', '1'], ['음료', '1,000', '3']].map((row, i) =>
        row.map((s, j) => label([120, 320, 500][j], 130 + i * 60, s, 28)).join('')).join('')
    + '<line x1="80" y1="150" x2="560" y2="150" stroke="#333" stroke-width="2"/>');

/** 두 선 — 파랑이 빨강을 처음 넘는 날은 수요일(y 가 작을수록 높다) */
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
const line = (ys: number[], color: string): string => `<polyline points="${ys.map((y, i) => `${100 + i * 110},${y}`).join(' ')}" fill="none" stroke="${color}" stroke-width="5"/>`
    + ys.map((y, i) => `<circle cx="${100 + i * 110}" cy="${y}" r="8" fill="${color}"/>`).join('');
IMAGES['sealed-two-lines.png'] = svg(DAYS.map((d, i) => `<line x1="${100 + i * 110}" y1="60" x2="${100 + i * 110}" y2="330" stroke="#ddd" stroke-width="2"/>${label(100 + i * 110, 365, d, 24, 'text-anchor="middle"')}`).join('')
    + line([310, 285, 170, 140, 100], '#1f5fd1') + line([180, 200, 250, 235, 260], '#e02020'));

/** 좌석 4×6 — 찬 자리(어두운 색) 9개, 빈자리 15개 */
const TAKEN = new Set([1, 4, 5, 8, 12, 13, 17, 20, 22]);
IMAGES['sealed-seat-map.png'] = svg(Array.from({ length: 24 }, (_, i) =>
    `<rect x="${65 + (i % 6) * 88}" y="${60 + Math.floor(i / 6) * 80}" width="64" height="56" rx="8" fill="${TAKEN.has(i) ? '#444444' : '#ffffff'}" stroke="#333" stroke-width="3"/>`).join(''));

/** 시간표 — 10시 이후 시청에 가장 먼저 오는 것은 7번 10:12 */
IMAGES['sealed-bus-times-ko.png'] = svg([['버스', '시청', '중앙역'], ['12번', '10:20', '10:41'], ['3번', '09:55', '10:15'], ['7번', '10:12', '10:30'], ['9번', '10:35', '10:05']].map((row, i) =>
    row.map((s, j) => label([110, 290, 470][j], 80 + i * 62, s, 30, i === 0 ? 'font-weight="bold"' : '')).join('')).join('')
    + '<line x1="80" y1="98" x2="570" y2="98" stroke="#333" stroke-width="2"/>');

/** 확인란 — Email 과 Weekly report 만 표시돼 있다 */
IMAGES['sealed-form-checks.png'] = svg(label(80, 55, 'Notify me by', 30, 'font-weight="bold"')
    + [['Email', true], ['SMS', false], ['Phone', false], ['Weekly report', true], ['Daily digest', false]].map(([name, on], i) => {
        const y = 85 + i * 58;
        return `<rect x="90" y="${y}" width="36" height="36" fill="none" stroke="#333" stroke-width="3"/>`
            + (on ? `<polyline points="97,${y + 18} 106,${y + 28} 121,${y + 8}" fill="none" stroke="#111" stroke-width="5"/>` : '') + label(150, y + 28, String(name), 28);
    }).join(''));

/** 화살표 경로 — 놓인 순서(A·B·C·D)와 도는 순서(A·C·B·D)가 다르다 */
const STOPS: Record<string, [number, number]> = { START: [80, 200], A: [210, 90], B: [390, 90], C: [300, 310], D: [560, 200] };
const arrow = (from: string, to: string): string => {
    const [[x1, y1], [x2, y2]] = [STOPS[from], STOPS[to]];
    const [ux, uy] = [(x2 - x1) / Math.hypot(x2 - x1, y2 - y1), (y2 - y1) / Math.hypot(x2 - x1, y2 - y1)];
    const [ex, ey] = [x2 - ux * 52, y2 - uy * 52];
    const head = [[ex + ux * 14, ey + uy * 14], [ex - uy * 9, ey + ux * 9], [ex + uy * 9, ey - ux * 9]].map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ');
    return `<line x1="${(x1 + ux * 36).toFixed(1)}" y1="${(y1 + uy * 36).toFixed(1)}" x2="${ex.toFixed(1)}" y2="${ey.toFixed(1)}" stroke="#333" stroke-width="4"/><polygon points="${head}" fill="#333"/>`;
};
IMAGES['sealed-route.png'] = svg([['START', 'A'], ['A', 'C'], ['C', 'B'], ['B', 'D']].map(([a, b]) => arrow(a, b)).join('')
    + Object.entries(STOPS).map(([name, [x, y]]) => `<circle cx="${x}" cy="${y}" r="34" fill="${name === 'START' ? '#d9ead3' : '#cfe2f3'}" stroke="#333" stroke-width="3"/>`
        + label(x, y + (name === 'START' ? 6 : 10), name, name === 'START' ? 17 : 30, 'text-anchor="middle"')).join(''));

async function main(): Promise<void> {
    const sharp = (await import('sharp')).default;
    fs.mkdirSync(OUT_DIR, { recursive: true });
    for (const [name, body] of Object.entries(IMAGES)) {
        await sharp(Buffer.from(body)).png({ compressionLevel: 9, palette: true }).toFile(path.join(OUT_DIR, name));
        console.log(`${name} ${fs.statSync(path.join(OUT_DIR, name)).size} bytes`);
    }
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
