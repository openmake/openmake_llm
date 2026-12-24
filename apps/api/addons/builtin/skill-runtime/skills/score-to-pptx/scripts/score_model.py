"""악보 중간 표현(score.json)의 해석 — 검증, 부르는 순서 풀기, 줄 나누기. 표준 라이브러리만 쓴다.

형식 설명은 references/score-format.md. 여기서는 추측하지 않는다: 앞뒤가 맞지 않는 곳은 고치지 않고 문제로 돌려준다.
"""
import difflib
import re
import unicodedata
from fractions import Fraction

STEPS = 'CDEFGAB'
STEP_SEMITONES = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}
SHARP_ORDER = 'FCGDAEB'
ACCIDENTALS = {'': 0, 'n': 0, '#': 1, '##': 2, 'b': -1, 'bb': -2}
JUMPS = {
    'dc': ('start', None), 'dc-al-fine': ('start', 'fine'), 'dc-al-coda': ('start', 'coda'),
    'ds': ('segno', None), 'ds-al-fine': ('segno', 'fine'), 'ds-al-coda': ('segno', 'coda'),
}
MARKS = {'repeat-start', 'repeat-end', 'segno', 'coda', 'to-coda', 'fine', *JUMPS}
MAX_PLAYED = 2000
NOTE_RE = re.compile(r'^(\(*)(?:([A-Ga-g])(##|#|bb|b|n)?(\d)|([Rr]))/(1|2|4|8|16|32|m)(\.{0,2})(t?)(~?)(!?)(\)*)$')


class ScoreError(Exception):
    """고쳐야 진행할 수 있는 문제 — 메시지를 그대로 보여 준다."""


# ── 조성 ───────────────────────────────────────────────────────────────

def _tonic_fifths(step, alter):
    return SHARP_ORDER.index(step) - 1 + 7 * alter


def parse_key(text):
    """'G'·'Eb'·'F#m'·'A minor' → {'fifths', 'step', 'alter', 'minor'}"""
    m = re.match(r'^([A-Ga-g])\s*(#|b|♯|♭)?\s*(m|min|minor|maj|major|단조|장조)?$', str(text or '').strip())
    if not m:
        raise ScoreError(f'조성을 읽을 수 없습니다: {text!r} — "G", "Eb", "F#m" 처럼 적으세요')
    step, alter = m.group(1).upper(), {'#': 1, '♯': 1, 'b': -1, '♭': -1}.get(m.group(2) or '', 0)
    minor = (m.group(3) or '') in ('m', 'min', 'minor', '단조')
    fifths = _tonic_fifths(step, alter) - (3 if minor else 0)
    if abs(fifths) > 7:
        raise ScoreError(f'조표가 7개를 넘는 조성입니다: {text!r}')
    return {'fifths': fifths, 'step': step, 'alter': alter, 'minor': minor}


def key_alters(fifths):
    if fifths >= 0:
        return {s: 1 for s in SHARP_ORDER[:fifths]}
    return {s: -1 for s in SHARP_ORDER[::-1][:-fifths]}


def parse_time(text):
    m = re.match(r'^(\d+)\s*/\s*(1|2|4|8|16)$', {'C': '4/4', 'c': '4/4', '¢': '2/2'}.get(str(text).strip(), str(text).strip()))
    if not m or int(m.group(1)) == 0:
        raise ScoreError(f'박자를 읽을 수 없습니다: {text!r} — "4/4" 처럼 적으세요')
    return int(m.group(1)), int(m.group(2))


def measure_length(time):
    return Fraction(time[0], time[1])


