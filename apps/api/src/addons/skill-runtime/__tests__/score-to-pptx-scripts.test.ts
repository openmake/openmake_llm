/**
 * 악보 → PPTX 스킬의 스크립트 — 파이썬을 실제로 돌려 판단 부분을 시험한다(표준 라이브러리만 쓰는 모듈이라 이미지가 없어도 된다).
 * 그림·PPTX 까지 끝까지 만드는 시험은 이미지가 필요하다: infra/task-runtime/score-to-pptx.live.test.mjs
 */
import { spawnSync } from 'child_process';
import { bundledSkills } from '../bundled-skills';
import * as path from 'path';

const SCRIPTS = path.resolve(__dirname, '../../../../addons/builtin/skill-runtime/skills/score-to-pptx/scripts');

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
        expect(direct.notes[0]).toContain('2절 "비"');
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

it('시험하는 폴더가 실제로 싣는 폴더다', () => {
    const shipped = bundledSkills().find((s) => s.id === 'system-skill-score-to-pptx');
    expect(shipped?.files.some((f) => f.relPath === `scripts/${path.basename(path.join(SCRIPTS, 'score_model.py'))}`)).toBe(true);
});
