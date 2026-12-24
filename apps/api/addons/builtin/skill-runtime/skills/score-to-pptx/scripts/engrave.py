"""기보 엔진(Verovio)으로 멜로디 한 줄을 다시 그린다 — 줄을 새로 나누거나 조를 옮길 때.

MusicXML 을 만드는 부분은 표준 라이브러리만 쓴다. 그리기는 verovio(SVG)와 resvg(투명 배경 PNG)가 한다.
"""
import re
from fractions import Fraction
from xml.sax.saxutils import escape

from score_model import ScoreError, key_alters, load_score, measure_length, parse_span, transpose_note, transposition

DIVISIONS = 96  # 4분음표를 나눈 수 — 32분 셋잇단음표까지 나누어떨어진다
TYPES = {'1': 'whole', '2': 'half', '4': 'quarter', '8': 'eighth', '16': '16th', '32': '32nd'}
FLAGS = {'8': 1, '16': 2, '32': 3}
ACCIDENTAL_NAMES = {0: 'natural', 1: 'sharp', 2: 'double-sharp', -1: 'flat', -2: 'flat-flat'}
UNITS_PER_SPACE = 18  # Verovio 의 기본 크기에서 오선 한 칸의 폭(쪽 단위)
MAX_STRETCH = 1.7


def _beat(time):
    """꼬리를 묶는 단위 — 겹박자(6/8·9/8·12/8)는 점4분음표, 나머지는 한 박"""
    beats, unit = time
    if unit >= 8 and beats % 3 == 0:
        return Fraction(3, unit)
    return Fraction(1, 4) if unit >= 4 else Fraction(1, unit)


def beam_marks(notes, time):
    """음표마다 [(꼬리 단계, begin|continue|end|forward hook|backward hook)]"""
    marks = [[] for _ in notes]
    groups, group, at = [], [], Fraction(0)
    for i, note in enumerate(notes):
        beat = at // _beat(time)
        joinable = not note['rest'] and note['den'] in FLAGS
        if group and (not joinable or beat != group[0][1]):
            groups.append([g[0] for g in group])
            group = []
        if joinable:
            group.append((i, beat))
        at += note['length']
    if group:
        groups.append([g[0] for g in group])
    for members in groups:
        if len(members) < 2:
            continue
        for level in range(1, 4):
            has = [FLAGS[notes[i]['den']] >= level for i in members]
            for j, i in enumerate(members):
                if not has[j]:
                    continue
                left, right = j > 0 and has[j - 1], j + 1 < len(members) and has[j + 1]
                if left or right:
                    marks[i].append((level, 'continue' if left and right else 'end' if left else 'begin'))
                else:
                    marks[i].append((level, 'backward hook' if j > 0 else 'forward hook'))
    return marks


def _note_xml(note, accidental, beams, tuplet, tie_stop, tie_start, slur_starts, slur_stops):
    duration = int(note['length'] * 4 * DIVISIONS)
    parts = ['<note>']
    if note['rest']:
        parts.append('<rest measure="yes"/>' if note['den'] == 'm' else '<rest/>')
    else:
        alter = f"<alter>{note['alter']}</alter>" if note['alter'] else ''
        parts.append(f"<pitch><step>{note['step']}</step>{alter}<octave>{note['octave']}</octave></pitch>")
    parts.append(f'<duration>{duration}</duration>')
    parts += ['<tie type="stop"/>'] * tie_stop + ['<tie type="start"/>'] * tie_start
    parts.append('<voice>1</voice>')
    if note['den'] != 'm':
        parts.append(f"<type>{TYPES[note['den']]}</type>" + '<dot/>' * note['dots'])
    if accidental is not None:
        parts.append(f'<accidental>{ACCIDENTAL_NAMES[accidental]}</accidental>')
    if note['triplet']:
        parts.append('<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>')
    parts += [f'<beam number="{level}">{kind}</beam>' for level, kind in beams]
    extra = ['<tied type="stop"/>'] * tie_stop + ['<tied type="start"/>'] * tie_start
    extra += [f'<slur type="stop" number="{n}"/>' for n in slur_stops] + [f'<slur type="start" number="{n}"/>' for n in slur_starts]
    if tuplet:
        extra.append(f'<tuplet type="{tuplet}"/>')
    if note['fermata']:
        extra.append('<fermata/>')
    if extra:
        parts.append('<notations>' + ''.join(extra) + '</notations>')
    return ''.join(parts) + '</note>'


