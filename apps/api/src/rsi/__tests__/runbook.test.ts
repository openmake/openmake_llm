/**
 * 운영 안내(docs/rsi/runbook.md)의 표가 코드와 같은가 — 설정을 더하거나 경고 알림을 바꾸고 문서를 잊으면 여기서 걸린다.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { z } from 'zod';
import { AUDIT_ACTION_SEVERITY } from '../../config/audit-actions';
import { RSI_KILL_SWITCH_KEY, rsiEnvShape } from '../../config/rsi';

const runbook = readFileSync(resolve(__dirname, '../../../../../docs/rsi/runbook.md'), 'utf8');
/** 제목 아래 첫 표의 행들 — 칸의 앞뒤 빈칸은 뺀다 */
const tableUnder = (heading: string): string[][] => {
    const rows = runbook.slice(runbook.indexOf(`\n${heading}\n`)).split('\n').filter((_, i, all) => i >= all.findIndex((l) => l.startsWith('|')));
    return rows.slice(2, rows.findIndex((l) => !l.startsWith('|'))).map((l) => l.split('|').slice(1, -1).map((cell) => cell.trim()));
};
const code = (cell: string): string => /`([^`]+)`/.exec(cell)?.[1] ?? '';

it('설정 표에 RSI 설정이 빠짐없이, 지금 기본값으로 있다', () => {
    const defaults = { ...z.object(rsiEnvShape).parse({}), [RSI_KILL_SWITCH_KEY]: 'false' };
    const listed = Object.fromEntries(tableUnder('## 2. 설정').map(([name, value]) => [code(name), code(value)]));
    expect(listed).toEqual(Object.fromEntries(Object.entries(defaults).map(([name, value]) => [name, String(value)])));
});

it('켜는 순서는 알리기 → 수집 → 사이클 → 주입이다', () => {
    const steps = runbook.slice(runbook.indexOf('\n## 4. 켜는 순서\n'), runbook.indexOf('\n## 5. '));
    const turnedOn = [...steps.matchAll(/^`(RSI_[A-Z_]+)=true`/gm)].map(([, name]) => name);
    expect(turnedOn).toEqual(['RSI_NOTICE_ENABLED', 'RSI_ENABLED', 'RSI_CYCLE_ENABLED', 'RSI_INJECTION_ENABLED']);
});

it('알림 표는 경고로 알리는 RSI 감사 동작과 같다', () => {
    const warned = Object.entries(AUDIT_ACTION_SEVERITY).filter(([action, severity]) => action.startsWith('rsi.') && severity !== null).map(([action]) => action);
    expect(tableUnder('## 6. 알림이 왔을 때').map(([name]) => code(name)).sort()).toEqual(warned.sort());
});
