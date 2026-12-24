/**
 * 설치 목록(inventory.py)이 Dockerfile 과 어긋나지 않는지 — 이미지를 굽지 않고 본다.
 */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const file = (name) => new URL(name, import.meta.url);
const dockerfile = readFileSync(file('Dockerfile'), 'utf8').replace(/^\s*#.*\n/gm, '').replace(/\\\n/g, ' ');
const report = () => {
    const r = spawnSync('python3', [file('inventory.py').pathname], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return Object.fromEntries(r.stdout.trim().split('\n').map((line) => line.split(/: (.*)/s).slice(0, 2)));
};

it('Dockerfile 이 설치하는 파이썬 꾸러미는 모두 목록에서 확인한다', () => {
    const installed = [...dockerfile.matchAll(/pip install ([^&|\n]+)/g)]
        .flatMap(([, args]) => args.trim().split(/\s+/)).filter((a) => !a.startsWith('-')).map((a) => a.split(/[=<>[]/)[0]);
    assert.ok(installed.includes('verovio') && installed.includes('openpyxl'), installed.join(' '));
    // 이 장비에 있든 없든 '파이썬'(있음)이나 '없음' 가운데 하나에는 이름이 나온다
    const { 파이썬: have = '', 없음: lacking = '' } = report();
    const listed = new Set([...have.split(', ').map((p) => p.split(' ')[0]), ...lacking.split(', ')]);
    assert.deepEqual(installed.filter((name) => !listed.has(name)), []);
});

it('있는 것과 없는 것을 나눠 적는다', () => {
    const { 명령: commands, 없음: lacking } = report();
    assert.ok(commands.split(', ').includes('python3'));
    assert.deepEqual(commands.split(', ').filter((name) => lacking.split(', ').includes(name)), []);
});

it('목록은 설치가 모두 끝난 뒤에 굽는다', () => {
    const [, after] = dockerfile.split('inventory.py > ');
    assert.ok(after, '목록을 굽는 줄이 없습니다');
    assert.doesNotMatch(after, /apt-get install|pip install|npm install/);
});
