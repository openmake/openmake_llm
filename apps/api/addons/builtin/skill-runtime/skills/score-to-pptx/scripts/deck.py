"""PPTX 만들기·이미지로 그려 보기·잘림과 겹침 검사 (python-pptx, LibreOffice Impress, PyMuPDF, Pillow)."""
import io
import os
import re
import subprocess
import tempfile
from xml.sax.saxutils import escape

SLIDE_W, SLIDE_H = 13.333, 7.5  # 인치, 16:9
SIDE, LYRIC_SIDE = 0.5, 0.3  # 오선·가사의 좌우 여백
STAFF_H, LYRIC_H, LYRIC_GAP, TOP = 2.2, 0.95, 0.08, 0.3
BUNDLE = (SLIDE_H - TOP) / 2
SPACE_MAX, SPACE_MIN = 0.16, 0.11  # 오선 한 칸의 높이(인치) — 이보다 작으면 뒤에서 보이지 않는다
FONT_NAME = '나눔고딕 ExtraBold'
FONT_FILES = ('/usr/share/fonts/truetype/nanum/NanumGothicExtraBold.ttf', '/usr/share/fonts/truetype/nanum/NanumGothicBold.ttf')
FONT_SIZES = (48, 47, 46, 45, 44)
SCREEN_DPI = 1920 / SLIDE_W  # 풀HD 화면에 띄웠을 때의 인치당 픽셀
MAX_STRETCH = 2.6  # 원본 픽셀을 이보다 크게 늘리면 뒤에서 흐려 보인다
MIN_STAFF_PX = (120, 40)
A = 'http://schemas.openxmlformats.org/drawingml/2006/main'


def hex_color(text):
    m = re.match(r'^#?([0-9A-Fa-f]{6})$', str(text))
    if not m:
        raise ValueError(f'색은 "#1A1A1A" 처럼 여섯 자리로 적으세요: {text!r}')
    return m.group(1).upper()


def run_properties(size, color, outline):
    """가사 글자 모양 — 얇은 테두리와 약한 그림자. 자식 순서(ln → 채움 → 효과 → 글꼴)가 어긋나면 파워포인트가 복구를 묻는다."""
    return (f'<a:rPr xmlns:a="{A}" lang="ko-KR" altLang="en-US" sz="{size * 100}" dirty="0">'
            f'<a:ln w="9525"><a:solidFill><a:srgbClr val="{outline}"/></a:solidFill></a:ln>'
            f'<a:solidFill><a:srgbClr val="{color}"/></a:solidFill>'
            '<a:effectLst><a:outerShdw blurRad="38100" dist="19050" dir="2700000" algn="tl" rotWithShape="0">'
            '<a:srgbClr val="000000"><a:alpha val="35000"/></a:srgbClr></a:outerShdw></a:effectLst>'
            + ''.join(f'<a:{tag} typeface="{escape(FONT_NAME)}"/>' for tag in ('latin', 'ea', 'cs')) + '</a:rPr>')


def text_width(text, size):
    """글자 폭(인치)"""
    from PIL import ImageFont
    path = next((p for p in FONT_FILES if os.path.exists(p)), None)
    if not path:
        return len(text) * size * 0.95 / 72
    return ImageFont.truetype(path, size * 10).getlength(text) / 720


def fits_line(text, size=FONT_SIZES[-1]):
    return text_width(text, size) <= SLIDE_W - 2 * LYRIC_SIDE


def choose_size(texts):
    """모든 줄이 한 줄에 들어가는 가장 큰 크기. 44pt 로도 넘치는 줄은 그대로 돌려준다."""
    for size in FONT_SIZES:
        if all(fits_line(t, size) for t in texts):
            return size, []
    return FONT_SIZES[-1], [t for t in texts if not fits_line(t)]


def trim(piece, color):
    """빈 둘레를 잘라 내고 잉크 색을 입힌다 — 오선 첫 줄의 위치는 따라간다."""
    from PIL import Image
    image = piece['image']
    box = image.getchannel('A').getbbox()
    if not box:
        raise ValueError('오선 이미지가 비어 있습니다')
    alpha = image.getchannel('A').crop(box)
    tinted = Image.new('RGBA', alpha.size, tuple(int(color[i:i + 2], 16) for i in (0, 2, 4)) + (0,))
    tinted.putalpha(alpha)
    return {'image': tinted, 'top': piece['top'] - box[1], 'sp': piece['sp']}