def _triplet_marks(notes):
    marks, at, begin = [''] * len(notes), Fraction(0), None
    for i, note in enumerate(notes):
        if not note['triplet']:
            begin, at = None, Fraction(0)
            continue
        if begin is None:
            begin, marks[i] = i, 'start'
        at += note['length']
        # 셋잇단 한 묶음은 보통 음길이(2·4·8분음표)가 되는 자리에서 끝난다
        if i > begin and at in (Fraction(1, 2), Fraction(1, 4), Fraction(1, 8), Fraction(1, 16)):
            marks[i], begin, at = 'stop', None, Fraction(0)
    return marks


def line_measures(score, span, transpose=None):
    """구간의 마디들 — 마디 중간에서 자르면 잘린 부분만. 이조하면 조표와 음을 함께 옮긴다."""
    by_n = {m['n']: m for m in score['measures']}
    result = []
    for n, first, last in parse_span(span, score):
        measure = by_n[n]
        notes = measure.get('_notes')
        if notes is None:
            raise ScoreError(f'{n}번 마디에 notes 가 없습니다 — 다시 그리려면 음표를 적어야 합니다')
        if (first or 1) > len(notes) or (last or 1) > len(notes) or (first and last and first > last):
            raise ScoreError(f'{span!r}: {n}번 마디의 음은 {len(notes)}개입니다')
        cut = notes[(first or 1) - 1:last or len(notes)]
        key = measure['_key']
        if transpose:
            steps, semis, key = transposition(measure['_key'], transpose if re.match(r'^[+-]\d', transpose) else
                                              _moved_target(score, measure, transpose))
            cut = [transpose_note(note, steps, semis) for note in cut]
        whole = len(cut) == len(notes)
        full = whole and sum((x['length'] for x in cut), Fraction(0)) == measure_length(measure['_time'])
        offset = sum((x['length'] for x in notes[:(first or 1) - 1]), Fraction(0))
        result.append({'n': n, 'notes': cut, 'key': key, 'time': measure['_time'], 'full': full, 'offset': offset,
                       'last': measure is score['measures'][-1] and (last is None or last == len(notes))})
    return result


def _moved_target(score, measure, target):
    """곡 중간에 조가 바뀌면 첫 조성을 target 으로 옮긴 만큼 같은 반음 수로 옮긴다."""
    first = score['measures'][0]['_key']
    if measure['_key'] == first:
        return target
    _, semis, _ = transposition(first, target)
    return f'{semis:+d}' if semis else '+0'


def line_musicxml(measures, show_time=False, final=False):
    """한 줄짜리 악보. 줄마다 음자리표·조표를 다시 적고, 도돌이표는 적지 않는다(이미 부르는 순서로 풀었다)."""
    flat = [(i, j) for i, m in enumerate(measures) for j in range(len(m['notes']))]
    note_at = {position: measures[position[0]]['notes'][position[1]] for position in flat}
    ties = {}
    for current, following in zip(flat, flat[1:]):
        a, b = note_at[current], note_at[following]
        if a.get('tie') and not a['rest'] and not b['rest'] and (a['step'], a['alter'], a['octave']) == (b['step'], b['alter'], b['octave']):
            ties.setdefault(current, [0, 0])[1] = 1
            ties.setdefault(following, [0, 0])[0] = 1
    slurs, opened = {}, []
    for position in flat:
        note = note_at[position]
        opened += [position] * note['slur_open']
        for _ in range(note['slur_close']):
            if opened:  # 앞줄에서 넘어온 이음줄은 이 줄에 시작이 없다
                begin = opened.pop()
                number = len(slurs) % 6 + 1
                slurs[(begin, position, number)] = True
    out = ['<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name></part-name>'
           '</score-part></part-list><part id="P1">']
    key = time = None
    for i, measure in enumerate(measures):
        out.append(f'<measure number="{i + 1}"' + ('' if measure['full'] else ' implicit="yes"') + '>')
        attributes = ''
        if i == 0:
            attributes += f'<divisions>{DIVISIONS}</divisions>'
        if key is None or measure['key']['fifths'] != key['fifths']:
            attributes += f"<key><fifths>{measure['key']['fifths']}</fifths></key>"
        if (i == 0 and show_time) or (time is not None and measure['time'] != time):
            attributes += f"<time><beats>{measure['time'][0]}</beats><beat-type>{measure['time'][1]}</beat-type></time>"
        if i == 0:
            attributes += '<clef><sign>G</sign><line>2</line></clef>'
        key, time = measure['key'], measure['time']
        out.append(f'<attributes>{attributes}</attributes>' if attributes else '')
        state = {}
        beams = beam_marks(_padded(measure), measure['time'])[-len(measure['notes']):]
        tuplets = _triplet_marks(measure['notes'])
        for j, note in enumerate(measure['notes']):
            position, accidental = (i, j), None
            stop, start = ties.get(position, (0, 0))
            if not note['rest']:
                place = (note['step'], note['octave'])
                current = state.get(place, key_alters(key['fifths']).get(note['step'], 0))
                if note['alter'] != current and not (stop and j == 0):
                    accidental = note['alter']
                    state[place] = note['alter']
            out.append(_note_xml(note, accidental, beams[j], tuplets[j], stop, start,
                                 [n for (a, _, n) in slurs if a == position], [n for (_, b, n) in slurs if b == position]))
        if i == len(measures) - 1:
            style = 'light-heavy' if final else 'regular' if measure['full'] or measure['last'] else 'none'
            out.append(f'<barline location="right"><bar-style>{escape(style)}</bar-style></barline>')
        out.append('</measure>')
    out.append('</part></score-partwise>')
    return ''.join(out)


