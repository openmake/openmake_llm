"""원본 악보에서 오선·마디를 찾고, 마디 단위로 오선만 오려 투명 배경 이미지로 만든다 (numpy + Pillow).

음높이는 읽지 않는다. 다섯 줄과 세로줄만 찾아 '몇 쪽 몇 단 몇 마디' 를 정하고, 원본 음표를 그대로 옮긴다 —
오려 쓰는 음표는 잘못 읽을 일이 없다. 심하게 휜 사진처럼 다섯 줄을 찾지 못하면 찾지 못했다고 돌려준다.
"""
import numpy as np
from PIL import Image, ImageDraw, ImageFont

LABEL_FONT = '/usr/share/fonts/truetype/nanum/NanumGothicBold.ttf'
PDF_DPI = 300
MIN_WIDTH = 1400  # 이보다 좁은 이미지는 키워서 다룬다(가는 줄이 끊기지 않게)


def load_pages(paths):
    """이미지·PDF → 회색조 쪽 이미지 목록"""
    pages = []
    for path in paths:
        if str(path).lower().endswith('.pdf'):
            import pymupdf
            with pymupdf.open(path) as doc:
                for page in doc:
                    pix = page.get_pixmap(dpi=PDF_DPI, colorspace=pymupdf.csGRAY)
                    pages.append(Image.frombytes('L', (pix.width, pix.height), pix.samples))
            continue
        from PIL import ImageOps
        with Image.open(path) as im:
            im = ImageOps.exif_transpose(im)
            if im.mode in ('RGBA', 'LA', 'P'):
                im = im.convert('RGBA')
                im = Image.alpha_composite(Image.new('RGBA', im.size, 'white'), im)
            pages.append(im.convert('L'))
    return [p if p.width >= MIN_WIDTH else p.resize((MIN_WIDTH, round(p.height * MIN_WIDTH / p.width)), Image.LANCZOS) for p in pages]


def _box_mean(gray, radius):
    padded = np.pad(gray.astype(np.float64), ((radius + 1, radius), (radius + 1, radius)), mode='edge').cumsum(0).cumsum(1)
    size = 2 * radius + 1
    return (padded[size:, size:] - padded[:-size, size:] - padded[size:, :-size] + padded[:-size, :-size]) / size ** 2


