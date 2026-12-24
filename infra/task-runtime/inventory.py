#!/usr/bin/env python3
"""이 이미지에 무엇이 설치돼 있고 무엇이 없는지 적는다 — 이미지 빌드의 마지막에 돌려 /opt/task-runtime/inventory.txt 로 굽는다.

작업 에이전트의 첫 안내에 이 글이 그대로 실린다(apps/api services/agent-task/sandbox-environment). 손으로 적은 목록은 Dockerfile 과
어긋나므로, 이름만 여기 두고 있는지 없는지와 판은 이미지에서 직접 확인한다. Dockerfile 에 도구를 더하면 아래 이름에도 더한다.
"""
import importlib.metadata as metadata
import re
import shutil
import subprocess

# 작업에서 부르거나, 있을 것으로 짐작해 찾아다닌 적이 있는 명령
COMMANDS = ('git rg jq curl node npm python3 uv java soffice tesseract kordoc opendataloader-pdf '
            'ffmpeg pandoc convert inkscape pdftoppm pdflatex xelatex wkhtmltopdf gs dot gcc make go cargo lilypond mscore musescore abcm2ps').split()
# 바로 import 할 수 있는 파이썬 꾸러미
PYTHON = ('openpyxl python-docx python-pptx pypdf pdfplumber PyMuPDF reportlab fpdf2 pandas numpy Pillow lxml defusedxml requests olefile '
          'pytesseract pytest verovio resvg-py matplotlib scipy scikit-learn opencv-python beautifulsoup4 weasyprint music21 cairosvg xlsxwriter').split()
FONT_LANGS = (('한글', 'ko'), ('일본어', 'ja'), ('중국어', 'zh-cn'))
FONTS_PER_LANG = 12


def versions(names):
    found, lost = [], []
    for name in names:
        try:
            found.append(f'{name} {metadata.version(name)}')
        except metadata.PackageNotFoundError:
            lost.append(name)
    return found, lost


def fonts(lang):
    """그 언어를 그릴 수 있는 글꼴 이름 — 한글 이름이 있으면 함께(문서에 적힌 이름으로도 찾는다)"""
    try:
        out = subprocess.run(['fc-list', f':lang={lang}', 'family'], capture_output=True, text=True, timeout=30).stdout
    except (OSError, subprocess.SubprocessError):
        return []
    names = {re.sub(r'\s+', ' ', line).strip() for line in out.splitlines() if line.strip()}
    return sorted(names)


def report():
    commands = [name for name in COMMANDS if shutil.which(name)]
    packages, lost = versions(PYTHON)
    lines = ['명령: ' + ', '.join(commands), '파이썬: ' + ', '.join(packages)]
    for label, lang in FONT_LANGS:
        names = fonts(lang)
        if names:
            more = f' 외 {len(names) - FONTS_PER_LANG}개' if len(names) > FONTS_PER_LANG else ''
            lines.append(f'{label} 글꼴: ' + ' / '.join(names[:FONTS_PER_LANG]) + more)
    lines.append('없음: ' + ', '.join([name for name in COMMANDS if name not in commands] + lost))
    return '\n'.join(lines) + '\n'


if __name__ == '__main__':
    print(report(), end='')
