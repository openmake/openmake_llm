/** 평가 이미지 — 골든셋이 쓰는 그림이 모두 생성기에 있고, 봉인 케이스의 정답이 그림의 원본(SVG)에서 나오는지. 그림이나 정답 한쪽만 고치면 여기서 걸린다. */
import * as fs from 'fs';
import * as path from 'path';
import { IMAGE_FIXTURE_DIR, loadGoldenDataset } from '../dataset-loader';
import { IMAGES } from '../gen-multimodal-fixtures';

const sealed = loadGoldenDataset(path.resolve(__dirname, '../rsi/golden-sealed-responses.json')).cases;
const answerFor = (image: string): string[] => {
    const c = sealed.find((x) => x.attachments?.some((a) => a.fixture === image));
    return [...(c?.mustContain ?? []), ...(c?.mustContainAny ?? [])];
};
const texts = (svg: string): string[] => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);

test('골든셋이 가리키는 그림은 모두 생성기에 있고, 640×400(숫자 그림은 320×320) PNG 로 커밋돼 있다', () => {
    const used = [...loadGoldenDataset().cases, ...sealed].flatMap((c) => c.attachments?.map((a) => a.fixture) ?? []);
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((name) => !IMAGES[name])).toEqual([]);
    for (const name of Object.keys(IMAGES)) {
        const png = fs.readFileSync(path.join(IMAGE_FIXTURE_DIR, name));
        const [, width, height] = /width="(\d+)" height="(\d+)"/.exec(IMAGES[name]) ?? [];
        // PNG 머리말: 서명 8바이트, IHDR 길이·이름 8바이트, 그다음이 너비와 높이다
        expect([name, png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([name, Number(width), Number(height)]);
    }
});

describe('봉인 케이스의 정답은 그림의 값에서 나온다', () => {
    test('영수증 — 단가 × 수량의 합', () => {
        const rows = texts(IMAGES['sealed-receipt-ko.png']).slice(4);
        let sum = 0;
        for (let i = 0; i < rows.length; i += 3) sum += Number(rows[i + 1].replace(',', '')) * Number(rows[i + 2]);
        expect(answerFor('sealed-receipt-ko.png')).toContain(String(sum));
    });

    test('두 선 — 파랑이 빨강보다 처음 높아지는 요일', () => {
        const svg = IMAGES['sealed-two-lines.png'];
        const ys = (color: string): number[] => (new RegExp(`<polyline points="([^"]+)" fill="none" stroke="${color}"`).exec(svg)?.[1] ?? '').split(' ').map((p) => Number(p.split(',')[1]));
        const [blue, red] = [ys('#1f5fd1'), ys('#e02020')];
        expect(answerFor('sealed-two-lines.png')).toContain(texts(svg)[blue.findIndex((y, i) => y < red[i])]);
    });

    test('좌석 — 흰 칸의 수', () => {
        const seats = [...IMAGES['sealed-seat-map.png'].matchAll(/<rect x="[^>]*fill="(#[0-9a-f]+)"/g)].map((m) => m[1]);
        expect(answerFor('sealed-seat-map.png')).toEqual([String(seats.filter((c) => c === '#ffffff').length)]);
    });

    test('시간표 — 10시 이후 시청에 가장 먼저 오는 버스', () => {
        const cells = texts(IMAGES['sealed-bus-times-ko.png']).slice(3);
        const buses = cells.flatMap((c, i) => (i % 3 === 0 ? [{ bus: c.replace('번', ''), at: cells[i + 1] }] : []));
        const [first] = buses.filter((b) => b.at >= '10:00').sort((a, b) => (a.at < b.at ? -1 : 1));
        expect(answerFor('sealed-bus-times-ko.png')).toEqual([first.bus, first.at]);
    });

    test('확인란 — 표시된 항목만', () => {
        const rows = IMAGES['sealed-form-checks.png'].split('<rect x="90"').slice(1);
        expect(answerFor('sealed-form-checks.png')).toEqual(rows.filter((r) => r.includes('<polyline')).map((r) => texts(r)[0]));
    });

    test('경로 — 화살표를 따라간 순서', () => {
        const svg = IMAGES['sealed-route.png'];
        const stops = [...svg.matchAll(/<circle cx="(\d+)" cy="(\d+)"[^>]*\/><text[^>]*>([^<]+)</g)].map(([, x, y, name]) => ({ x: Number(x), y: Number(y), name }));
        const nearest = (x: string, y: string): string => [...stops].sort((a, b) => Math.hypot(a.x - Number(x), a.y - Number(y)) - Math.hypot(b.x - Number(x), b.y - Number(y)))[0].name;
        const next = new Map([...svg.matchAll(/<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)"/g)].map(([, x1, y1, x2, y2]) => [nearest(x1, y1), nearest(x2, y2)]));
        const visited: string[] = [];
        for (let at = next.get('START'); at; at = next.get(at)) visited.push(at);
        expect(answerFor('sealed-route.png')).toContain(visited.join('-'));
    });
});