def to_ink(image):
    """둘레보다 어두운 곳 — 그늘진 사진에서도 종이는 배경으로 남는다."""
    gray = np.asarray(image, dtype=np.float32)
    local = _box_mean(gray, max(15, image.width // 40))
    return gray < np.minimum(local * 0.86, 200)


def _long_runs(ink, length, gap=2):
    """가로로 length 이상 이어진 자리만 남긴다(gap 이하의 끊김은 잇는다)."""
    height, width = ink.shape
    out = np.zeros_like(ink)
    for y in np.flatnonzero(ink.sum(1) >= length // 2):
        xs = np.flatnonzero(ink[y])
        for run in np.split(xs, np.flatnonzero(np.diff(xs) > gap + 1) + 1):
            if run[-1] - run[0] >= length:
                out[y, run[0]:run[-1] + 1] = True
    return out


def deskew(image):
    """가로줄이 가장 또렷해지는 각도로 돌린다 — ±3도 안에서만."""
    small = image.resize((900, max(1, round(image.height * 900 / image.width))), Image.BILINEAR)
    ink = to_ink(small).astype(np.float32)
    columns = np.array_split(np.arange(900), 30)
    strips = np.stack([ink[:, c].sum(1) for c in columns])
    centers = np.array([c.mean() - 450 for c in columns])

    def sharpness(angle):
        shifts = np.round(np.tan(np.radians(angle)) * centers).astype(int)
        total = sum(np.roll(s, -d) for s, d in zip(strips, shifts))
        return float((np.diff(total) ** 2).sum())

    angle = max(np.arange(-3, 3.01, 0.1), key=lambda a: (round(sharpness(a), 1), -abs(a)))
    if abs(angle) < 0.15:
        return image, 0.0
    return image.rotate(angle, resample=Image.BICUBIC, fillcolor=255), float(angle)


def _staff_lines(ink):
    """가로줄 → 다섯 줄 묶음 [{lines, x0, x1, sp}]"""
    width = ink.shape[1]
    runs = _long_runs(ink, int(width * 0.12))
    rows = runs.sum(1)
    strong = np.flatnonzero(rows > width * 0.2)
    lines = []
    for group in np.split(strong, np.flatnonzero(np.diff(strong) > 1) + 1) if len(strong) else []:
        weight = rows[group]
        lines.append((float((group * weight).sum() / weight.sum()), len(group)))
    staves, i = [], 0
    while i + 5 <= len(lines):
        ys = np.array([line[0] for line in lines[i:i + 5]])
        gaps = np.diff(ys)
        if gaps.min() > 4 and gaps.max() < gaps.min() * 1.3 + 1.5 and max(line[1] for line in lines[i:i + 5]) < gaps.mean() * 0.6:
            band = runs[int(ys[0]) - 1:int(ys[-1]) + 2].any(0)
            xs, sp = np.flatnonzero(band), float(gaps.mean())
            x0 = int(xs[0])
            edge = np.flatnonzero(ink[int(ys[0]):int(ys[-1]) + 1, x0:x0 + int(sp * 1.5)].mean(0) > 0.8)  # 단 왼쪽의 묶음줄은 뺀다
            staves.append({'lines': [round(float(y), 1) for y in ys], 'x0': x0 + (int(edge[-1]) + 1 if len(edge) else 0),
                           'x1': int(xs[-1]), 'sp': sp, 'thickness': float(np.median([line[1] for line in lines[i:i + 5]]))})
            i += 5
        else:
            i += 1
    return staves


def _tallest(column):
    """세로로 이어진 가장 긴 잉크의 길이"""
    edges = np.flatnonzero(np.diff(np.concatenate(([0], column.astype(np.int8), [0]))))
    return int((edges[1::2] - edges[::2]).max()) if len(edges) else 0


def _bars(ink, staff, above, below):
    """세로줄 — 첫째 줄에서 다섯째 줄까지 꽉 찬 가는 기둥. 음표 기둥은 줄 밖으로 나가거나, 옆에 머리·꼬리가 붙어 있다."""
    top, bottom, sp = staff['lines'][0], staff['lines'][-1], staff['sp']
    body = ink[int(round(top)):int(round(bottom)) + 1]
    full = body.mean(0) > 0.93
    out = int(round(sp * 0.75))
    over = ink[max(0, int(top) - out):max(1, int(top - sp * 0.25))].mean(0) > 0.5
    under = ink[int(bottom + sp * 0.3):int(bottom) + out + 1].mean(0) > 0.5
    good = full & (~over | above) & (~under | below)
    good[:staff['x0']] = False
    good[staff['x1'] + 3:] = False
    # 옆에 붙은 것의 키 — 오선 한 줄이나 지나가는 붙임줄은 가늘고, 음표 머리·꼬리는 칸의 절반을 넘는다
    limit = max(0.35, staff['thickness'] / sp + 0.17) * sp
    xs = np.flatnonzero(good)
    bars = []
    for group in np.split(xs, np.flatnonzero(np.diff(xs) > sp * 1.1) + 1) if len(xs) else []:
        thickness = max(len(r) for r in np.split(group, np.flatnonzero(np.diff(group) > 1) + 1))
        left, right = int(group[0]), int(group[-1])
        near = int(sp * 0.5)
        beside = (body[:, max(0, left - near):max(1, left - 1)], body[:, right + 2:right + near + 1])
        if thickness > sp * 0.9 or any(_tallest(side.any(1)) > limit for side in beside):
            continue
        bars.append({'x0': left, 'x1': right, 'thick': bool(thickness > sp * 0.32),
                     'dots_left': _dots(ink, staff, left - sp * 1.3, left - sp * 0.15),
                     'dots_right': _dots(ink, staff, right + sp * 0.15, right + sp * 1.3)})
    return bars


def _dots(ink, staff, x0, x1):
    """도돌이표의 점 두 개 — 둘째·셋째 칸 가운데에만 잉크가 있다."""
    x0, x1 = max(0, int(x0)), max(1, int(x1))
    filled = []
    for upper, lower in zip(staff['lines'], staff['lines'][1:]):
        gap = lower - upper
        cell = ink[int(round(upper + gap * 0.3)):int(round(lower - gap * 0.25)), x0:x1]
        filled.append(bool(cell.size) and cell.any(0).sum() > gap * 0.2)
    return filled == [False, True, True, False]


def _header_end(ink, staff):
    """음자리표·조표(와 붙어 있는 박자표)가 끝나는 자리"""
    top, bottom, sp = staff['lines'][0], staff['lines'][-1], staff['sp']
    rows = np.arange(int(top - sp * 1.6), int(bottom + sp * 1.6))
    rows = rows[(rows >= 0) & (rows < ink.shape[0])]
    rows = rows[np.min(np.abs(rows[:, None] - np.array(staff['lines'])), 1) > sp * 0.2]
    x0, x1 = staff['x0'], min(ink.shape[1], int(staff['x0'] + sp * 22))
    xs = np.flatnonzero(ink[rows, x0:x1].any(0))
    end = 0
    for x in xs:
        if x - end > sp * (1.5 if end < sp * 0.8 else 0.8):
            break
        end = x
    return int(x0 + max(end, sp * 2.5) + sp * 0.35)


def detect(image):
    """쪽 이미지 하나 → 단 목록. 한 단에 오선이 여럿이면(합창·반주) 맨 위 오선을 멜로디로 본다."""
    ink = to_ink(image)
    staves = _staff_lines(ink)
    joined = []
    for a, b in zip(staves, staves[1:]):
        gap = ink[int(a['lines'][-1]) + 2:int(b['lines'][0]) - 1, max(0, int(min(a['x0'], b['x0']) - a['sp'] * 2)):max(a['x1'], b['x1']) + 4]
        joined.append(bool(gap.size and (gap.mean(0) > 0.95).any()))
    systems = []
    for i, staff in enumerate(staves):
        if i and joined[i - 1]:
            systems[-1]['staves'].append(staff)
        else:
            systems.append({'staves': [staff]})
    for number, system in enumerate(systems, 1):
        staff = system['staves'][0]
        bars = _bars(ink, staff, above=False, below=len(system['staves']) > 1)
        header = _header_end(ink, staff)
        measures, left, opened = [], staff['x0'], False
        for bar in bars:
            if bar['x0'] - left > staff['sp'] * 2.2 and bar['x0'] > header - staff['sp'] * 0.5:
                measures.append({'x0': left, 'x1': bar['x1'], 'repeat_start': opened, 'repeat_end': bar['dots_left'],
                                 'thick_end': bar['thick']})
                opened = False
            opened = opened or bar['dots_right']
            left = bar['x0'] if measures else staff['x0']
        if staff['x1'] - left > staff['sp'] * 3:
            measures.append({'x0': left, 'x1': staff['x1'], 'repeat_start': opened, 'repeat_end': False, 'thick_end': False})
        system.update(system=number, header_end=header, measures=measures)
    return systems


def correct(pages, merges, splits):
    """잘못 찾은 세로줄을 고친다 — merges: 다음 마디와 합칠 자리, splits: '자리@비율'(그 마디의 폭에서 나눌 곳)"""
    at = {m['src']: (system, m) for page in pages for system in page['systems'] for m in system['measures']}
    for name in list(merges) + [s.split('@')[0] for s in splits]:
        if name not in at:
            raise ValueError(f'{name} 마디가 없습니다 — "1-2-3"(쪽-단-마디) 처럼 적으세요')
    for name in splits:
        src, ratio = name.split('@')
        system, m = at[src]
        x = int(m['x0'] + (m['x1'] - m['x0']) * float(ratio))
        rest = {**m, 'x0': x, 'src': None, 'repeat_start': False}
        m.update(x1=x, repeat_end=False, thick_end=False)
        system['measures'].insert(system['measures'].index(m) + 1, rest)
    for name in merges:
        system, m = at[name]
        i = system['measures'].index(m)
        if i + 1 < len(system['measures']):
            after = system['measures'].pop(i + 1)
            m.update(x1=after['x1'], repeat_end=after['repeat_end'], thick_end=after['thick_end'])


def number_measures(pages):
    """모든 쪽의 마디에 이어지는 번호(n)와 자리(src '쪽-단-마디')를 붙인다."""
    n = 0
    for page in pages:
        for system in page['systems']:
            for i, measure in enumerate(system['measures'], 1):
                n += 1
                measure.update(n=n, src=f"{page['page']}-{system['system']}-{i}")
    return n


def _font(size):
    try:
        return ImageFont.truetype(LABEL_FONT, int(size))
    except OSError:
        return ImageFont.load_default()


def draw_marks(image, systems):
    """찾은 마디에 번호를 적은 확인용 그림"""
    out = image.convert('RGB')
    draw = ImageDraw.Draw(out)
    for system in systems:
        staff = system['staves'][0]
        top, bottom, sp = staff['lines'][0], staff['lines'][-1], staff['sp']
        for measure in system['measures']:
            draw.rectangle([measure['x0'], top - sp * 0.6, measure['x1'], bottom + sp * 0.6], outline=(220, 30, 30), width=max(2, int(sp / 7)))
            draw.text((measure['x0'] + sp * 0.3, top - sp * 2.4), str(measure['n']), fill=(220, 30, 30), font=_font(sp * 1.6))
        draw.line([system['header_end'], top - sp, system['header_end'], bottom + sp], fill=(30, 90, 220), width=max(2, int(sp / 7)))
    return out


# ── 오선만 오려 내기 ───────────────────────────────────────────────────

def _label(ink):
    """이어진 잉크 덩어리 — 줄마다 가로 토막을 만들어 윗줄 토막과 잇는다. [(번호판, 덩어리 상자들)]"""
    height, width = ink.shape
    labels = np.zeros((height, width), dtype=np.int32)
    parent = [0]

    def root(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    previous = []
    for y in range(height):
        edges = np.flatnonzero(np.diff(np.concatenate(([0], ink[y].astype(np.int8), [0]))))
        current, j = [], 0
        for start, end in zip(edges[::2], edges[1::2]):
            while j < len(previous) and previous[j][1] < start:
                j += 1
            label, k = 0, j
            while k < len(previous) and previous[k][0] <= end:
                other = root(previous[k][2])
                if not label:
                    label = other
                elif other != label:
                    parent[max(label, other)] = min(label, other)
                    label = min(label, other)
                k += 1
            if not label:
                label = len(parent)
                parent.append(label)
            labels[y, start:end] = label
            current.append((start, end, label))
        previous = current
    roots = np.array([root(i) for i in range(len(parent))], dtype=np.int32)
    return roots[labels]


def _keep_music(ink, staff, offset, chords):
    """오선에 닿은 것과 음표의 일부(붙임줄·이음줄·덧줄 음표)만 남기고 가사·코드 이름·괄호를 뺀다."""
    top, bottom, sp = staff['lines'][0] - offset, staff['lines'][-1] - offset, staff['sp']
    labels = _label(ink)
    keep = np.zeros(labels.max() + 1, dtype=bool)
    ys, xs = np.nonzero(labels)
    ids = labels[ys, xs]
    count = len(keep)
    y0, y1, x0, x1 = np.full(count, 10 ** 9), np.zeros(count, int), np.full(count, 10 ** 9), np.zeros(count, int)
    np.minimum.at(y0, ids, ys), np.maximum.at(y1, ids, ys), np.minimum.at(x0, ids, xs), np.maximum.at(x1, ids, xs)
    for i in np.unique(ids):
        h, w = y1[i] - y0[i] + 1, x1[i] - x0[i] + 1
        if y1[i] >= top - sp * 0.4 and y0[i] <= bottom + sp * 0.4:
            keep[i] = True
            continue
        distance = top - y1[i] if y1[i] < top else y0[i] - bottom
        part = labels[y0[i]:y1[i] + 1, x0[i]:x1[i] + 1] == i
        longest = part.sum(1).max()
        arc = w > sp * 2 and h < sp * 2 and longest < w * 0.8 and distance < sp * 4
        ledger = sp * 1.3 < longest and w < sp * 2.6 and h < sp * 1.7 and distance < sp * 3.2 and y0[i] > bottom
        head = sp * 0.75 < h < sp * 1.4 and sp * 1.05 < w < sp * 2.2 and distance < sp * 1.2
        above_text = chords and y1[i] < top and distance < sp * 5
        keep[i] = arc or ledger or head or above_text
    keep[0] = False
    return keep[labels]


def cut(page_image, system, first, last, chords=False, with_header=True):
    """한 단의 first~last 번째 마디(0부터)를 오선만 남긴 투명 이미지로. 오선 첫 줄 위치와 칸 간격을 함께 돌려준다."""
    staff, measures = system['staves'][0], system['measures']
    sp, top, bottom = staff['sp'], staff['lines'][0], staff['lines'][-1]
    limit = system['staves'][1]['lines'][0] - sp * 0.6 if len(system['staves']) > 1 else page_image.height
    y0, y1 = max(0, int(top - sp * 7.5)), int(min(page_image.height, bottom + sp * 6, limit))
    gray = page_image.crop((0, y0, page_image.width, y1))
    ink = to_ink(page_image)[y0:y1]
    mask = _keep_music(ink, staff, y0, chords)
    if len(system['staves']) > 1:  # 아래 오선으로 이어지는 세로줄은 다섯째 줄에서 끊는다
        mask[int(bottom - y0 + sp * 0.2):, :][:, (ink[int(bottom - y0 + sp * 0.5):].mean(0) > 0.9)] = False
    # 합창 단을 묶는 괄호의 끝이 음자리표 앞 오선 위아래로 삐져나온다
    left = slice(0, int(staff['x0'] + sp * 1.2))
    mask[:int(top - y0 - sp * 0.2), left] = False
    mask[int(bottom - y0 + sp * 0.2) + 1:, left] = False
    x0 = measures[first]['x0'] if first or with_header else system['header_end']
    x1 = measures[last]['x1'] + 2
    clipped = bool(mask[0, x0:x1].any() and y0 or mask[-1, x0:x1].any() and y1 < page_image.height)
    soft = np.asarray(gray, dtype=np.float32)
    paper = _box_mean(np.asarray(page_image, dtype=np.float32), max(15, page_image.width // 40))[y0:y1]
    # 가장자리의 흐린 화소까지 살리려고 남길 덩어리를 한 화소 넓힌다
    grown = mask.copy()
    grown[1:] |= mask[:-1]; grown[:-1] |= mask[1:]; grown[:, 1:] |= mask[:, :-1]; grown[:, :-1] |= mask[:, 1:]
    grown &= mask | ~ink
    alpha = np.clip((paper * 1.02 - soft) / np.maximum(paper * 0.75, 1) * 255, 0, 255) * grown
    alpha = np.where(mask, np.maximum(alpha, 110), alpha).astype(np.uint8)
    piece = alpha[:, x0:x1]
    if first and with_header:
        header = alpha[:, staff['x0']:system['header_end']]
        # 앞 마디의 세로줄은 빼고 음자리표·조표를 앞에 붙인다
        skip = int(measures[first - 1]['x1'] - x0 + 1) if measures[first - 1]['x1'] >= x0 else 0
        piece = np.concatenate([header, piece[:, skip:]], 1)
    image = Image.new('RGBA', (piece.shape[1], piece.shape[0]), (0, 0, 0, 0))
    image.putalpha(Image.fromarray(piece))
    return {'image': image, 'top': top - y0, 'sp': sp, 'clipped': clipped}


def join_pieces(pieces):
    """칸 간격을 맞춰 가로로 잇는다 — 되돌아가는 줄처럼 떨어진 마디를 한 줄에 놓을 때"""
    if len(pieces) == 1:
        return pieces[0]
    sp = max(p['sp'] for p in pieces)
    scaled = []
    for p in pieces:
        ratio = sp / p['sp']
        size = (max(1, round(p['image'].width * ratio)), max(1, round(p['image'].height * ratio)))
        scaled.append((p['image'].resize(size, Image.LANCZOS), p['top'] * ratio))
    up = max(top for _, top in scaled)
    down = max(im.height - top for im, top in scaled)
    out = Image.new('RGBA', (sum(im.width for im, _ in scaled), int(up + down) + 1), (0, 0, 0, 0))
    x = 0
    for im, top in scaled:
        out.paste(im, (x, round(up - top)))
        x += im.width
    return {'image': out, 'top': up, 'sp': sp, 'clipped': any(p.get('clipped') for p in pieces)}


def view_system(page_image, system, bottom_limit):
    """한 단을 가사까지 크게 — 읽을 때 쓰는 그림. 마디 번호를 위에 적는다."""
    staff = system['staves'][0]
    sp, last = staff['sp'], system['staves'][-1]
    y0 = max(0, int(staff['lines'][0] - sp * 7))
    y1 = int(min(page_image.height, bottom_limit, last['lines'][-1] + sp * 12))
    x0, x1 = max(0, int(staff['x0'] - sp)), min(page_image.width, int(staff['x1'] + sp))
    band = page_image.crop((x0, y0, x1, y1))
    ratio = min(2400 / band.width, 24 / sp)
    band = band.resize((round(band.width * ratio), round(band.height * ratio)), Image.LANCZOS).convert('RGB')
    head = 44
    out = Image.new('RGB', (band.width, band.height + head), 'white')
    out.paste(band, (0, head))
    draw = ImageDraw.Draw(out)
    for measure in system['measures']:
        x = (measure['x0'] - x0) * ratio
        draw.text((x + 6, 4), f"{measure['n']}번", fill=(220, 30, 30), font=_font(30))
        draw.line([x, 0, x, head], fill=(220, 30, 30), width=3)
    return out


def reading_sheets(views, height=1300):
    """[(이름, 단 그림)] → 비전 모델에 한 번에 보일 묶음. 읽을 수 있는 크기에서 단을 위아래로 잇는다. [(이름들, 그림)]"""
    groups = []
    for name, image in views:
        if groups and sum(i.height for _, i in groups[-1]) + image.height <= height:
            groups[-1].append((name, image))
        else:
            groups.append([(name, image)])
    sheets = []
    for group in groups:
        out = Image.new('RGB', (max(i.width for _, i in group), sum(i.height + 40 for _, i in group)), 'white')
        draw, y = ImageDraw.Draw(out), 0
        for name, image in group:
            draw.rectangle([0, y, out.width, y + 38], fill=(225, 235, 250))
            draw.text((8, y + 2), f'[{name}]', fill=(20, 60, 160), font=_font(28))
            out.paste(image, (0, y + 40))
            y += image.height + 40
        sheets.append(([name for name, _ in group], out))
    return sheets
