#!/usr/bin/env python3
"""악보 → 가사·오선 PPTX. 단계마다 한 명령이다: env · scan · check · plan · compare · build · verify (사용법은 SKILL.md)."""
import argparse
import contextlib
import hashlib
import json
import os
import re
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.dont_write_bytecode = True

import score_model as model  # noqa: E402

WORK = '.score'
SCORE, PLAN, LAYOUT = f'{WORK}/score.json', f'{WORK}/plan.json', f'{WORK}/layout.json'
SECOND = f'{WORK}/second.txt'
DRAFTS = f'{WORK}/drafts'  # build --draft 가 만든 파일의 내용(SHA-256) — 검사를 통과한 정식 build 가 그 파일을 지운다
DRAFT_NAME = re.compile(r'-초안(-\d+)?(\.pptx|-미리보기\.png)$')


def fail(message):
    print(f'중단: {message}')
    sys.exit(1)


def read(path, hint):
    if not os.path.exists(path):
        fail(f'{path} 가 없습니다 — {hint}')
    with open(path, encoding='utf-8') as f:
        try:
            return json.load(f)
        except json.JSONDecodeError as e:
            fail(f'{path} 의 JSON 이 깨졌습니다: {e}')


def dump(measures_key, data):
    """마디·줄 하나를 한 줄로 적은 JSON — 고치기 쉽게"""
    rows = ',\n  '.join(json.dumps(item, ensure_ascii=False) for item in data[measures_key])
    head = {k: v for k, v in data.items() if k != measures_key}
    body = ''.join(f' {json.dumps(k)}: {json.dumps(v, ensure_ascii=False)},\n' for k, v in head.items())
    return f'{{\n{body} "{measures_key}": [\n  {rows}\n ]\n}}\n'