def transposition(key, target):
    """이조 간격 (음이름 이동, 반음 이동, 새 조성). target 은 새 조성 이름이나 '+2'·'-3'(반음). 가까운 쪽으로 옮긴다."""
    text = str(target).strip()
    if re.match(r'^[+-]\d+$', text):
        semis = int(text)
        if semis == 0:
            return 0, 0, key
        pitch = (STEP_SEMITONES[key['step']] + key['alter'] + semis) % 12
        options = []
        for step in STEPS:
            for alter in (-1, 0, 1):
                fifths = _tonic_fifths(step, alter) - (3 if key['minor'] else 0)
                if (STEP_SEMITONES[step] + alter) % 12 == pitch and abs(fifths) <= 7:
                    options.append((abs(fifths), -fifths, step, alter, fifths))
        _, _, step, alter, fifths = min(options)
        new = {'fifths': fifths, 'step': step, 'alter': alter, 'minor': key['minor']}
    else:
        new = parse_key(text + ('m' if key['minor'] and not re.search(r'm|단조', text) else ''))
        if new['minor'] != key['minor']:
            raise ScoreError('장조와 단조 사이로는 옮길 수 없습니다 — 같은 종류의 조성을 적으세요')
        semis = (STEP_SEMITONES[new['step']] + new['alter'] - STEP_SEMITONES[key['step']] - key['alter']) % 12
        if semis > 6:
            semis -= 12
    base = STEP_SEMITONES[key['step']] + key['alter'] + semis - new['alter'] - STEP_SEMITONES[new['step']]
    steps = STEPS.index(new['step']) - STEPS.index(key['step']) + 7 * (base // 12)
    return steps, semis, new


def transpose_note(note, steps, semis):
    if note['rest']:
        return note
    index = STEPS.index(note['step']) + note['octave'] * 7 + steps
    step, octave = STEPS[index % 7], index // 7
    sounding = STEP_SEMITONES[note['step']] + note['alter'] + 12 * note['octave'] + semis
    alter = sounding - STEP_SEMITONES[step] - 12 * octave
    if abs(alter) > 2:  # 겹올림을 넘으면 이웃 음이름으로 적는다
        index += 1 if alter > 0 else -1
        step, octave = STEPS[index % 7], index // 7
        alter = sounding - STEP_SEMITONES[step] - 12 * octave
    return {**note, 'step': step, 'octave': octave, 'alter': alter}


# ── 음표 ───────────────────────────────────────────────────────────────

def parse_notes(text, key, time):
    """음표 문자열 → 음표 목록. 조표와 어긋나게 적은 음은 고치지 않고 오류로 돌린다."""
    alters = key_alters(key['fifths'])
    text = str(text).replace('♯', '#').replace('♭', 'b').replace('♮', 'n')
    notes, depth = [], 0
    for token in text.split():
        m = NOTE_RE.match(token)
        if not m:
            raise ScoreError(f'음표 {token!r} 를 읽을 수 없습니다 — "G4/4", "F#4/8.", "R/2" 처럼 적으세요')
        opens, step, acc, octave, rest, den, dots, triplet, tie, fermata, closes = m.groups()
        if den == 'm':
            if not rest:
                raise ScoreError(f'{token!r}: "/m"(온마디)은 쉼표에만 씁니다')
            length = measure_length(time)
        else:
            length = Fraction(1, int(den)) * (Fraction(2) - Fraction(1, 2 ** len(dots)))
            if triplet:
                length = length * 2 / 3
        note = {'rest': bool(rest), 'den': den, 'dots': len(dots), 'triplet': bool(triplet), 'length': length,
                'tie': bool(tie), 'fermata': bool(fermata), 'slur_open': len(opens), 'slur_close': len(closes)}
        if not rest:
            step = step.upper()
            expected = alters.get(step, 0)
            if acc is None and expected:
                sign = '#' if expected > 0 else 'b'
                raise ScoreError(f'{token!r}: 이 조성에서 {step} 는 {step}{sign} 입니다 — {step}{sign}{octave} 로, '
                                 f'제자리표가 붙어 있으면 {step}n{octave} 로 적으세요')
            note.update(step=step, alter=ACCIDENTALS[acc or ''], octave=int(octave))
        depth += len(opens) - len(closes)
        if depth < 0:
            raise ScoreError(f'{token!r}: 이음줄 괄호가 맞지 않습니다')
        notes.append(note)
    return notes


def sung_notes(notes, tied_in):
    """가사가 붙는 음의 수 — 쉼표, 붙임줄로 이어진 음, 이음줄 안쪽 음은 뺀다."""
    count, tied, slur = 0, tied_in, False
    for note in notes:
        if note['rest']:
            tied = False
            continue
        if not tied and not slur:
            count += 1
        slur = (slur or note['slur_open'] > 0) and note['slur_close'] == 0
        tied = note['tie']
    return count, tied


# ── 가사 ───────────────────────────────────────────────────────────────

_CJK = re.compile(r'[가-힣぀-ヿ㐀-鿿]')
_SMALL_KANA = set('ぁぃぅぇぉゃゅょゎァィゥェォャュョヮ')


def count_syllables(text):
    """가사 한 마디의 음절 수 — 한글·한자·가나는 글자마다, 로마자는 '-' 로 나눈 토막마다, '_' 는 앞 음절을 늘인 음 하나."""
    total = 0
    for word in str(text).split():
        for chunk in re.split(r'[-~]+', word):
            total += chunk.count('_')
            chunk = chunk.replace('_', '')
            cjk = [c for c in _CJK.findall(chunk) if c not in _SMALL_KANA]
            total += len(cjk)
            if re.search(r"[^\W\d_]", _CJK.sub('', chunk), re.UNICODE):
                total += 1
    return total


def join_lyrics(parts):
    """마디별 가사를 화면에 쓸 한 줄로 — 끝의 '-' 는 낱말이 다음 마디로 이어진다는 표시라 붙여 쓴다."""
    out = ''
    for part in parts:
        part = re.sub(r'\s+', ' ', str(part or '').replace('_', '')).strip()
        if not part:
            continue
        glue = '' if not out or out.endswith('-') else ' '
        out = (out[:-1] if out.endswith('-') else out) + glue + part.lstrip('-')
    out = re.sub(r'\s*-+$', '', out)
    out = re.sub(r'(?<=\S)-(?=\S)', '', out)
    return re.sub(r'\s+-\s+', ' ', out).replace('=', '-').strip()


def lyric_for(measure, verse):
    """이 절에 부르는 가사. 이 절의 것이 없으면 다른 절의 가사로 메우지 않고 빈 글을 준다 — 빠진 것은 verse_faults 가 알린다."""
    lyrics = measure.get('lyrics') or ''
    return lyrics if isinstance(lyrics, str) else str(lyrics.get(str(verse), lyrics.get('all')) or '')


# ── 악보 전체 ──────────────────────────────────────────────────────────

def _whole(value, name, at):
    """1 이상의 정수 — 아니면 어디의 무엇을 고칠지 알린다"""
    if not isinstance(value, int) or isinstance(value, bool) or value < 1:
        raise ScoreError(f'{at}: {name} 는 1 이상의 정수로 적으세요 — 지금은 {value!r}')
    return value


def _verses(data, name):
    value = data.get(name) or []
    if not isinstance(value, list) or len(set(map(str, value))) != len(value):
        raise ScoreError(f'{name} 는 [1, 2] 처럼 서로 다른 절 번호의 목록으로 적으세요 — 지금은 {value!r}')
    return [_whole(v, name, 'score.json') for v in value]


def where(measure):
    """사람이 악보에서 찾을 수 있는 자리 — 'n번 마디(1쪽 2단 3마디)'"""
    m = re.match(r'^(\d+)-(\d+)-(\d+)$', str(measure.get('src', '')))
    return f"{measure['n']}번 마디" + (f'({m.group(1)}쪽 {m.group(2)}단 {m.group(3)}마디)' if m else '')


def load_score(data):
    """score.json 을 풀어 쓴다 — 마디마다 그 자리의 조성·박자·음표를 붙인다. 문제는 모아서 돌려준다."""
    errors, warnings, questions = [], [], []
    if not isinstance(data, dict):
        raise ScoreError('score.json 은 {"title": …, "measures": […]} 모양으로 적으세요')
    measures = data.get('measures')
    if not isinstance(measures, list) or not measures:
        raise ScoreError('measures 가 비어 있습니다')
    key, time = parse_key(data.get('key', 'C')), parse_time(data.get('time', '4/4'))
    out, seen, tied_in = [], set(), False
    for raw in measures:
        if not isinstance(raw, dict) or not isinstance(raw.get('n'), int):
            raise ScoreError(f'마디마다 정수 "n" 이 있어야 합니다: {raw!r}')
        measure = {**raw}
        at = where(measure)
        if raw['n'] in seen:
            raise ScoreError(f"n={raw['n']} 이 두 번 있습니다")
        seen.add(raw['n'])
        if raw.get('key'):
            key = parse_key(raw['key'])
        if raw.get('time'):
            time = parse_time(raw['time'])
        measure.update(_key=key, _time=time, _notes=None)
        for name in ('times', 'jump_verse'):
            if raw.get(name) is not None:
                _whole(raw[name], name, at)
        for number in raw['ending'] if isinstance(raw.get('ending'), list) else [raw['ending']] if raw.get('ending') is not None else []:
            _whole(number, 'ending', at)
        texts = raw.get('lyrics') or ''
        if not isinstance(texts, (str, dict)) or (isinstance(texts, dict) and not all(isinstance(t or '', str) for t in texts.values())):
            raise ScoreError(f'{at}: lyrics 는 {{"1": "…"}} 이나 "…" 로 적으세요 — 지금은 {raw["lyrics"]!r}')
        marks = raw.get('marks') or []
        if not isinstance(marks, list) or not all(isinstance(mark, str) for mark in marks):
            raise ScoreError(f'{at}: marks 는 ["repeat-end"] 처럼 목록으로 적으세요 — 지금은 {marks!r}')
        for mark in marks:
            if mark not in MARKS:
                errors.append(f"{at}: 모르는 표시 {mark!r} — {', '.join(sorted(MARKS))} 중에서 적으세요")
        if raw.get('unsure'):
            questions.append(f"{at}: {raw['unsure']}")
        if raw.get('notes') is not None:
            try:
                notes = parse_notes(raw['notes'], key, time)
            except ScoreError as e:
                errors.append(f'{at}: {e}')
                notes = None
            if notes is not None:
                measure['_notes'] = notes
                length, full = sum((n['length'] for n in notes), Fraction(0)), measure_length(time)
                if length > full or (length != full and not (raw.get('pickup') or raw.get('partial'))):
                    errors.append(f'{at}: 음표 길이의 합이 {length} 인데 {time[0]}/{time[1]} 박자의 한 마디는 {full} 입니다 — '
                                  '음길이를 다시 읽으세요(못갖춘마디면 "pickup": true, 단이 바뀌며 나뉜 마디면 "partial": true)')
                sung, tied_in = sung_notes(notes, tied_in)
                lyrics = raw.get('lyrics')
                for verse, text in ({'all': lyrics} if isinstance(lyrics, str) else lyrics or {}).items():
                    got = count_syllables(text)
                    if got != sung:
                        warnings.append(f'{at} {verse}절: 음 {sung}개에 음절 {got}개 — 가사 자리나 이음줄·붙임줄을 원본과 다시 대조하세요')
        out.append(measure)
    if data.get('verse_by', 'repeat') not in ('repeat', 'song'):
        raise ScoreError(f"verse_by 는 \"repeat\" 이나 \"song\" 입니다 — 지금은 {data['verse_by']!r}")
    verses, omit = _verses(data, 'verses') or [1], _verses(data, 'omit')
    if set(verses) & set(omit):
        raise ScoreError(f'verses {verses} 와 omit {omit} 에 같은 절이 있습니다')
    return {'title': data.get('title') or '악보', 'measures': out, 'verses': verses, 'omit': omit,
            'verse_by': data.get('verse_by', 'repeat'), 'order': data.get('order'),
            'errors': errors, 'warnings': warnings, 'questions': questions}


# ── 부르는 순서 ────────────────────────────────────────────────────────

def _ending(measure):
    value = measure.get('ending')
    return [value] if isinstance(value, int) else (value or [])


def _group_start(measures, i):
    """이어진 괄호 묶음(1번·2번…)의 첫 마디 자리"""
    while i > 0 and _ending(measures[i - 1]):
        i -= 1
    return i


def _unfold_once(measures):
    """도돌이표·괄호·D.C.·D.S.·코다를 푼 (마디 자리, 회차) 목록. 되돌아간 뒤에는 도돌이표를 되풀이하지 않고 마지막 괄호로 간다."""
    marks = [set(m.get('marks') or []) for m in measures]
    find = lambda name: next((i for i, s in enumerate(marks) if name in s), None)
    segno = find('segno')
    codas = [i for i, s in enumerate(marks) if 'coda' in s]
    played, i, start, turn, jumped, until = [], 0, 0, 1, False, None
    last_ending = {}
    for index, measure in enumerate(measures):  # 되돌아간 뒤에 부를 괄호 — 이어진 괄호 묶음마다 가장 큰 번호
        if _ending(measure):
            begin = _group_start(measures, index)
            last_ending[begin] = max(last_ending.get(begin, 0), *_ending(measure))
    while i < len(measures):
        if len(played) > MAX_PLAYED:
            raise ScoreError('순서가 끝나지 않습니다 — 도돌이표·D.C.·D.S. 표시를 다시 확인하세요')
        ending = _ending(measures[i])
        if ending:
            wanted = last_ending[_group_start(measures, i)] if jumped else turn
            if wanted not in ending:
                i += 1
                continue
        elif i > 0 and _ending(measures[i - 1]) and not jumped:
            start, turn = i, 1
        if 'repeat-start' in marks[i] and i != start:
            start, turn = i, 1
        played.append((i, turn if not jumped else None))
        if jumped and until == 'coda' and 'to-coda' in marks[i]:
            target = next((c for c in codas if c > i), None)
            if target is None:
                raise ScoreError('to-coda 는 있는데 그 뒤에 coda 표시가 없습니다')
            i, until = target, None
            continue
        if jumped and until == 'fine' and 'fine' in marks[i]:
            return played
        if 'repeat-end' in marks[i] and not jumped:
            if turn < int(measures[i].get('times') or (last_ending[_group_start(measures, i)] if ending else 2)):
                turn += 1
                i = start
                continue
            start, turn = i + 1, 1
        jump = next((m for m in marks[i] if m in JUMPS), None)
        if jump and not jumped:
            origin, until = JUMPS[jump]
            if origin == 'segno' and segno is None:
                raise ScoreError(f'{jump} 는 있는데 segno 표시가 없습니다')
            if until == 'fine' and find('fine') is None:
                raise ScoreError(f'{jump} 는 있는데 fine 표시가 없습니다')
            if until == 'coda' and find('to-coda') is None:
                raise ScoreError(f'{jump} 는 있는데 to-coda 표시가 없습니다')
            i, jumped = (0 if origin == 'start' else segno), True
            continue
        i += 1
    return played


def unfold(score):
    """부르는 순서 — [{'n', 'verse', 'part', 'guess'}]. part 가 바뀌는 자리에서 줄을 새로 시작한다.

    도돌이표를 k 번째 지날 때 verses 의 k 번째 절을 부른다. 몇 절인지 악보와 표로 정해지지 않으면 guess 에 까닭을 적는다(verse_faults 가 본다).
    """
    measures, verses = score['measures'], score['verses']
    index = {m['n']: i for i, m in enumerate(measures)}
    result, part = [], 0
    if score['order']:
        if not isinstance(score['order'], list) or not all(isinstance(item, dict) for item in score['order']):
            raise ScoreError('order 는 [{"from": 1, "to": 8, "verse": 1}] 처럼 적으세요')
        for item in score['order']:
            first, last, verse = item.get('from'), item.get('to'), item.get('verse')
            if not (isinstance(first, int) and isinstance(last, int)) or first not in index or last not in index or index[first] > index[last]:
                raise ScoreError(f'order 의 {item!r} 를 마디에서 찾을 수 없습니다')
            if verse is not None and verse not in verses:
                raise ScoreError(f'order 의 {item!r} — {verse}절이 verses {verses} 에 없습니다')
            part += 1
            guess = 'order 에 verse 가 없습니다' if verse is None and len(verses) > 1 else None
            result += [{'n': measures[i]['n'], 'verse': verse or verses[0], 'part': part, 'guess': guess} for i in range(index[first], index[last] + 1)]
        return result
    jump_verse = next((m['jump_verse'] for m in measures if m.get('jump_verse')), None)
    if jump_verse and jump_verse not in verses:
        raise ScoreError(f'jump_verse 의 {jump_verse}절이 verses {verses} 에 없습니다')

    def verse_at(turn):
        if turn is None:
            return jump_verse or verses[0], None if jump_verse or len(verses) == 1 else JUMP_GUESS
        if turn <= len(verses):
            return verses[turn - 1], None
        return verses[-1], f'도돌이표를 {turn}번째 지나는데 verses 는 {len(verses)}개입니다' if len(verses) > 1 else None

    for song_verse in (verses if score['verse_by'] == 'song' else [None]):
        previous = None
        part += 1
        for i, turn in _unfold_once(measures):
            if previous is not None and i != previous + 1:
                part += 1
            previous = i
            verse, guess = (song_verse, None) if song_verse else verse_at(turn)
            result.append({'n': measures[i]['n'], 'verse': verse, 'part': part, 'guess': guess})
    return result


JUMP_GUESS = 'D.C.·D.S. 로 되돌아간 뒤에 몇 절을 부르는지 정해지지 않았습니다'


def verse_faults(score, played):
    """적어 둔 절과 부르는 순서가 맞는지 — 말없이 빠지는 절·가사가 없게 한다. (고칠 것, 물을 것, 알려 둘 것)

    적어 둔 가사가 모두 한 번은 불리고, 부르는 마디마다 그 절의 가사가 있어야 한다. 순서를 order 로 직접 적었으면 일부러 뺀 자리일 수 있어
    한 번도 부르지 않는 가사를 알리기만 한다.
    """
    errors, questions, notes = [], [], []
    verses, by_n = score['verses'], {m['n']: m for m in score['measures']}
    written = {m['n']: {k: str(v) for k, v in m['lyrics'].items() if str(v or '').strip()} if isinstance(m.get('lyrics'), dict)
               else {'all': m['lyrics']} if str(m.get('lyrics') or '').strip() else {} for m in score['measures']}
    known = {'all', *map(str, verses + score['omit'])}
    unknown = sorted({k for texts in written.values() for k in texts} - known)
    if unknown:
        errors.append(f"{', '.join(unknown)}절 가사가 적혀 있는데 verses {verses} 에 없습니다 — 부르면 verses 에 더하고, 사용자가 빼라고 한 절이면 omit 에 적으세요")
    absent = [v for v in verses if v not in {p['verse'] for p in played}]
    if absent:
        errors.append(f"{', '.join(map(str, absent))}절을 부르는 차례가 없습니다(순서에는 {len({p['verse'] for p in played})}개 절) — "
                      '도돌이표를 몇 번 부르는지 repeat-end 마디의 times 로, 곡 전체를 되풀이하면 verse_by "song" 으로, 그 밖에는 order 로 적으세요. 모르면 ask_human 으로 묻습니다')
    guessed = {}
    for p in played:
        texts, at = written[p['n']], where(by_n[p['n']])
        if not texts:
            continue
        if p['guess'] and 'all' not in texts:
            guessed.setdefault(p['guess'], at)
        if not lyric_for(by_n[p['n']], p['verse']).strip():
            errors.append(f"{at}: {p['verse']}절을 부르는 차례인데 {p['verse']}절 가사가 없습니다(적힌 것: {', '.join(texts)}) — 원본에 있으면 적고, "
                          '모든 절이 같으면 "all" 로, 앞 음절을 늘이는 마디면 "_" 로 적으세요')
    for guess, at in guessed.items():
        if guess == JUMP_GUESS:
            questions.append(f'{guess}({at}부터 절마다 가사가 다릅니다) — 답을 jump_verse 로 적으세요')
        else:
            errors.append(f'{at}: {guess} — 이 마디는 절마다 가사가 다릅니다')
    sung = {(p['n'], str(p['verse'])) for p in played} | {(p['n'], 'all') for p in played}
    expected = {'all', *(str(v) for v in verses if v not in absent)}  # 통째로 빠진 절은 위에서 알렸다
    for n, texts in written.items():
        lost = [f'"{text}"' if k == 'all' else f'{k}절 "{text}"' for k, text in texts.items() if k in expected and (n, k) not in sung]
        if lost:
            fault = f"{where(by_n[n])}: 적어 둔 가사를 한 번도 부르지 않습니다 — {', '.join(lost)}"
            if score['order']:
                notes.append(fault)
            else:
                errors.append(fault + '. 다음 절의 첫 음절이 도돌이표 앞에 걸린 것이면 score-format.md 의 "못갖춘마디와 도돌이표" 대로 적으세요')
    notes += [f'{v}절은 부르지 않습니다(omit)' for v in score['omit']]
    return list(dict.fromkeys(errors)), questions, notes


# ── 줄 나누기 ──────────────────────────────────────────────────────────

PHRASE_END = re.compile(r'[,;:.!?…。、，；：！？—–]["\'”’)」』]*$')
SENTENCE_END = re.compile(r'[.!?。！？]["\'”’)」』]*$')


def break_cost(measure, lyrics):
    """이 마디 뒤에서 줄을 바꾸는 값 — 구두점이면 0, 쉼표나 긴 음(2분음표 이상)이면 4, 악구 중간이면 8, 낱말 중간이면 12"""
    if lyrics.rstrip().endswith('-'):
        return 12
    if PHRASE_END.search(lyrics.rstrip()):
        return 0
    notes = measure.get('_notes')
    return 4 if notes and (notes[-1]['rest'] or notes[-1]['length'] >= Fraction(1, 2)) else 8


def split_lines(score, played, fits, systems=None, target=4, most=4):
    """부르는 순서를 화면의 줄로 — 가사가 한 줄에 들어가고(fits), 악구·낱말 중간과 한 마디짜리 줄을 되도록 피한다.

    systems 가 있으면(원본을 오려 쓸 때) 원본의 단을 넘는 줄을 만들지 않는다.
    """
    by_n = {m['n']: m for m in score['measures']}
    runs, run = [], []
    for item in played:
        cut = run and (run[-1]['part'] != item['part'] or (systems and systems.get(run[-1]['n']) != systems.get(item['n'])))
        if cut:
            runs.append(run)
            run = []
        run.append(item)
    runs.append(run)
    lines, problems = [], []
    for run in runs:
        texts = [lyric_for(by_n[p['n']], p['verse']) for p in run]
        best = [(0, None)] + [(float('inf'), None)] * len(run)
        for end in range(1, len(run) + 1):
            for begin in range(max(0, end - most), end):
                size = end - begin
                cost = best[begin][0] + (target - size) ** 2 + 1
                cost += 12 if size == 1 and len(run) > 1 else 0
                cost += break_cost(by_n[run[end - 1]['n']], str(texts[end - 1] or '')) if end < len(run) else 0
                cost += 6 * sum(bool(SENTENCE_END.search(str(t or '').rstrip())) for t in texts[begin:end - 1])
                cost += 0 if fits(join_lyrics(texts[begin:end])) else 1000 * size  # 넘치는 마디에 다른 마디를 얹지 않는다
                if cost < best[end][0]:
                    best[end] = (cost, begin)
        cuts, end = [], len(run)
        while end:
            cuts.append((best[end][1], end))
            end = best[end][1]
        for begin, end in reversed(cuts):
            piece = run[begin:end]
            numbers = [p['n'] for p in piece]
            lyrics = join_lyrics(texts[begin:end])
            if str(texts[end - 1] or '').rstrip().endswith('-') and end < len(run):
                lyrics += '-' if re.search(r'[A-Za-zÀ-ÿ]$', lyrics) else ''
                problems.append(f'{len(lines) + 1}번 줄이 낱말 중간에서 끊깁니다: {lyrics} — 다시 그릴 때는 plan.json 의 span 을 '
                                '"13-14.3" 과 "14.4-16" 처럼 음 번호로 나누고 lyrics 를 맞추면 됩니다')
            lines.append({'span': str(numbers[0]) if len(numbers) == 1 else f'{numbers[0]}-{numbers[-1]}',
                          'verse': piece[0]['verse'], 'lyrics': lyrics})
    return lines, problems


def pair_slides(lines, new_slide_per_verse):
    """줄 둘씩 한 화면 — 절마다 새로 시작하는 곡이면 새 절은 새 화면에서."""
    slide, count, verse = 0, 2, None
    for number, line in enumerate(lines, 1):
        if count == 2 or (new_slide_per_verse and line['verse'] != verse):
            slide, count = slide + 1, 0
        count, verse = count + 1, line['verse']
        line.update(line=number, slide=slide)
    return lines


def parse_span(text, score):
    """'1-4', '8,1-2', '4.3-8.2'(4번 마디 셋째 음부터 8번 마디 둘째 음까지) → [(마디, 첫 음, 끝 음)] — 음 번호는 1부터, 없으면 None"""
    order = [m['n'] for m in score['measures']]
    pieces = []
    for part in str(text).split(','):
        m = re.match(r'^\s*(\d+)(?:\.(\d+))?\s*(?:-\s*(\d+)(?:\.(\d+))?)?\s*$', part)
        if not m or int(m.group(1)) not in order or (m.group(3) and int(m.group(3)) not in order):
            raise ScoreError(f'구간 {text!r} 을 읽을 수 없습니다 — "1-4", "8,1-2", "4.3-8.2" 처럼 적으세요')
        first, last = int(m.group(1)), int(m.group(3) or m.group(1))
        begin, end = order.index(first), order.index(last)
        if begin > end:
            raise ScoreError(f'구간 {text!r} 의 앞뒤가 바뀌었습니다 — 되돌아가는 줄은 "8,1-2" 처럼 쉼표로 잇습니다')
        for i in range(begin, end + 1):
            pieces.append((order[i], int(m.group(2)) if m.group(2) and i == begin else None,
                           int(m.group(4)) if m.group(4) and i == end else None))
    return pieces


# ── 두 번 읽어 견주기 ──────────────────────────────────────────────────

def _plain(text):
    """견줄 때는 글자와 숫자만 — 띄어쓰기·구두점·음절 표시는 읽는 방식에 따라 달라진다"""
    return ''.join(c for c in unicodedata.normalize('NFC', str(text or '')).lower() if c.isalnum())


def system_of(measure):
    """'1-2-3' → '1-2' (쪽-단)"""
    return '-'.join(str(measure.get('src', '')).split('-')[:2])


def parse_reading(text):
    """쪽 전체를 다시 읽은 기록 — 한 줄에 '쪽-단 | 절 | 가사', 표시는 '쪽-단 | marks | repeat-start, ending-1'(없으면 none)"""
    out = {}
    for number, row in enumerate(str(text).splitlines(), 1):
        if not row.strip() or row.lstrip().startswith('#'):
            continue
        cells = [c.strip() for c in row.strip().strip('|').split('|', 2)]
        if len(cells) != 3 or not re.match(r'^\d+-\d+$', cells[0]):
            raise ScoreError(f'{number}째 줄을 읽을 수 없습니다: {row.strip()!r} — "1-2 | 1 | 가사" 나 "1-2 | marks | repeat-end" 처럼 적으세요')
        system = out.setdefault(cells[0], {'lyrics': {}, 'marks': None})
        if cells[1].lower() == 'marks':
            names = {name.strip() for name in cells[2].split(',')} - {'', 'none', '없음'}
            unknown = [name for name in names if name not in MARKS and not re.match(r'^ending-\d+$', name)]
            if unknown:
                raise ScoreError(f"{number}째 줄: 모르는 표시 {', '.join(sorted(unknown))} — {', '.join(sorted(MARKS))}, ending-1 … 중에서 적으세요")
            system['marks'] = names
        else:
            system['lyrics'][cells[1].rstrip('.절') or 'all'] = cells[2]
    return out


def _spans(pieces):
    """[(이름표, 글)] → 이어 붙인 글과, 글자마다 어느 이름표에서 왔는지"""
    text, owner = '', []
    for i, (_, piece) in enumerate(pieces):
        plain = _plain(piece)
        text += plain
        owner += [i] * len(plain)
    return text, owner


def cross_read(score, reading):
    """score.json(단마다 크게 본 판독)과 쪽 전체를 따로 읽은 기록이 어긋나는 자리"""
    problems, systems = [], {}
    for measure in score['measures']:
        systems.setdefault(system_of(measure), []).append(measure)
    known = {str(v) for m in score['measures'] for v in (m['lyrics'] if isinstance(m.get('lyrics'), dict) else ['all'])}
    unknown = sorted({v for other in reading.values() for v, text in other['lyrics'].items() if v != 'all' and _plain(text)} - known)
    if unknown and known != {'all'}:
        problems.append(f"{'·'.join(unknown)}절이 score.json 에 없습니다 — 사용자가 빼 달라고 한 절일 때만 두 번째 판독에서 그 줄을 지우세요")
    for name, measures in systems.items():
        lyrics = [{'all': m['lyrics']} if isinstance(m.get('lyrics'), str) else (m.get('lyrics') or {}) for m in measures]
        page, line = (name.split('-') + ['?'])[:2]
        place = f'{page}쪽 {line}단'
        other = reading.get(name)
        if other is None:
            if any(_plain(t) for d in lyrics for t in d.values()):
                problems.append(f'{place}: 쪽 전체 판독에 이 단이 없습니다')
            continue
        mine = {verse for d in lyrics for verse, text in d.items() if _plain(text)}
        for verse in sorted((mine | {v for v, t in other['lyrics'].items() if _plain(t)}) - set(unknown)):
            own = [(m, d.get(verse, '')) for m, d in zip(measures, lyrics)]
            shared = [(m, d.get(verse) or d.get('all', '')) for m, d in zip(measures, lyrics)]
            theirs = other['lyrics'].get(verse, other['lyrics'].get('all', '') if verse not in other['lyrics'] else '')
            if verse == 'all' and 'all' not in other['lyrics']:
                continue  # 함께 부르는 가사는 절마다 견줄 때 본다
            if verse not in mine and 'all' in mine:
                own = shared
            if not _plain(theirs):
                problems.append(f'{place}: 쪽 전체 판독에 {verse}절이 없습니다')
                continue
            best = max((own, shared), key=lambda p: difflib.SequenceMatcher(None, _spans(p)[0], _plain(theirs), autojunk=False).ratio())
            problems += _differences(best, _plain(theirs), lambda m: f'{where(m)} {verse}절', '단별', '쪽 전체')
        marks = {mark for m in measures for mark in m.get('marks') or []} | {f'ending-{k}' for m in measures for k in _ending(m)}
        if other['marks'] is None:
            problems.append(f'{place}: 쪽 전체 판독에 marks 줄이 없습니다(없으면 none)')
        elif other['marks'] != marks:
            say = lambda names: ', '.join(sorted(names)) or '없음'
            problems.append(f"{place}: 반복 표시가 다릅니다 — 단별 {say(marks - other['marks'])} / 쪽 전체 {say(other['marks'] - marks)}")
    return problems


def _differences(pieces, theirs, label, mine_name, their_name):
    """이어 붙인 글을 견줘 어긋난 자리를 이름표마다 한 줄로"""
    text, owner = _spans(pieces)
    at = {}
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(None, text, theirs, autojunk=False).get_opcodes():
        if op != 'equal':
            who = owner[max(i1 - 1, 0) if op == 'insert' else i1] if owner else 0
            low, high = at.get(who, (j1, j2))
            at[who] = (min(low, j1), max(high, j2))
    return [f"{label(pieces[who][0])}: {mine_name} '{str(pieces[who][1]).strip()}' / {their_name} '…{theirs[max(0, j1 - 4):j2 + 4]}…'"
            for who, (j1, j2) in sorted(at.items())]


def lyric_faults(shown, sung, most=8):
    """화면의 가사를 이어 붙인 것이 부르는 순서대로 이어 붙인 가사와 같은가 — 누락·끼어듦·다름을 자리와 함께.

    shown: [(슬라이드 번호, 글)], sung: [(마디, 절, 글)]
    """
    want, owner = _spans([((m, verse), text) for m, verse, text in sung])
    have, slide = _spans(shown)
    faults = []
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(None, want, have, autojunk=False).get_opcodes():
        if op == 'equal':
            continue
        m, verse, _ = sung[owner[min(i1, len(owner) - 1)]] if owner else ({'n': 0}, 1, '')
        number = shown[slide[min(j1, len(slide) - 1)]][0] if slide else 1
        what = {'delete': f"'{want[i1:i2][:30]}' 이 빠졌습니다", 'insert': f"'{have[j1:j2][:30]}' 이 더 들어갔습니다",
                'replace': f"'{want[i1:i2][:30]}' 이 '{have[j1:j2][:30]}' 로 바뀌었습니다"}[op]
        faults.append(f'{number}번 슬라이드: {where(m)} {verse}절의 {what}')
    return faults[:most] + ([f'가사가 어긋난 곳이 {len(faults) - most}곳 더 있습니다'] if len(faults) > most else [])