def build(lines, path, *, title, background='#FFFFFF', text_color='#1A1A1A', outline='#FFFFFF', staff_color='#000000'):
    """lines: [{'slide', 'lyrics', 'staff'(cut/engrave 결과), 'note'}] → PPTX. 문제 목록을 돌려준다."""
    from pptx import Presentation
    from pptx.dml.color import RGBColor
    from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
    from pptx.oxml import parse_xml
    from pptx.util import Inches
    text_color, outline, staff_color = hex_color(text_color), hex_color(outline), hex_color(staff_color)
    problems = []
    size, too_wide = choose_size([line['lyrics'] for line in lines if line['lyrics']])
    problems += [f'가사가 44pt 로 한 줄에 들어가지 않습니다 — 줄을 나누세요: {text}' for text in too_wide]
    staffs = [trim(line['staff'], staff_color) for line in lines]
    wanted = [min((SLIDE_W - 2 * SIDE) / (s['image'].width / s['sp']), SPACE_MAX) for s in staffs]
    for line, scale in zip(lines, wanted):
        if scale < SPACE_MIN:
            problems.append(f"{line['line']}번 줄({line['span']}): 음표가 너무 빽빽합니다 — 마디를 줄여 줄을 나누세요")
    space = max(SPACE_MIN, min(wanted))
    up = max(s['top'] / s['sp'] for s in staffs)
    down = max((s['image'].height - s['top']) / s['sp'] for s in staffs)
    space = min(space, STAFF_H / (up + down))

    deck = Presentation()
    deck.slide_width, deck.slide_height = Inches(SLIDE_W), Inches(SLIDE_H)
    deck.core_properties.title = title
    slides = {}
    for line, staff, scale in zip(lines, staffs, wanted):
        if line['slide'] not in slides:
            slide = deck.slides.add_slide(deck.slide_layouts[6])
            if os.path.exists(str(background)):
                slide.shapes.add_picture(str(background), 0, 0, deck.slide_width, deck.slide_height)
            else:
                slide.background.fill.solid()
                slide.background.fill.fore_color.rgb = RGBColor.from_string(hex_color(background))
            slides[line['slide']] = [slide, 0, []]
        slide, order, notes = slides[line['slide']]
        slides[line['slide']][1] += 1
        y = TOP + order * BUNDLE
        used = min(space, scale)
        width, height = staff['image'].width / staff['sp'] * used, staff['image'].height / staff['sp'] * used
        staff_top = y + (STAFF_H - (up + down) * space) / 2 + up * space
        png = io.BytesIO()
        staff['image'].save(png, 'PNG', optimize=True)
        png.seek(0)
        picture = slide.shapes.add_picture(png, Inches((SLIDE_W - width) / 2), Inches(staff_top - staff['top'] / staff['sp'] * used),
                                           Inches(width), Inches(height))
        picture.name = f'오선 {order + 1}'
        picture._element.nvPicPr.cNvPr.set('descr', f"멜로디 오선 — {line['note']}")
        box = slide.shapes.add_textbox(Inches(0.2), Inches(y + STAFF_H + LYRIC_GAP), Inches(SLIDE_W - 0.4), Inches(LYRIC_H))
        box.name = f'가사 {order + 1}'
        frame = box.text_frame
        frame.word_wrap = False
        frame.vertical_anchor = MSO_ANCHOR.MIDDLE
        frame.margin_left = frame.margin_right = frame.margin_top = frame.margin_bottom = 0
        paragraph = frame.paragraphs[0]
        paragraph.alignment = PP_ALIGN.CENTER
        if line['lyrics']:
            run = paragraph.add_run()
            run.text = line['lyrics']
            old = run._r.find(f'{{{A}}}rPr')
            if old is not None:
                run._r.remove(old)
            run._r.insert(0, parse_xml(run_properties(size, text_color, outline)))
        notes.append(line['note'])
    for slide, _, notes in slides.values():
        slide.notes_slide.notes_text_frame.text = '\n'.join(notes)
    deck.save(path)
    return {'font_size': size, 'space': round(space, 3), 'problems': problems}


# ── 이미지로 그려 보기 ─────────────────────────────────────────────────

