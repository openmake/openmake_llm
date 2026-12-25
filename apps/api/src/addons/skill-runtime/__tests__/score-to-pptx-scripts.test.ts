/**
 * 악보 → PPTX 스킬의 스크립트 — 파이썬을 실제로 돌려 판단 부분을 시험한다(표준 라이브러리만 쓰는 모듈이라 이미지가 없어도 된다).
 * 그림·PPTX 까지 끝까지 만드는 시험은 이미지가 필요하다: infra/task-runtime/score-to-pptx.live.test.mjs
 */
import { spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { bundledSkills } from '../bundled-skills';
import * as path from 'path';

const SKILL = path.resolve(__dirname, '../../../../addons/builtin/skill-runtime/skills/score-to-pptx');
const SCRIPTS = path.join(SKILL, 'scripts');

/** 표준 입력의 {op, …} 를 스크립트의 함수로 돌리고 JSON 으로 답한다 */
const DRIVER = `
import json, sys
sys.path.insert(0, sys.argv[1])
import score_model as m, engrave
q = json.load(sys.stdin)
def load():
    s = m.load_score(q['score'])
    return s, m.unfold(s)
def order():
    _, played = load()
    return {'played': [[p['n'], p['verse']] for p in played]}
def verses():
    return dict(zip(('errors', 'questions', 'notes'), m.verse_faults(*load())))
def shapes():
    # 값마다 끝까지 풀어 본다 — 형식 오류는 ScoreError 여야 하고, 다른 예외는 그대로 traceback 이 된다
    out = []
    for s in q['scores']:
        try:
            s = m.load_score(s)
            m.verse_faults(s, m.unfold(s))
            out.append('통과')
        except m.ScoreError as e:
            out.append('알림')
        except Exception as e:
            out.append(type(e).__name__)
    return out
def problems():
    s = m.load_score(q['score'])
    return {k: s[k] for k in ('errors', 'warnings', 'questions')}
def split():
    s, played = load()
    lines, problems = m.split_lines(s, played, lambda t: len(t) <= q['width'])
    return {'lines': [[l['span'], l['lyrics']] for l in lines], 'problems': problems}
def faults():
    s, played = load()
    by = {x['n']: x for x in s['measures']}
    return m.lyric_faults([tuple(x) for x in q['shown']], [(by[p['n']], p['verse'], m.lyric_for(by[p['n']], p['verse'])) for p in played])
def cross():
    return m.cross_read(m.load_score(q['score']), m.parse_reading(q['second']))
def xml():
    s = m.load_score(q['score'])
    return engrave.line_musicxml(engrave.line_measures(s, q['span'], q.get('transpose')), show_time=True, final=True)
try:
    print(json.dumps({'ok': locals()[q['op']]()}, ensure_ascii=False))
except m.ScoreError as e:
    print(json.dumps({'error': str(e)}, ensure_ascii=False))
`;

interface Measure { n: number; [key: string]: unknown }
function run<T>(op: string, input: Record<string, unknown>): T {
    const done = spawnSync('python3', ['-I', '-B', '-c', DRIVER, SCRIPTS], { input: JSON.stringify({ op, ...input }), encoding: 'utf8' });
    if (done.status !== 0) throw new Error(`python3 실패: ${done.error?.message ?? done.stderr}`);
    const answer = JSON.parse(done.stdout) as { ok?: T; error?: string };
    if (answer.error !== undefined) throw new Error(answer.error);
    return answer.ok as T;
}

const score = (measures: Measure[], head: Record<string, unknown> = {}): Record<string, unknown> => ({
    title: '시험', key: 'G', time: '4/4', verses: [1, 2], verse_by: 'repeat', ...head,
    measures: measures.map((m) => ({ src: `1-1-${m.n}`, lyrics: { all: `마디${m.n}` }, ...m })),
});
const order = (s: Record<string, unknown>): string => run<{ played: number[][] }>('order', { score: s }).played.map(([n]) => n).join(' ');

describe('부르는 순서', () => {
    it('도돌이표와 1·2번 괄호 — 되돌아가면 다음 절이고, 두 번째에는 1번 괄호를 건너뛴다', () => {
        const s = score([
            { n: 1 }, { n: 2, marks: ['repeat-start'] }, { n: 3 }, { n: 4, ending: [1], marks: ['repeat-end'] }, { n: 5, ending: [2] }, { n: 6 },
        ]);
        expect(run<{ played: number[][] }>('order', { score: s }).played).toEqual([
            [1, 1], [2, 1], [3, 1], [4, 1], [2, 2], [3, 2], [5, 2], [6, 1],
        ]);
    });

    it('찬송가는 곡 전체를 절마다 되풀이한다', () => {
        const s = score([{ n: 1 }, { n: 2 }], { verse_by: 'song', verses: [1, 2, 3] });
        expect(run<{ played: number[][] }>('order', { score: s }).played).toEqual([[1, 1], [2, 1], [1, 2], [2, 2], [1, 3], [2, 3]]);
    });

    it('D.C. al Fine 은 처음으로 돌아가 Fine 에서 끝나고, 되돌아간 뒤에는 도돌이표를 되풀이하지 않는다', () => {
        expect(order(score([
            { n: 1, marks: ['repeat-start'] }, { n: 2, marks: ['repeat-end', 'fine'] }, { n: 3 }, { n: 4, marks: ['dc-al-fine'] },
        ]))).toBe('1 2 1 2 3 4 1 2');
    });

    it('D.S. al Coda 는 세뇨로 돌아가 To Coda 에서 코다로 건너뛴다', () => {
        expect(order(score([
            { n: 1 }, { n: 2, marks: ['segno'] }, { n: 3, marks: ['to-coda'] }, { n: 4, marks: ['ds-al-coda'] }, { n: 5, marks: ['coda'] }, { n: 6 },
        ]))).toBe('1 2 3 4 2 3 5 6');
    });

    it('짝이 없는 표시는 짐작하지 않고 알린다', () => {
        expect(() => order(score([{ n: 1 }, { n: 2, marks: ['ds-al-coda'] }]))).toThrow('segno');
        expect(run<{ errors: string[] }>('problems', { score: score([{ n: 1, marks: ['repeat'] }]) }).errors[0]).toContain("모르는 표시 'repeat'");
    });
});

describe('절과 가사가 말없이 빠지지 않는다', () => {
    interface Faults { errors: string[]; questions: string[]; notes: string[] }
    const faults = (measures: Measure[], head: Record<string, unknown> = {}): Faults => run<Faults>('verses', { score: score(measures, head) });
    const clean: Faults = { errors: [], questions: [], notes: [] };
    const all3 = { '1': '가', '2': '나', '3': '다' };

    it('3절까지 적었는데 도돌이표로 두 번만 부르면 알리고, 횟수를 적으면 풀린다', () => {
        const bars = (times?: number): Measure[] => [{ n: 1, lyrics: all3 }, { n: 2, lyrics: all3, marks: ['repeat-end'], ...(times ? { times } : {}) }];
        const { errors } = faults(bars(), { verses: [1, 2, 3] });
        expect(errors).toHaveLength(1);
        expect(errors[0]).toContain('3절을 부르는 차례가 없습니다');
        expect(faults(bars(3), { verses: [1, 2, 3] })).toEqual(clean);
        // 절보다 많이 되풀이하면 마지막 절을 짐작으로 다시 부르지 않는다
        expect(faults(bars(4), { verses: [1, 2, 3] }).errors[0]).toContain('도돌이표를 4번째 지나는데 verses 는 3개');
    });

    it('부를 절의 가사만 없으면 알린다 — 한 절만 적힌 마디도 다른 절로 메우지 않는다', () => {
        const second = (lyrics: unknown): Faults => faults([{ n: 1, lyrics: { '1': '가', '2': '나' } }, { n: 2, lyrics, marks: ['repeat-end'] }]);
        expect(second({ '1': '가' }).errors[0]).toContain('2번 마디(1쪽 1단 2마디): 2절을 부르는 차례인데 2절 가사가 없습니다');
        expect(second({ '1': '가', '2': ' ' }).errors[0]).toContain('2절 가사가 없습니다');
        for (const fine of ['', {}, '함께', { all: '함께' }, { '1': '가', '2': '_' }, { '1': '', '2': '' }]) expect(second(fine)).toEqual(clean);
    });

    it('적어 둔 가사를 한 번도 부르지 않으면 알린다', () => {
        const bars: Measure[] = [{ n: 1, lyrics: { '1': '봄-', '2': '비' } }, { n: 2, marks: ['repeat-start'] }, { n: 3, marks: ['repeat-end'] }];
        expect(faults(bars).errors[0]).toContain('적어 둔 가사를 한 번도 부르지 않습니다 — 2절 "비"');
        // 순서를 직접 적었으면 일부러 뺀 자리일 수 있다 — 막지 않고 알린다
        const direct = faults(bars, { order: [{ from: 1, to: 3, verse: 1 }, { from: 2, to: 3, verse: 2 }] });
        expect(direct.errors).toEqual([]);
        expect(direct.notes[0]).toMatch(/2절 "비"$/);
    });

    it('적혀 있는 절을 verses 에서 빠뜨리면 알리고, 사용자가 뺀 절은 omit 으로 남긴다', () => {
        const bars: Measure[] = [{ n: 1, lyrics: all3, marks: ['repeat-end'] }];
        expect(faults(bars, { verses: [1, 3] }).errors[0]).toContain('2절 가사가 적혀 있는데');
        expect(faults(bars, { verses: [1, 3], omit: [2] })).toEqual({ ...clean, notes: ['2절은 부르지 않습니다(omit)'] });
        expect(run<{ played: number[][] }>('order', { score: score(bars, { verses: [1, 3], omit: [2] }) }).played).toEqual([[1, 1], [1, 3]]);
    });

    it('되돌아간 뒤 몇 절인지 정해지지 않으면 묻고, 가사가 같으면 묻지 않는다', () => {
        const bars = (lyrics: unknown, jump = {}): Measure[] => [{ n: 1, lyrics, marks: ['repeat-end', 'fine'] }, { n: 2, marks: ['dc-al-fine'], ...jump }];
        expect(faults(bars({ '1': '가', '2': '나' })).questions[0]).toContain('jump_verse');
        expect(faults(bars({ '1': '가', '2': '나' }, { jump_verse: 2 }))).toEqual(clean);
        expect(faults(bars('함께'))).toEqual(clean);
    });

    it.each([
        ['times 가 글자', [{ n: 1, marks: ['repeat-end'], times: '세 번' }], {}, '1번 마디(1쪽 1단 1마디): times'],
        ['ending 이 글자', [{ n: 1, ending: ['1'] }], {}, 'ending'],
        ['verses 가 숫자 하나', [{ n: 1 }], { verses: 3 }, 'verses 는 [1, 2]'],
        ['order 가 글자', [{ n: 1 }], { order: '1-8' }, 'order 는'],
    ])('%s 여도 무엇을 고칠지 알린다', (_name, measures, head, message) => {
        expect(() => order(score(measures as Measure[], head))).toThrow(message);
    });
});

describe('형식 문서의 예시 — 모델은 이것을 보고 표를 채운다', () => {
    const doc = readFileSync(path.join(SKILL, 'references/score-format.md'), 'utf8');
    /** `check` 명령을 그대로 돌린다 */
    const check = (scoreJson: string, second?: string): { status: number | null; text: string } => {
        const dir = mkdtempSync(path.join(tmpdir(), 'score-doc-'));
        try {
            mkdirSync(path.join(dir, '.score'));
            writeFileSync(path.join(dir, '.score/score.json'), scoreJson);
            if (second) writeFileSync(path.join(dir, '.score/second.txt'), second);
            const done = spawnSync('python3', ['-I', '-B', path.join(SCRIPTS, 'score_deck.py'), 'check'], { cwd: dir, encoding: 'utf8' });
            return { status: done.status, text: done.stdout + done.stderr };
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    };
    const blocks = [...doc.matchAll(/```(\w*)\n([\s\S]*?)```([^`]*(?:`[^`\n]+`[^`]*)?)/g)].map(([, lang, body, after]) => ({ lang, body, after }));

    it('악보 표의 예는 모두 고칠 것 없이 통과하고, 적어 둔 순서대로 풀린다', () => {
        const examples = blocks.filter((b) => b.lang === 'json');
        expect(examples.length).toBe(3);
        for (const { body, after } of examples) {
            const { status, text } = check(body);
            expect({ status, text }).toEqual({ status: 0, text: expect.not.stringMatching(/고쳐야 할 것|다시 대조할 것|물을 것/) });
            expect(after).toContain('부르는 순서: `');
            expect(text).toContain(`부르는 순서: ${/부르는 순서: `([^`]+)`/.exec(after)?.[1]}\n`);
        }
    });

    it('2절 첫 음절이 1번 괄호 끝에 걸린 예는 두 번째 판독의 예와도 어긋나지 않고, 노랫말이 순서대로 이어진다', () => {
        const second = blocks.findIndex((b) => b.lang === '');
        const example = blocks[second - 1].body;
        expect(check(example, blocks[second].body)).toEqual({ status: 0, text: expect.stringContaining('두 판독이 같습니다') });
        const { lines } = run<{ lines: string[][] }>('split', { score: JSON.parse(example), width: 40 });
        expect(lines.map(([, lyrics]) => lyrics).join(' ')).toBe('나 같은 죄인 살리신 큰 죄악에서 건지신');
    });

    it('그 음절을 인쇄된 2절 줄에 적으면 멈추고, 문서의 어디를 볼지 알린다', () => {
        const { errors } = run<{ errors: string[] }>('verses', { score: score([
            { n: 1, marks: ['repeat-start'], lyrics: { 1: '같은 죄인', 2: '죄악에서' } },
            { n: 2, ending: [1], marks: ['repeat-end'], lyrics: { 1: '살리신', 2: '큰' } }, { n: 3, ending: [2], lyrics: { 2: '건지신' } },
        ]) });
        expect(errors).toEqual([expect.stringContaining('2절 "큰"')]);
        expect(doc).toContain(`## ${/score-format\.md 의 "([^"]+)"/.exec(errors[0])?.[1]}\n`);
    });

    it('표 안의 짧은 예(order, notes)도 그대로 쓸 수 있다', () => {
        const direct = JSON.parse(/`(\[\{"from"[^`]+\])`/.exec(doc)?.[1] ?? '') as unknown;
        const notes = /`"notes": "([^"]+)"`/.exec(doc)?.[1];
        const measures = Array.from({ length: 9 }, (_, i) => ({ n: i + 1, lyrics: { all: '가나다라마바' }, notes }));
        const { status, text } = check(JSON.stringify(score(measures, { order: direct })));
        expect({ status, text }).toEqual({ status: 0, text: expect.stringContaining('부르는 순서: 1~8(1절) → 3~9(2절)\n') });
        expect(text).not.toMatch(/고쳐야 할 것|다시 대조할 것/);
    });
});

describe('값의 형식이 틀리면', () => {
    it('어느 항목이든 traceback 이 아니라 고칠 것으로 알린다', () => {
        const base = (): Record<string, unknown> & { measures: Record<string, unknown>[] } => score([
            { n: 1, marks: ['repeat-start'] }, { n: 2, marks: ['repeat-end'] },
        ]) as never;
        const wrong = [5, 'x', true, [5], [[1]], [{}], { a: 1 }, { 1: ['가'] }];
        const cases: Array<{ field: string; value: unknown; input: unknown }> = [{ field: '전체', value: [], input: [] }];
        for (const value of wrong) {
            for (const field of ['key', 'time', 'verses', 'omit', 'verse_by', 'order', 'measures']) cases.push({ field, value, input: { ...base(), [field]: value } });
            for (const field of ['n', 'src', 'lyrics', 'marks', 'ending', 'times', 'jump_verse', 'key', 'time', 'notes', 'unsure']) {
                const s = base();
                s.measures[1] = { ...s.measures[1], [field]: value };
                cases.push({ field: `마디 ${field}`, value, input: s });
            }
            for (const field of ['from', 'to', 'verse']) cases.push({ field: `order ${field}`, value, input: { ...base(), order: [{ from: 1, to: 2, verse: 1, [field]: value }] } });
        }
        const results = run<string[]>('shapes', { scores: cases.map((c) => c.input) });
        expect(cases.filter((_, i) => !['통과', '알림'].includes(results[i])).map((c) => `${c.field}=${JSON.stringify(c.value)}`)).toEqual([]);
        const told = (field: string, value: unknown): string => results[cases.findIndex((c) => c.field === field && JSON.stringify(c.value) === JSON.stringify(value))];
        expect([told('마디 marks', 5), told('마디 marks', 'x'), told('order from', [5]), told('마디 lyrics', { 1: ['가'] }), told('전체', [])]).toEqual(Array(5).fill('알림'));
    });
});

describe('줄 나누기', () => {
    const verse = (...texts: string[]): Measure[] => texts.map((t, i) => ({ n: i + 1, lyrics: { '1': t } }));

    it('한 줄에 들어가지 않으면 악구가 끝나는 자리에서 나눈다', () => {
        const s = score(verse('Who, like', 'Thyself,', 'my guide and', 'stay can be?', 'Through cloud', 'and sunshine,', 'abide', 'with me.'), { verses: [1] });
        expect(run<{ lines: string[][] }>('split', { score: s, width: 44 }).lines).toEqual([
            ['1-4', 'Who, like Thyself, my guide and stay can be?'], ['5-8', 'Through cloud and sunshine, abide with me.'],
        ]);
        expect(run<{ lines: string[][] }>('split', { score: s, width: 30 }).lines.map((l) => l[0])).toEqual(['1-2', '3-4', '5-6', '7-8']);
    });

    it('마디를 넘는 낱말은 붙여 쓰고, 그 자리에서는 되도록 나누지 않는다', () => {
        const s = score(verse('나의 갈 길 다 가도', '록 예수 인-', '도하시-', '니 내 주'), { verses: [1] });
        const { lines, problems } = run<{ lines: string[][]; problems: string[] }>('split', { score: s, width: 16 });
        expect(lines).toEqual([['1', '나의 갈 길 다 가도'], ['2-4', '록 예수 인도하시니 내 주']]);
        expect(problems).toEqual([]);
        const narrow = run<{ lines: string[][]; problems: string[] }>('split', { score: s, width: 10 });
        expect(narrow.lines.map((l) => l[0])).toEqual(['1', '2', '3-4']); // 넘치는 첫 마디에 다른 마디를 얹지 않는다
        expect(narrow.problems.join()).toContain('2번 줄이 낱말 중간에서 끊깁니다');
    });
});

describe('전체 가사 대조', () => {
    const s = score([{ n: 1, lyrics: { '1': '주 하나님', '2': '숲속이나' } }, { n: 2, lyrics: { '1': '지으신', '2': '험한' } }, { n: 3, lyrics: { all: '찬양하네' } }],
        { verse_by: 'song' });
    const good: Array<[number, string]> = [[1, '주 하나님 지으신'], [1, '찬양하네'], [2, '숲속이나 험한 찬양하네']];

    it('줄을 어디서 나눴든, 순서대로 다 있으면 통과한다', () => {
        expect(run('faults', { score: s, shown: good })).toEqual([]);
    });

    it.each<[string, Array<[number, string]>, string]>([
        ['절 첫 줄 누락', [good[0], good[1], [2, '험한 찬양하네']], "2번 슬라이드: 1번 마디(1쪽 1단 1마디) 2절의 '숲속이나' 이 빠졌습니다"],
        ['두 번 들어감', [good[0], good[1], good[1], good[2]], "'찬양하네' 이 더 들어갔습니다"],
        ['없는 가사', [[1, '주 하나님 지으실'], good[1], good[2]], "'신' 이 '실' 로 바뀌었습니다"],
    ])('%s', (_name, shown, message) => {
        expect(run<string[]>('faults', { score: s, shown }).join('\n')).toContain(message);
    });
});

describe('두 판독 견주기', () => {
    const s = score([
        { n: 1, marks: ['repeat-start'], lyrics: { '1': '나 같은', '2': '큰 죄-' } }, { n: 2, lyrics: { '1': '죄인', '2': '악에서' } },
        { n: 3, ending: [1], marks: ['repeat-end'], lyrics: { all: '할렐루야' } },
    ]);
    const agree = ['1-1 | 1 | 나 같은 죄인 할렐루야', '1-1 | 2절 | 큰 죄 악 에서', '1-1 | marks | ending-1, repeat-end, repeat-start'];
    const cross = (...rows: string[]): string[] => run<string[]>('cross', { score: s, second: rows.join('\n') });

    it('띄어쓰기·구두점·함께 부르는 가사를 적은 절은 어긋난 것이 아니다', () => {
        expect(cross(...agree)).toEqual([]);
    });

    it('다르게 읽은 글자는 쪽·단·마디로 짚는다', () => {
        expect(cross('1-1 | 1 | 나 같은 죄민 할렐루야', agree[1], agree[2])).toEqual(["2번 마디(1쪽 1단 2마디) 1절: 단별 '죄인' / 쪽 전체 '…나같은죄민할렐루야…'"]);
    });

    it('빠진 절·단·표시와, 한쪽에만 있는 절을 알린다', () => {
        expect(cross(agree[0], agree[2])).toEqual(['1쪽 1단: 쪽 전체 판독에 2절이 없습니다']);
        expect(cross(...agree, '1-1 | 3 | 이제껏')[0]).toContain('3절이 score.json 에 없습니다');
        expect(cross(agree[0], agree[1], '1-1 | marks | none')).toEqual(['1쪽 1단: 반복 표시가 다릅니다 — 단별 ending-1, repeat-end, repeat-start / 쪽 전체 없음']);
        expect(cross(agree[0], agree[1])[0]).toContain('marks 줄이 없습니다');
        expect(cross('1-2 | marks | none')).toEqual(['1쪽 1단: 쪽 전체 판독에 이 단이 없습니다']);
        expect(() => cross('1-1 | marks | 도돌이표')).toThrow('모르는 표시');
    });
});

describe('다시 그리기', () => {
    it('마디 길이가 박자와 다르거나 조표와 어긋난 음은 오류다', () => {
        const { errors } = run<{ errors: string[] }>('problems', { score: score([{ n: 1, notes: 'G4/4 A4/4 B4/4' }, { n: 2, notes: 'F4/1' }]) });
        expect(errors[0]).toContain('음표 길이의 합이 3/4');
        expect(errors[1]).toContain('2번 마디');
        expect(run<{ errors: string[] }>('problems', { score: score([{ n: 1, pickup: true, notes: 'D4/4' }, { n: 2, notes: 'Fn4/2 F#4/2' }]) }).errors).toEqual([]);
    });

    it('이조하면 조표와 음이 함께 옮겨가고, 붙임줄·셋잇단이 남는다', () => {
        const xml = run<string>('xml', {
            score: score([{ n: 1, notes: 'F#4/4t G4/4t A4/4t B4/2~' }, { n: 2, notes: 'B4/2. R/4' }]), span: '1-2', transpose: 'A',
        });
        expect(xml).toContain('<fifths>3</fifths>');
        const pitches = [...xml.matchAll(/<step>(\w)<\/step>(?:<alter>(-?\d)<\/alter>)?<octave>(\d)<\/octave>/g)].map((m) => `${m[1]}${m[2] === '1' ? '#' : ''}${m[3]}`);
        expect(pitches).toEqual(['G#4', 'A4', 'B4', 'C#5', 'C#5']);
        expect(xml).toMatch(/<tie type="start"\s*\/>/);
        expect(xml).toMatch(/<tie type="stop"\s*\/>/);
        expect(xml).toContain('<actual-notes>3</actual-notes>');
        expect(xml).toContain('<rest');
    });
});

describe('초안 — 확인하기 전에 파일부터 남긴다', () => {
    /** 명령을 차례로 돌린다. 그림을 다루는 함수만 가짜다(이미지에 있는 도구가 필요하다) — 관문·파일 이름·초안 정리는 실제 스크립트다. */
    const BUILD_DRIVER = `
import contextlib, io, json, os, sys
sys.path.insert(0, sys.argv[1])
import deck, score_deck
steps = json.load(sys.stdin)
def touch(path):
    open(path, 'w').close()
    return path
deck.build = lambda lines, path, **_: (touch(path), {'font_size': 44, 'problems': []})[1]
deck.render = lambda pptx, out: (os.makedirs(out, exist_ok=True), (['1.png'], 'out.pdf'))[1]
deck.inspect_render = lambda pdf, lines: []
deck.fits_line = lambda text, size=0: len(text) <= 20
deck.sheet = lambda images, path, columns, width: touch(path)
score_deck.missing_tools = lambda engrave=False: []
score_deck.staff_images = lambda plan, score, args: ([{} for _ in plan['lines']], [])
broken = {}
class InPieces(io.BufferedReader):
    # 크기를 주지 않고 통째로 읽으면 메모리가 모자란 것으로 한다
    def read(self, size=-1):
        if size is None or size < 0:
            raise MemoryError
        return super().read(size)
def guarded(path, mode='r', **more):
    if path in broken:
        raise {'memory': MemoryError, 'denied': PermissionError}[broken[path]]()
    return InPieces(io.FileIO(path)) if mode == 'rb' else open(path, mode, **more)
score_deck.open = guarded
out = []
for step in steps:
    if 'write' in step:
        with open(step['write'], 'w') as f:
            f.write(step['text'])
        continue
    if 'folder' in step:
        os.makedirs(step['folder'])
        continue
    if 'link' in step:
        os.symlink(step['to'], step['link'])
        continue
    if 'unreadable' in step:
        broken[step['unreadable']] = step['why']
        continue
    deck.inspect_file = lambda pptx, lines: (step.get('faults', []), [(l['slide'], l['lyrics']) for l in lines])
    text, code = io.StringIO(), 0
    sys.argv = ['score_deck.py', *step['run']]
    with contextlib.redirect_stdout(text):
        try:
            score_deck.main()
        except SystemExit as e:
            code = e.code or 0
    files = sorted(f for f in os.listdir('.') if not f.startswith('.'))
    out.append({'code': code, 'text': text.getvalue(), 'files': files, 'mine': [f for f in files if os.path.isfile(f) and os.path.getsize(f)],
                'outside': [f for f in os.listdir('..') if f.endswith('-초안.pptx')]})
print(json.dumps(out, ensure_ascii=False))
`;
    type Step = { run: string[]; faults?: string[] } | { write: string; text: string } | { link: string; to: string } | { folder: string } | { unreadable: string; why: 'memory' | 'denied' };
    type Result = { code: number; text: string; files: string[]; mine: string[]; outside: string[] };
    /** mine: 스크립트가 덮어쓰지 않은 파일(가짜 그리기는 빈 파일을 만든다) */
    const play = (steps: Step[]): Result[] => {
        const root = mkdtempSync(path.join(tmpdir(), 'score-draft-'));
        const dir = path.join(root, 'work');
        try {
            mkdirSync(path.join(dir, '.score'), { recursive: true });
            writeFileSync(path.join(dir, '.score/score.json'), JSON.stringify(unsure));
            const done = spawnSync('python3', ['-I', '-B', '-c', BUILD_DRIVER, SCRIPTS], { cwd: dir, input: JSON.stringify(steps), encoding: 'utf8', timeout: 20_000 });
            if (done.status !== 0) throw new Error(`python3 실패: ${done.error?.message ?? done.stderr}`);
            return JSON.parse(done.stdout) as Result[];
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    };
    const measures = [{ n: 1, lyrics: { all: '주 은혜' } }, { n: 2, lyrics: { all: '놀라워' }, unsure: "둘째 음절이 '라' 인지 '나' 인지" }];
    const unsure = score(measures, { title: '은혜 노래', verses: [1] });
    const settled = JSON.stringify(score(measures.map(({ unsure: _u, ...m }) => m), { title: '은혜 노래', verses: [1] }));
    const agreed = { write: '.score/second.txt', text: '1-1 | 1 | 주 은혜 놀라워\n1-1 | marks | none\n' };
    const DRAFT = ['은혜_노래-초안-미리보기.png', '은혜_노래-초안.pptx'];

    it('확신 없는 마디가 있고 두 번째 판독이 없어도 초안은 만들고, 확인할 곳을 모두 알린다', () => {
        const [, formal, draft] = play([{ run: ['plan'] }, { run: ['build'] }, { run: ['build', '--draft'], faults: ['1번 슬라이드: 글꼴이 다릅니다'] }]);
        expect(formal).toMatchObject({ code: 1, files: [], text: expect.stringContaining('확신이 없는 마디') });
        expect(draft).toMatchObject({ code: 0, files: DRAFT });
        for (const told of ['초안입니다', "'라' 인지 '나' 인지", '두 번째 판독이 없습니다', '자동 검사에서 걸린 곳', '글꼴이 다릅니다']) expect(draft.text).toContain(told);
        expect(draft.text).not.toContain('자동 검사 통과');
    });

    it('정식 build 가 검사를 통과하면 초안을 지우고, 걸리면 초안을 남긴다', () => {
        const [, , failed, passed] = play([
            { run: ['plan'] }, { run: ['build', '--draft', '--title', '다른 이름'] },
            { write: '.score/score.json', text: settled }, agreed,
            { run: ['build'], faults: ['1번 슬라이드: 글꼴이 다릅니다'] }, { run: ['build'] },
        ]);
        expect(failed.code).toBe(1);
        expect(failed.files).toEqual(expect.arrayContaining(['다른_이름-초안.pptx', '은혜_노래.pptx']));
        expect(passed).toMatchObject({ code: 0, files: ['은혜_노래-미리보기.png', '은혜_노래.pptx'] });
        expect(passed.text).toContain('초안을 지웠습니다');
    });

    it('정식 파일에 초안과 같은 이름을 주어도 방금 만든 파일은 지우지 않는다', () => {
        const last = play([
            { run: ['plan'] }, { run: ['build', '--draft'] }, { write: '.score/score.json', text: settled }, agreed, { run: ['build', '--out', '은혜_노래-초안'] },
        ]).pop()!;
        expect(last).toMatchObject({ code: 0, files: DRAFT });
    });

    it('통과한 파일이 초안의 이름이었어도 다음에 통과한 build 가 지우지 않는다', () => {
        for (const out of ['은혜_노래-초안', './은혜_노래-초안']) {
            const last = play([
                { run: ['plan'] }, { run: ['build', '--draft'] }, { write: '.score/score.json', text: settled }, agreed, { run: ['build', '--out', out] }, { run: ['build'] },
            ]).pop()!;
            expect(last).toMatchObject({ code: 0, files: [...DRAFT, '은혜_노래-미리보기.png', '은혜_노래.pptx'].sort() });
        }
    });

    it('초안의 이름으로 이미 있던 파일은 덮어쓰지도 지우지도 않고, 번호를 붙여 만든다', () => {
        const [, first, again, passed] = play([
            { write: '은혜_노래-초안.pptx', text: '사용자의 파일' }, { run: ['plan'] }, { run: ['build', '--draft'] }, { run: ['build', '--draft'] },
            { write: '.score/score.json', text: settled }, agreed, { run: ['build'] },
        ]);
        const made = ['은혜_노래-초안-2-미리보기.png', '은혜_노래-초안-2.pptx', '은혜_노래-초안.pptx'];
        expect(first).toMatchObject({ code: 0, files: made, mine: ['은혜_노래-초안.pptx'] });
        expect(again).toMatchObject({ code: 0, files: made, mine: ['은혜_노래-초안.pptx'] }); // 제 초안은 그대로 덮어쓴다
        expect(passed).toMatchObject({ code: 0, files: ['은혜_노래-미리보기.png', '은혜_노래-초안.pptx', '은혜_노래.pptx'], mine: ['은혜_노래-초안.pptx'] });
    });

    it('초안을 만든 뒤 사용자가 고치거나 바꿔 넣은 파일은 지우지도 덮어쓰지도 않는다', () => {
        const [, , again, passed] = play([
            { run: ['plan'] }, { run: ['build', '--draft'] }, { write: '은혜_노래-초안.pptx', text: '사용자가 고친 초안' }, { run: ['build', '--draft'] },
            { write: '.score/score.json', text: settled }, agreed, { run: ['build'] },
        ]);
        expect(again.files).toEqual(expect.arrayContaining(['은혜_노래-초안-2.pptx', '은혜_노래-초안.pptx']));
        expect(again.mine).toEqual(['은혜_노래-초안.pptx']);
        expect(passed).toMatchObject({ code: 0, files: ['은혜_노래-미리보기.png', '은혜_노래-초안.pptx', '은혜_노래.pptx'], mine: ['은혜_노래-초안.pptx'] });
    });

    it('적어 둔 것이 깨져도 통과한 build 는 성공으로 끝나고, 알아볼 수 있는 옛 초안은 정리한다', () => {
        const [, , passed] = play([
            { run: ['plan'] }, { run: ['build', '--draft', '--title', '옛 이름'] },
            { write: '.score/drafts/깨진 기록', text: '{' }, { write: '.score/score.json', text: settled }, agreed, { run: ['build'] },
        ]);
        expect(passed).toMatchObject({ code: 0, files: ['은혜_노래-미리보기.png', '은혜_노래.pptx'] });

        // 기록이 통째로 없으면(폴더 자리에 파일) 초안도 만들 수 없으니 정식 build 만 본다 — 모르는 파일은 남긴다
        const lost = play([{ run: ['plan'] }, { write: '옛_이름-초안.pptx', text: '모르는 파일' }, { write: '.score/drafts', text: '{' }, { write: '.score/score.json', text: settled }, agreed, { run: ['build'] }]).pop()!;
        expect(lost).toMatchObject({ code: 0, files: ['옛_이름-초안.pptx', '은혜_노래-미리보기.png', '은혜_노래.pptx'] });
    });

    it('초안의 이름이 아니거나 작업 폴더 밖의 파일은 내용이 초안과 같아도 지우지 않는다', () => {
        // 가짜 그리기의 초안은 빈 파일이라, 빈 파일은 모두 초안과 내용이 같다
        const last = play([
            { run: ['plan'] }, { run: ['build', '--draft'] }, { write: '메모-초안.txt', text: '' }, { write: '../밖-초안.pptx', text: '' }, { link: '바깥', to: '..' },
            { write: '.score/score.json', text: settled }, agreed, { run: ['build'] },
        ]).pop()!;
        expect(last).toMatchObject({ code: 0, files: expect.arrayContaining(['메모-초안.txt']), outside: ['밖-초안.pptx'] });
    });

    it('고리가 되는 폴더 링크가 있어도 멈추지 않고, 하위 폴더에 만든 초안까지 정리한다', () => {
        const [, drafted, passed] = play([
            { run: ['plan'] }, { folder: 'out' }, { link: 'up', to: '..' }, { link: 'l1', to: '.' }, { link: 'l2', to: '.' },
            { run: ['build', '--draft', '--out', 'out/노래'] }, { write: '.score/score.json', text: settled }, agreed, { run: ['build'] },
        ]);
        expect(drafted).toMatchObject({ code: 0, text: expect.stringContaining('out/노래-초안.pptx') });
        expect(passed.code).toBe(0);
        expect(passed.text).toContain('초안을 지웠습니다: out/노래-초안-미리보기.png, out/노래-초안.pptx');
    });

    it('초안은 작업 폴더 밖이나 숨은 폴더에 만들지 않는다 — 정리할 수 없는 파일이 남는다', () => {
        for (const out of ['../밖', '바깥/밖', '.숨김/안', 'out/.숨김/안', '.score/안', '보임/안']) {
            const [, refused] = play([{ run: ['plan'] }, { link: '바깥', to: '..' }, { link: '보임', to: '.score' }, { run: ['build', '--draft', '--out', out] }]);
            expect(refused).toMatchObject({ code: 1, outside: [], text: expect.stringContaining('숨기지 않은 폴더에만') });
        }
        const [, made] = play([{ run: ['plan'] }, { run: ['build', '--draft', '--out', './안'] }]);
        expect(made).toMatchObject({ code: 0, files: ['안-초안-미리보기.png', '안-초안.pptx'] });
    });

    it.each(['memory', 'denied'] as const)('초안 이름의 파일을 읽지 못하면(%s) 초안이 아닌 것으로 보고 비켜 간다', (why) => {
        const [, , again, passed] = play([
            { run: ['plan'] }, { run: ['build', '--draft'] }, { unreadable: '은혜_노래-초안.pptx', why }, { run: ['build', '--draft'] },
            { write: '.score/score.json', text: settled }, agreed, { run: ['build'] },
        ]);
        expect(again).toMatchObject({ code: 0, files: expect.arrayContaining(['은혜_노래-초안-2.pptx', '은혜_노래-초안.pptx']) });
        expect(passed.code).toBe(0);
        expect(passed.files).toContain('은혜_노래-초안.pptx');
        expect(passed.files).not.toContain('은혜_노래-초안-2.pptx');
    });

    it('절의 가사가 빠진 표로는 초안도 만들지 않는다 — 순서와 가사가 틀린 파일이 된다', () => {
        const missing = score([{ n: 1, lyrics: { 1: '가', 2: '나' } }, { n: 2, lyrics: { 1: '다' } }], { verse_by: 'song' });
        const [, broken] = play([{ run: ['plan'] }, { write: '.score/score.json', text: JSON.stringify(missing) }, { run: ['build', '--draft'] }]);
        expect(broken).toMatchObject({ code: 1, files: [], text: expect.stringContaining('가사가 없습니다') });
    });
});

it('시험하는 폴더가 실제로 싣는 폴더다', () => {
    const shipped = bundledSkills().find((s) => s.id === 'system-skill-score-to-pptx');
    expect(shipped?.files.some((f) => f.relPath === `scripts/${path.basename(path.join(SCRIPTS, 'score_model.py'))}`)).toBe(true);
});