def write(path, text):
    os.makedirs(os.path.dirname(path) or '.', exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        f.write(text)


# ── 환경 ───────────────────────────────────────────────────────────────

def missing_tools(engrave=False):
    import importlib.util
    need = {'numpy': 'numpy', 'PIL': 'Pillow', 'pptx': 'python-pptx', 'pymupdf': 'PyMuPDF'}
    if engrave:
        need.update(verovio='verovio(기보 엔진)', resvg_py='resvg-py')
    lost = [name for module, name in need.items() if importlib.util.find_spec(module) is None]
    if not shutil.which('soffice') or not _has_impress():
        lost.append('LibreOffice Impress(슬라이드 그리기)')
    return lost


def _has_impress():
    program = os.path.dirname(os.path.realpath(shutil.which('soffice') or ''))
    return any(os.path.exists(os.path.join(program, name)) for name in ('libsdlo.so', 'libsdlo.dylib'))


def cmd_env(_):
    import deck
    lost = missing_tools(engrave=True)
    if not os.path.exists(deck.FONT_FILES[0]):
        lost.append('나눔고딕 ExtraBold 글꼴')
    if lost:
        fail('이 작업 공간에 없는 도구: ' + ', '.join(lost) + ' — 설치할 수 없으니 사용자에게 알리고 멈추세요')
    print('준비됨: 기보 엔진 · 슬라이드 그리기 · 나눔고딕 ExtraBold')


# ── 원본에서 마디 찾기 ─────────────────────────────────────────────────

def cmd_scan(args):
    import staves
    pages, images = [], staves.load_pages(args.files)
    for number, image in enumerate(images, 1):
        image, angle = staves.deskew(image)
        path = f'{WORK}/pages/page-{number}.png'
        os.makedirs(os.path.dirname(path), exist_ok=True)
        image.save(path)
        images[number - 1] = image
        pages.append({'page': number, 'image': path, 'angle': round(angle, 2), 'systems': staves.detect(image)})
    staves.number_measures(pages)
    if args.merge or args.split:
        try:
            staves.correct(pages, args.merge, args.split)
        except ValueError as e:
            fail(str(e))
        staves.number_measures(pages)
    write(LAYOUT, json.dumps({'pages': pages}, ensure_ascii=False))
    os.makedirs(f'{WORK}/view', exist_ok=True)
    for old in os.listdir(f'{WORK}/view'):
        os.remove(f'{WORK}/view/{old}')
    measures, reading = [], []
    for page, image in zip(pages, images):
        print(f"{page['page']}쪽: 단 {len(page['systems'])}개" + (f" (기울기 {page['angle']}도를 바로잡음)" if page['angle'] else ''))
        if not page['systems']:
            print('  오선을 찾지 못했습니다 — 휘거나 흐린 사진입니다. 더 반듯한 사진이나 PDF 를 요청하세요.')
            continue
        staves.draw_marks(image, page['systems']).save(f"{WORK}/view/marks-{page['page']}.png")
        views = []
        for i, system in enumerate(page['systems']):
            following = page['systems'][i + 1]['staves'][0] if i + 1 < len(page['systems']) else None
            limit = following['lines'][0] - following['sp'] * 2.5 if following else image.height
            view = f"{WORK}/view/{page['page']}-{system['system']}.png"
            shot = staves.view_system(image, system, limit)
            shot.save(view)
            views.append((f"{page['page']}-{system['system']}", shot))
            hints = []
            for m in system['measures']:
                marks = [name for name, on in (('repeat-start', m['repeat_start']), ('repeat-end', m['repeat_end'])) if on]
                hints += [f"{m['n']}번 {mark}" for mark in marks]
                measures.append({'n': m['n'], 'src': m['src'], **({'marks': marks} if marks else {}), 'lyrics': {'1': ''}})
            numbers = [m['n'] for m in system['measures']]
            print(f"  {system['system']}단: {numbers[0]}~{numbers[-1]}번 마디 → {view}" + (f"  (찾은 도돌이표: {', '.join(hints)})" if hints else '')
                  if numbers else f"  {system['system']}단: 마디를 찾지 못했습니다")
        for i, (names, group) in enumerate(staves.reading_sheets(views), 1):
            path = f"{WORK}/view/read-{page['page']}-{i}.png"
            group.save(path)
            reading.append(f"{path}({', '.join(names)})")
        if page['systems'][0]['staves'][0]['sp'] < 8:
            print('  원본의 해상도가 낮습니다 — 오려 쓴 오선이 흐려질 수 있으니 더 선명한 원본이 있는지 물어보거나 다시 그리세요(engrave).')
    if not measures:
        return
    print('\n마디 번호가 세로줄과 맞는지: ' + ', '.join(f"{WORK}/view/marks-{p['page']}.png" for p in pages if p['systems']))
    print('첫 번째 판독(단마다 크게): ' + ', '.join(reading))
    print(f'두 번째 판독(쪽 전체, {SECOND} 에 적는다): ' + ', '.join(p['image'] for p in pages if p['systems']))
    if os.path.exists(SCORE) and not args.force:
        print(f'{SCORE} 는 그대로 두었습니다(--force 로 새로 만듭니다).')
    else:
        write(SCORE, dump('measures', {'title': '', 'key': '', 'time': '4/4', 'verses': [1], 'verse_by': 'repeat', 'measures': measures}))
        print(f'{SCORE} 에 마디 {len(measures)}개의 빈 표를 만들었습니다 — 가사·표시를 채우세요.')


# ── 확인·분할 ──────────────────────────────────────────────────────────

def load(strict=True):
    try:
        score = model.load_score(read(SCORE, '먼저 scan 을 실행하세요'))
        played = model.unfold(score)
    except model.ScoreError as e:
        fail(str(e))
    errors, questions, score['notes'] = model.verse_faults(score, played)
    score['errors'] += errors
    score['questions'] += questions
    if strict and score['errors']:
        fail('score.json 을 먼저 고치세요\n  ' + '\n  '.join(score['errors']))
    return score, played


def cross_reading(score):
    """두 번 읽은 것이 어긋나는 자리. 두 번째 판독이 없으면 그것이 문제다."""
    if not os.path.exists(SECOND):
        return [f'두 번째 판독이 없습니다 — 쪽 전체 그림({WORK}/pages/page-1.png …)을 따로 읽어 {SECOND} 에 적으세요']
    with open(SECOND, encoding='utf-8') as f:
        try:
            return model.cross_read(score, model.parse_reading(f.read()))
        except model.ScoreError as e:
            return [f'{SECOND}: {e}']


def scanned_marks(score):
    """세로줄 검사가 찾은 도돌이표 점이 score.json 에 빠졌는지"""
    if not os.path.exists(LAYOUT):
        return []
    by_src = {m.get('src'): m for m in score['measures']}
    found = [(m['src'], mark) for page in read(LAYOUT, '먼저 scan 을 실행하세요')['pages'] for system in page['systems'] for m in system['measures']
             for mark in ('repeat-start', 'repeat-end') if m[mark.replace('-', '_')]]
    return [f'{model.where(by_src[src])}: 세로줄 옆에서 {mark} 를 찾았는데 score.json 에 없습니다'
            for src, mark in found if src in by_src and mark not in (by_src[src].get('marks') or [])]


def runs_text(played):
    """부르는 순서를 '1~9(1절) → 2~5(2절)' 로"""
    out, start = [], None
    for i, item in enumerate(played):
        if start is None:
            start = item
        following = played[i + 1] if i + 1 < len(played) else None
        if following is None or following['part'] != item['part'] or following['verse'] != item['verse']:
            out.append(f"{start['n']}~{item['n']}({item['verse']}절)" if start['n'] != item['n'] else f"{item['n']}({item['verse']}절)")
            start = None
    return ' → '.join(out)


def cmd_check(_):
    score, played = load(strict=False)
    print(f"마디 {len(score['measures'])}개, 부르는 마디 {len(played)}개")
    print('부르는 순서: ' + runs_text(played))
    crossed = cross_reading(score)
    score['warnings'] += scanned_marks(score)
    for title, items in (('고쳐야 할 것', score['errors']), ('원본과 다시 대조할 것', score['warnings']),
                         ('두 판독이 어긋난 곳(그 단의 그림을 다시 보고, 그래도 모르면 ask_human)', crossed),
                         ('사용자에게 물을 것(ask_human)', score['questions']), ('부르지 않는 가사(최종 답변에 적을 것)', score['notes'])):
        if items:
            print(f'\n{title}:')
            for item in items:
                print(f'  - {item}')
    empty = [m['n'] for m in score['measures'] if not m.get('lyrics') or not any(str(v).strip() for v in (m['lyrics'].values() if isinstance(m['lyrics'], dict) else [m['lyrics']]))]
    if empty:
        print(f"\n가사가 빈 마디: {', '.join(map(str, empty))} — 간주·쉼표가 맞는지 보세요")
    if score['errors']:
        sys.exit(1)
    if not score['warnings'] and not score['questions'] and not crossed:
        print('\n문제를 찾지 못했습니다 — 두 판독이 같습니다.')


def table(plan, score):
    by_n = {m['n']: m for m in score['measures']}
    rows = ['| 슬라이드 | 줄 | 마디 | 원본 자리 | 절 | 가사 |', '|---|---|---|---|---|---|']
    for line in plan['lines']:
        numbers = [p[0] for p in model.parse_span(line['span'], score)]
        first, last = by_n[numbers[0]].get('src', '-'), by_n[numbers[-1]].get('src', '-')
        rows.append(f"| {line['slide']} | {line['line']} | {line['span']} | {first if first == last else f'{first} ~ {last}'} | {line['verse']} | {line['lyrics']} |")
    return '\n'.join(rows)


def cmd_plan(args):
    import deck
    score, played = load()
    if args.staff == 'crop' and args.transpose:
        fail('이조하려면 --staff engrave 로 다시 그려야 합니다')
    systems = {m['n']: '-'.join(str(m.get('src', '')).split('-')[:2]) for m in score['measures']} if args.staff == 'crop' else None
    lines, problems = model.split_lines(score, played, deck.fits_line, systems, target=args.per_line, most=args.per_line)
    model.pair_slides(lines, new_slide_per_verse=score['verse_by'] == 'song')
    plan = {'staff': args.staff, **({'transpose': args.transpose} if args.transpose else {}), 'lines': lines}
    problems += [f"{line['line']}번 줄의 가사가 44pt 로 넘칩니다: {line['lyrics']}" for line in lines if not deck.fits_line(line['lyrics'])]
    write(PLAN, dump('lines', plan))
    print(table(plan, score))
    print(f"\n슬라이드 {lines[-1]['slide']}장, 줄 {len(lines)}개 → {PLAN}")
    for problem in problems:
        print(f'  - {problem}')


def order_problems(plan, score, played):
    """분할표가 부르는 순서와 같은지 — 빠지거나 겹치거나 자리가 바뀐 마디. 절마다 다른 가사는 lyric_faults 가 본다."""
    got = []
    for line in plan['lines']:
        for n, first, _ in model.parse_span(line['span'], score):
            if not (first and first > 1 and got and got[-1] == n):  # 마디 중간에서 나눈 줄의 뒷부분은 같은 마디다
                got.append(n)
    want = [p['n'] for p in played]
    if got == want:
        return []
    at = next((i for i, (a, b) in enumerate(zip(got, want)) if a != b), min(len(got), len(want)))
    say = lambda items: f'{items[at]}번 마디' if at < len(items) else '끝'
    return [f'분할표가 부르는 순서와 {at + 1}번째로 부르는 마디부터 다릅니다 — 분할표 {say(got)}, 순서 {say(want)}']


# ── 다시 그린 것과 원본 견주기 ─────────────────────────────────────────

def cmd_compare(_):
    from PIL import Image
    import engrave
    lost = missing_tools(engrave=True)
    if lost:
        fail('이 작업 공간에 없는 도구: ' + ', '.join(lost))
    score, _ = load()
    layout = read(LAYOUT, '먼저 scan 을 실행하세요')
    os.makedirs(f'{WORK}/compare', exist_ok=True)
    for page in layout['pages']:
        for system in page['systems']:
            numbers = [m['n'] for m in system['measures'] if any(s['n'] == m['n'] and s['_notes'] for s in score['measures'])]
            if not numbers:
                continue
            with Image.open(f"{WORK}/view/{page['page']}-{system['system']}.png") as im:
                original = im.convert('RGB')
            drawn = engrave.engrave(score, ','.join(map(str, numbers)), 95, show_time=True)['image']
            drawn = drawn.resize((original.width, round(drawn.height * original.width / drawn.width)), Image.LANCZOS)
            out = Image.new('RGB', (original.width, original.height + drawn.height + 20), 'white')
            out.paste(original, (0, 0))
            out.paste((225, 235, 250), (0, original.height, original.width, out.height))
            out.paste(drawn, (0, original.height + 10), drawn)
            path = f"{WORK}/compare/{page['page']}-{system['system']}.png"
            out.save(path)
            print(f'{path}: 위 원본, 아래(하늘색) 다시 그린 {numbers[0]}~{numbers[-1]}번 마디')
    print('마디마다 음의 개수·높낮이 움직임·길이를 위아래로 견주고, 다른 마디는 score.json 을 고친 뒤 다시 실행하세요.')


# ── 만들기 ─────────────────────────────────────────────────────────────

def staff_images(plan, score, args):
    import deck
    mode, spaces = plan.get('staff', 'crop'), (deck.SLIDE_W - 2 * deck.SIDE) / 0.15
    result, crowded = [], []
    pages, where = {}, {}
    if any(line.get('staff', mode) == 'crop' for line in plan['lines']):
        import staves
        from PIL import Image
        for page in read(LAYOUT, '먼저 scan 을 실행하세요')['pages']:
            pages[page['page']] = Image.open(page['image']).convert('L')
            for system in page['systems']:
                for i, m in enumerate(system['measures']):
                    where[m['src']] = (page['page'], system, i)
    by_n = {m['n']: m for m in score['measures']}
    for i, line in enumerate(plan['lines']):
        spans = model.parse_span(line['span'], score)
        if line.get('staff', mode) == 'engrave':
            import engrave
            final = i == len(plan['lines']) - 1
            drawn = engrave.engrave(score, line['span'], spaces, plan.get('transpose'), show_time=i == 0, final=final)
            if drawn['crowded'] > 1.2:
                crowded.append(f"{line['line']}번 줄({line['span']}): 음표가 많아 {drawn['crowded']:.1f}배로 눌립니다 — 줄을 나누세요")
            result.append(drawn)
            continue
        if any(first or last for _, first, last in spans):
            raise model.ScoreError(f"{line['line']}번 줄: 원본을 오려 쓸 때는 마디 중간에서 나눌 수 없습니다 — 그 줄에 \"staff\": \"engrave\" 를 적고 notes 를 채우세요")
        pieces, group = [], []
        for n, _, _ in spans:
            place = where.get(by_n[n].get('src'))
            if place is None:
                raise model.ScoreError(f'{n}번 마디의 src 를 원본에서 찾을 수 없습니다')
            if group and (group[-1][0] != place[0] or group[-1][1] is not place[1] or place[2] != group[-1][2] + 1):
                pieces.append(group)
                group = []
            group.append(place)
        pieces.append(group)
        result.append(staves.join_pieces([staves.cut(pages[g[0][0]], g[0][1], g[0][2], g[-1][2], chords=args.chords, with_header=k == 0)
                                          for k, g in enumerate(pieces)]))
    return result, crowded


def cmd_build(args):
    plan = read(PLAN, '먼저 plan 을 실행하세요')
    score, played = load()
    engraved = any(line.get('staff', plan.get('staff')) == 'engrave' for line in plan['lines'])
    lost = missing_tools(engrave=engraved)
    if lost:
        fail('이 작업 공간에 없는 도구: ' + ', '.join(lost))
    crossed = cross_reading(score)
    if args.draft:
        if args.out and not swept(args.out):
            fail('초안은 작업 폴더 안의, 숨기지 않은 폴더에만 만듭니다 — --out 에 그런 이름을 주세요')  # 훑지 않는 곳의 초안은 정리하지 못하고 남는다
        return build_deck(args, plan, score, played, unconfirmed=score['questions'] + crossed)
    if score['questions'] and not args.answered:
        fail('확신이 없는 마디가 남아 있습니다 — ask_human 으로 묻고 답을 반영한 뒤 unsure 를 지우세요'
             '(사용자가 그대로 진행하라고 답했으면 --answered)\n  ' + '\n  '.join(score['questions']))
    if crossed and not args.answered:
        fail('두 판독이 맞지 않습니다 — 어긋난 단의 그림을 다시 보고 틀린 쪽을 고치세요. 그래도 알 수 없으면 ask_human 으로 쪽·마디를 짚어 묻고, '
             '답을 반영한 뒤 --answered 로 만드세요\n  ' + '\n  '.join(crossed))
    drop_drafts(keep=build_deck(args, plan, score, played))


def build_deck(args, plan, score, played, unconfirmed=None):
    """PPTX 를 만들고 검사한다. unconfirmed 가 있으면(None 이 아니면) 초안이다 — 확인하지 못한 곳을 알리고, 검사에 걸려도 실패로 끝내지 않는다. 만든 파일 이름을 돌려준다."""
    import deck
    draft = unconfirmed is not None
    try:
        images, problems = staff_images(plan, score, args)
        lines = placed_lines(plan, score)
    except model.ScoreError as e:
        fail(str(e))
    for line, staff in zip(lines, images):
        line['staff'] = staff
        if staff.get('clipped'):
            problems.append(f"{line['line']}번 줄({line['span']}): 오선에서 먼 음표가 잘렸습니다 — 이 줄은 \"staff\": \"engrave\" 로 다시 그리세요")
    title = str(args.title or score['title'])
    name = args.out or re.sub(r'[\\/:*?"<>|\s]+', '_', title).strip('_.-') or '악보'  # '-' 로 시작하는 파일 이름은 명령의 옵션으로 읽힌다
    stem = name[:-5] if name.lower().endswith('.pptx') else name
    pptx = draft_name(stem) if draft else f'{stem}.pptx'
    made = deck.build(lines, pptx, title=title, background=args.background, text_color=args.text_color, staff_color=args.staff_color,
                      outline=args.outline)
    print(f"만듦: {pptx} (가사 {made['font_size']}pt)")
    if draft:
        remember_drafts(pptx)  # 그림을 그리다 멈춰도 초안인 줄 알게 먼저 적는다
    finish(pptx, lines, score, played, plan, problems + made['problems'], unconfirmed)
    if draft:
        remember_drafts(preview_of(pptx))
    return pptx


def preview_of(pptx):
    return f'{pptx[:-5]}-미리보기.png'


def digest(path):
    whole = hashlib.sha256()
    with open(path, 'rb') as f:
        for piece in iter(lambda: f.read(1 << 20), b''):  # 1MB 씩 — 큰 파일을 통째로 올리지 않는다
            whole.update(piece)
    return whole.hexdigest()


def remember_drafts(*paths):
    """만든 초안의 내용을 적어 둔다. 초안마다 파일 하나이고 이름이 내용의 SHA-256 이라, 하나가 깨져도 나머지를 알아본다."""
    for path in paths:
        write(f'{DRAFTS}/{digest(path)}', path)


def inside(path):
    return os.path.realpath(path).startswith(os.path.realpath('.') + os.sep)


def swept(path):
    """draft_like 가 훑는 폴더에 놓이는 이름인가 — 작업 폴더 안이고 숨은 폴더가 아니다. 폴더 링크는 가리키는 곳으로 본다."""
    folder = os.path.relpath(os.path.realpath(os.path.dirname(path) or '.'), os.path.realpath('.'))
    return folder == '.' or not any(part.startswith('.') for part in folder.split(os.sep))  # 밖이면 '..' 로 시작한다


def is_draft(path):
    """이 스크립트가 만든 그대로인 초안인가 — 작업 폴더 안의 초안 이름이고 내용이 만들 때와 같다. 사용자가 고치거나 바꿔 넣은 파일, 읽지 못하는 파일은 아니다."""
    try:
        return bool(DRAFT_NAME.search(path)) and inside(path) and os.path.isfile(path) and os.path.exists(f'{DRAFTS}/{digest(path)}')
    except (OSError, MemoryError):
        return False


def draft_like():
    """작업 폴더에서 이름이 초안인 파일. 폴더 링크는 따라가지 않는다 — 고리가 되는 링크가 있으면 끝나지 않는다. 숨은 폴더는 보지 않는다."""
    found = []
    for folder, inner, names in os.walk('.', followlinks=False):
        inner[:] = [name for name in inner if not name.startswith('.')]
        found += [os.path.normpath(os.path.join(folder, name)) for name in names if DRAFT_NAME.search(name)]
    return sorted(found)


def draft_name(stem):
    """초안의 파일 이름. 같은 이름의 파일이 있는데 이 스크립트의 초안이 아니면(사용자의 파일·완성본) 번호를 붙여 비켜 간다."""
    pptx, number = f'{stem}-초안.pptx', 1
    while any(os.path.lexists(path) and not is_draft(path) for path in (pptx, preview_of(pptx))):
        number += 1
        pptx = f'{stem}-초안-{number}.pptx'
    return pptx


def drop_drafts(keep):
    """검사를 통과한 파일이 생겼으니 이 스크립트가 만든 초안을 지운다 — 어느 것이 완성본인지 헷갈리지 않게"""
    kept, gone = {os.path.realpath(path) for path in (keep, preview_of(keep))}, []
    for path in draft_like():
        with contextlib.suppress(OSError):  # 지울 수 없는 파일 때문에 통과한 build 가 실패로 끝나지 않게
            if os.path.realpath(path) not in kept and is_draft(path):
                os.remove(path)
                gone.append(path)
    # 적어 둔 것은 늘 지운다 — 남기면 방금 통과한 파일을 다음 build 가 초안으로 알고 지운다
    shutil.rmtree(DRAFTS, ignore_errors=True)
    if gone:
        print('초안을 지웠습니다: ' + ', '.join(gone))


def placed_lines(plan, score):
    """분할표의 줄에 번호·이어지는 슬라이드 번호·원본 자리를 붙인다."""
    by_n = {m['n']: m for m in score['measures']}
    order = [line['slide'] for line in plan['lines']]
    if order != sorted(order) or max(order.count(n) for n in order) > 2:
        raise model.ScoreError('plan.json 의 slide 번호는 커지는 순서이고 한 번호에 두 줄까지입니다')
    packed = {old: new for new, old in enumerate(sorted(set(order)), 1)}  # 줄을 지우거나 끼워 번호가 비어도 이어 붙인다
    lines = []
    for number, line in enumerate(plan['lines'], 1):
        numbers = [p[0] for p in model.parse_span(line['span'], score)]
        places = ' ~ '.join(dict.fromkeys(model.where(by_n[n]) for n in (numbers[0], numbers[-1])))
        lines.append({**line, 'line': number, 'slide': packed[line['slide']], 'note': f"{places}, {line['verse']}절"})
    return lines


def finish(pptx, lines, score, played, plan, problems, unconfirmed=None):
    """모든 슬라이드를 그리고 기계로 검사한다 — 하나라도 걸리면 실패로 끝난다(초안이면 알리기만 한다)."""
    import deck
    by_n = {m['n']: m for m in score['measures']}
    found, shown = deck.inspect_file(pptx, lines)
    sung = [(by_n[p['n']], p['verse'], model.lyric_for(by_n[p['n']], p['verse']) or '') for p in played]
    problems = problems + order_problems(plan, score, played) + found + model.lyric_faults(shown, sung)
    shots, pdf = deck.render(pptx, f'{WORK}/render')
    problems += deck.inspect_render(pdf, lines)
    numbered = list(enumerate(shots, 1))
    preview = deck.sheet(numbered, preview_of(pptx), min(4, max(2, len(shots))), 480)
    for old in [f for f in os.listdir(f'{WORK}/render') if f.startswith('check-')]:
        os.remove(f'{WORK}/render/{old}')
    sheets = [deck.sheet(numbered[i:i + 6], f'{WORK}/render/check-{i // 6 + 1}.png', 2, 960) for i in range(0, len(numbered), 6)]
    print(f'미리보기: {preview} (슬라이드 {len(shots)}장)')
    if unconfirmed is not None:
        print('\n초안입니다 — 확인을 마치고 정식 build 를 하기 전에는 완성본으로 보고하지 마세요.')
        for title, items in (('아직 확인하지 못한 곳', unconfirmed), ('자동 검사에서 걸린 곳', problems)):
            if items:
                print(f'{title}:\n  - ' + '\n  - '.join(dict.fromkeys(items)))
        return
    print('눈으로 확인할 그림(analyze_image): ' + ', '.join(sheets))
    for note in score['notes']:
        print(f'최종 답변에 적을 것: {note}')
    if problems:
        print('\n자동 검사 실패 — 고치기 전에는 완료로 보고하지 마세요:')
        for problem in dict.fromkeys(problems):
            print(f'  - {problem}')
        sys.exit(1)
    print('자동 검사 통과: 장수 · 부르는 순서 · 전체 가사 · 오선 그림 · 화면 밖 · 글꼴 · 크기 · 테두리 · 그림자 · 잘림 · 겹침')


def cmd_verify(args):
    score, played = load()
    plan = read(PLAN, '먼저 plan 을 실행하세요')
    lost = missing_tools()
    if lost:
        fail('이 작업 공간에 없는 도구: ' + ', '.join(lost))
    if not os.path.exists(args.file):
        fail(f'{args.file} 가 없습니다')
    try:
        finish(args.file, placed_lines(plan, score), score, played, plan, [])
    except model.ScoreError as e:
        fail(str(e))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('env', help='필요한 도구가 있는지')
    scan = commands.add_parser('scan', help='원본에서 단·마디 찾기')
    scan.add_argument('files', nargs='+')
    scan.add_argument('--merge', action='append', default=[], metavar='1-2-3', help='이 마디를 다음 마디와 합친다')
    scan.add_argument('--split', action='append', default=[], metavar='1-2-3@0.5', help='이 마디를 폭의 비율 자리에서 나눈다')
    scan.add_argument('--force', action='store_true', help='score.json 을 새로 만든다')
    commands.add_parser('check', help='score.json 검사와 부르는 순서')
    plan = commands.add_parser('plan', help='분할표 만들기')
    plan.add_argument('--staff', choices=['crop', 'engrave'], default='crop', help='crop=원본 오선을 오려 쓴다, engrave=다시 그린다')
    plan.add_argument('--transpose', help='옮길 조성(G, Eb …)이나 반음 수(+2, -3)')
    plan.add_argument('--per-line', type=int, default=4, choices=range(1, 9), help='한 줄의 최대 마디 수')
    commands.add_parser('compare', help='다시 그린 악보를 원본과 나란히')
    verify = commands.add_parser('verify', help='이미 만든 PPTX 를 다시 그리고 검사한다(손으로 고친 뒤)')
    verify.add_argument('file')
    build = commands.add_parser('build', help='PPTX·렌더링·검사·미리보기')
    build.add_argument('--out')
    build.add_argument('--title')
    build.add_argument('--background', default='#FFFFFF', help='배경 색이나 이미지 파일')
    build.add_argument('--text-color', default='#1A1A1A')
    build.add_argument('--outline', default='#FFFFFF')
    build.add_argument('--staff-color', default='#000000')
    build.add_argument('--chords', action='store_true', help='원본의 코드 이름도 남긴다')
    build.add_argument('--answered', action='store_true', help='확신 없는 마디를 사용자에게 확인받았다')
    build.add_argument('--draft', action='store_true', help='확인하지 못한 곳이 남아 있어도 "제목-초안.pptx" 를 만든다')
    args = parser.parse_args()
    {'env': cmd_env, 'scan': cmd_scan, 'check': cmd_check, 'plan': cmd_plan, 'compare': cmd_compare, 'build': cmd_build,
     'verify': cmd_verify}[args.command](args)


if __name__ == '__main__':
    main()