def render(pptx, out_dir, dpi=96):
    """모든 슬라이드를 PNG 로. (이미지 경로 목록, PDF 경로)"""
    import pymupdf
    os.makedirs(out_dir, exist_ok=True)
    for old in os.listdir(out_dir):
        if re.match(r'^slide-\d+\.png$', old):
            os.remove(os.path.join(out_dir, old))
    with tempfile.TemporaryDirectory(prefix='score-lo-') as profile:
        done = subprocess.run(['soffice', f'-env:UserInstallation=file://{profile}', '--headless', '--convert-to', 'pdf',
                               '--outdir', out_dir, os.path.abspath(pptx)], capture_output=True, text=True, timeout=110,
                              # 작업 공간의 홈은 읽기 전용이다 — 프로필·캐시를 쓰지 못하면 soffice 가 시작하지 못한다(exit 77)
                              env={**os.environ, 'HOME': profile, 'XDG_CONFIG_HOME': profile, 'XDG_CACHE_HOME': profile})
    pdf = os.path.join(out_dir, os.path.splitext(os.path.basename(pptx))[0] + '.pdf')
    if done.returncode != 0 or not os.path.exists(pdf):
        raise RuntimeError(f'슬라이드를 그리지 못했습니다: {(done.stderr or done.stdout).strip()[-400:]}')
    images = []
    with pymupdf.open(pdf) as doc:
        for i, page in enumerate(doc, 1):
            path = os.path.join(out_dir, f'slide-{i:02d}.png')
            page.get_pixmap(dpi=dpi).save(path)
            images.append(path)
    return images, pdf


def _staff_rows(image):
    """그림 폭의 대부분을 가로지르는 줄의 수 — 온전한 오선이면 5"""
    import numpy as np
    ink = np.asarray(image.convert('RGBA').getchannel('A')) > 90
    ink[1:] |= ink[:-1].copy()  # 살짝 기운 줄도 한 줄로 센다
    rows = np.flatnonzero(ink.mean(1) > 0.6)
    return 0 if not len(rows) else int((np.diff(rows) > 1).sum()) + 1


def _run_faults(run):
    """가사 글자의 속성 — 글꼴·크기·테두리·그림자가 파일에 들어 있는가"""
    props = run._r.find(f'{{{A}}}rPr')
    find = lambda path: props is not None and props.find('/'.join(f'{{{A}}}{tag}' for tag in path.split('/')))
    faults = []
    if any(find(tag) in (None, False) or find(tag).get('typeface') != FONT_NAME for tag in ('latin', 'ea')):
        faults.append(f'글꼴이 {FONT_NAME} 로 지정되지 않았습니다')
    size = int(props.get('sz', 0)) / 100 if props is not None else 0
    if not FONT_SIZES[-1] <= size <= FONT_SIZES[0]:
        faults.append(f'글자 크기가 {size:g}pt 입니다({FONT_SIZES[-1]}~{FONT_SIZES[0]}pt 여야 합니다)')
    outline = find('ln/solidFill')
    if outline in (None, False) or int(find('ln').get('w', 0)) <= 0:
        faults.append('글자 테두리가 없습니다')
    if find('effectLst/outerShdw') in (None, False):
        faults.append('글자 그림자가 없습니다')
    return faults


def inspect_file(pptx, lines):
    """PPTX 파일 자체의 검사 — 그림을 그려 보지 않아도 알 수 있는 것. (문제 목록, 슬라이드별 가사)"""
    from PIL import Image
    from pptx import Presentation
    deck = Presentation(pptx)
    problems, shown, count = [], [], len({line['slide'] for line in lines})
    if len(deck.slides) != count:
        problems.append(f'슬라이드가 {len(deck.slides)}장입니다 — 분할표는 {count}장')
    for number, slide in enumerate(deck.slides, 1):
        wanted = [line for line in lines if line['slide'] == number]
        staffs = [s for s in slide.shapes if s.shape_type == 13 and s.name.startswith('오선')]
        texts = [s for s in slide.shapes if s.has_text_frame and s.text_frame.text.strip()]
        if len(staffs) != len(wanted):
            problems.append(f'{number}번 슬라이드: 오선 그림이 {len(staffs)}개입니다 — 분할표는 {len(wanted)}줄')
        for shape in slide.shapes:
            if shape.left < 0 or shape.top < 0 or shape.left + shape.width > deck.slide_width or shape.top + shape.height > deck.slide_height:
                problems.append(f'{number}번 슬라이드: {shape.name} 가 슬라이드 밖으로 나갔습니다')
        for shape in staffs:
            with Image.open(io.BytesIO(shape.image.blob)) as image:
                stretch = shape.width / 914400 * SCREEN_DPI / image.width
                if image.width < MIN_STAFF_PX[0] or image.height < MIN_STAFF_PX[1]:
                    problems.append(f'{number}번 슬라이드: {shape.name} 그림이 비었거나 너무 작습니다({image.width}x{image.height}픽셀)')
                elif _staff_rows(image) != 5:
                    problems.append(f'{number}번 슬라이드: {shape.name} 그림에 오선 다섯 줄이 온전하지 않습니다({_staff_rows(image)}줄)')
                if stretch > MAX_STRETCH:
                    problems.append(f'{number}번 슬라이드: {shape.name} 그림을 {stretch:.1f}배로 늘렸습니다(흐려집니다) — 더 선명한 원본을 쓰거나 다시 그리세요')
        for shape in texts:
            for run in (r for p in shape.text_frame.paragraphs for r in p.runs if r.text.strip()):
                problems += [f'{number}번 슬라이드: {fault}' for fault in _run_faults(run)]
            shown.append((number, shape.text_frame.text))
    return problems, shown