def _padded(measure):
    """마디 중간부터 시작하는 조각도 원래 박자 자리에서 꼬리를 묶게 앞에 쉼표 하나를 가정한다."""
    if not measure['offset']:
        return measure['notes']
    return [{'rest': True, 'den': '4', 'length': measure['offset']}, *measure['notes']]


def render_line(xml, spaces, px_per_space=40, color='#000000'):
    """MusicXML 한 줄 → 투명 배경 이미지. spaces 는 화면 폭에 들어가는 오선 칸 수 — 짧으면 펴고, 넘치면 넘친 비율을 돌려준다."""
    import io
    import resvg_py
    import verovio
    from PIL import Image
    verovio.enableLog(verovio.LOG_ERROR)

    def layout(breaks, width):
        tk = verovio.toolkit()
        tk.setOptions({'breaks': breaks, 'pageWidth': int(width), 'header': 'none', 'footer': 'none', 'adjustPageHeight': True,
                       'adjustPageWidth': breaks == 'none', 'scale': 100, 'minLastJustification': 0.0, 'svgViewBox': True,
                       'pageMarginLeft': 0, 'pageMarginRight': 0, 'pageMarginTop': 60, 'pageMarginBottom': 60})
        if not tk.loadData(xml):
            raise ScoreError('기보 엔진이 악보를 읽지 못했습니다')
        svg = tk.renderToSVG(1)
        w, h = (float(v) for v in re.search(r'viewBox="0 0 ([\d.]+) ([\d.]+)"', svg).groups())
        return svg, w, h, tk.getPageCount(), svg.count('class="system"')

    svg, natural, height, _, _ = layout('none', 60000)
    page = spaces * UNITS_PER_SPACE
    crowded = natural / page
    if crowded < 1:
        wide = min(page, natural * MAX_STRETCH)
        stretched = layout('auto', wide)
        if stretched[3] == 1 and stretched[4] == 1:
            svg, natural, height = stretched[:3]
    png = resvg_py.svg_to_bytes(svg_string=svg, width=int(natural / UNITS_PER_SPACE * px_per_space))
    image = Image.open(io.BytesIO(bytes(png))).convert('RGBA')
    ratio = image.width / natural
    lines = [float(v) for v in re.findall(r'<path d="M\d+ ([\d.]+) L\d+ \1"', svg)[:5]]
    margin = [float(v) for v in re.findall(r'class="page-margin" transform="translate\(([\d.]+), ?([\d.]+)\)"', svg)[0]]
    top = (lines[0] + margin[1]) / 10 * ratio  # 안쪽 그림은 열 배 단위다
    return {'image': image, 'top': top, 'sp': UNITS_PER_SPACE * ratio, 'crowded': crowded}


def engrave(score, span, spaces, transpose=None, show_time=False, final=False):
    return render_line(line_musicxml(line_measures(score, span, transpose), show_time, final), spaces)


if __name__ == '__main__':  # 표기 확인용: engrave.py score.json 구간 → MusicXML
    import json
    import sys
    loaded = load_score(json.load(open(sys.argv[1], encoding='utf-8')))
    print(line_musicxml(line_measures(loaded, sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else None), show_time=True))