def inspect_render(pdf, lines):
    """그린 결과를 자로 잰다 — 장수·순서·글꼴·잘림·겹침"""
    import pymupdf
    problems, count = [], len({line['slide'] for line in lines})
    squeeze = lambda t: re.sub(r'\s+', '', t)
    with pymupdf.open(pdf) as doc:
        if len(doc) != count:
            problems.append(f'그린 쪽이 {len(doc)}쪽입니다 — 분할표는 {count}장')
        for i, page in enumerate(doc, 1):
            wanted = [line['lyrics'] for line in lines if line['slide'] == i and line['lyrics']]
            blocks = [b for b in page.get_text('dict')['blocks'] if b['type'] == 0]
            found = squeeze(''.join(s['text'] for b in blocks for l in b['lines'] for s in l['spans']))
            if found != squeeze(''.join(wanted)):
                problems.append(f'{i}번 슬라이드의 가사가 분할표와 다릅니다')
            rows = [l for b in blocks for l in b['lines']]
            if len({round(l['bbox'][1]) for l in rows}) > len(wanted):
                problems.append(f'{i}번 슬라이드의 가사가 두 줄로 넘어갔습니다')
            wrong = {s['font'] for l in rows for s in l['spans'] if s['text'].strip() and 'ExtraBold' not in s['font']}
            if wrong:
                problems.append(f"{i}번 슬라이드: 나눔고딕 ExtraBold 가 아닌 글꼴로 그려졌습니다({', '.join(sorted(wrong))})")
            area = page.rect
            pictures = [pymupdf.Rect(info['bbox']) for info in page.get_image_info()]
            staffs = [r for r in pictures if r.width < area.width * 0.99 or r.height < area.height * 0.99]
            texts = [pymupdf.Rect(l['bbox']) for l in rows]
            for rect, name in [(r, '오선') for r in staffs] + [(r, '가사') for r in texts]:
                if rect.x0 < 4 or rect.x1 > area.x1 - 4 or rect.y0 < 1 or rect.y1 > area.y1 - 1:
                    problems.append(f'{i}번 슬라이드의 {name}가 화면 끝에 닿거나 잘렸습니다')
            for text in texts:
                # 글자 상자의 위아래 여백은 뺀다 — 실제 글자는 상자 높이의 가운데 3분의 2 안에 있다
                core = pymupdf.Rect(text.x0, text.y0 + text.height * 0.17, text.x1, text.y1 - text.height * 0.17)
                if any(core.intersects(r) for r in staffs):
                    problems.append(f'{i}번 슬라이드의 가사와 오선이 겹칩니다')
    return list(dict.fromkeys(problems))


def sheet(images, path, columns, width):
    """슬라이드 여러 장을 한 그림에 — 번호를 붙인다."""
    from PIL import Image, ImageDraw, ImageFont
    height, gap, label = round(width * SLIDE_H / SLIDE_W), 14, 34
    rows = (len(images) + columns - 1) // columns
    out = Image.new('RGB', (columns * (width + gap) + gap, rows * (height + label + gap) + gap), (90, 96, 105))
    draw = ImageDraw.Draw(out)
    font = ImageFont.truetype(FONT_FILES[1], 22) if os.path.exists(FONT_FILES[1]) else ImageFont.load_default()
    for i, (number, image) in enumerate(images):
        x, y = gap + (i % columns) * (width + gap), gap + (i // columns) * (height + label + gap)
        draw.text((x + 2, y + 3), f'{number}', fill='white', font=font)
        with Image.open(image) as im:
            out.paste(im.convert('RGB').resize((width, height), Image.LANCZOS), (x, y + label))
    out.save(path)
    return path
