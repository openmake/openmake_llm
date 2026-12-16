/**
 * 엑셀 결과 검증 스크립트 — 샌드박스 컨테이너 안의 python3(openpyxl)와 LibreOffice(soffice)로 돈다.
 * 이미지를 다시 굽지 않고 고칠 수 있게 소스를 여기 둔다(browser-session-script 와 같은 방식). 작업 공간에 쓰지 않고
 * `python3 -c` 로 base64 째 넘긴다 — 작업 공간의 파일 목록·수정 시각·diff 를 건드리지 않는다.
 *
 * 입력: argv[1] = base64(JSON 설정). 파일 이름은 받지 않는다 — 스크립트가 작업 공간을 직접 훑고(uploads/·숨김 폴더·심링크 제외,
 * 실경로가 작업 공간 밖이면 제외), 엔진에는 임시 폴더 안의 번호 이름(f0.xlsx…)만 인자 목록으로 넘긴다(셸을 거치지 않는다).
 * 원본은 읽기만 하고 /tmp 의 임시 사본을 다시 계산한다. 임시 폴더는 끝에 지운다.
 * 출력: `OMK_SHEETCHECK:` 로 시작하는 JSON 한 줄(엔진 경고가 섞여도 이 줄만 읽는다).
 * 엔진이 없거나 openpyxl 이 없으면 {"engine": false}. 어떤 경우에도 예외를 밖으로 던지지 않는다(error 칸에 적는다).
 *
 * @module services/agent-task/spreadsheet-verify-script
 */
export const SPREADSHEET_VERIFY_MARKER = 'OMK_SHEETCHECK:';

export const SPREADSHEET_VERIFY_SCRIPT = String.raw`
import base64, json, os, shutil, signal, stat, subprocess, sys, tempfile, time

MARK = 'OMK_SHEETCHECK:'
XCU = ('<?xml version="1.0" encoding="UTF-8"?>\n'
       '<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" '
       'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">\n'
       '<item oor:path="/org.openoffice.Office.Calc/Formula/Load"><prop oor:name="OOXMLRecalcMode" oor:op="fuse"><value>0</value></prop></item>\n'
       '<item oor:path="/org.openoffice.Office.Calc/Formula/Load"><prop oor:name="ODFRecalcMode" oor:op="fuse"><value>0</value></prop></item>\n'
       '</oor:items>\n')


def emit(obj):
    sys.stdout.write(MARK + json.dumps(obj, ensure_ascii=False, default=str) + '\n')
    sys.stdout.flush()


def col_letter(n):
    s = ''
    while n > 0:
        n, r = divmod(n - 1, 26)
        s = chr(65 + r) + s
    return s


def clip(v, n):
    s = v if isinstance(v, str) else str(v)
    return s if len(s) <= n else s[:n] + '…'


def find_files(root, cfg):
    exclude = set(cfg['excludeDirs'])
    found, walked = [], 0
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        rel_dir = os.path.relpath(dirpath, root)
        dirnames[:] = sorted(d for d in dirnames if not d.startswith('.') and not (rel_dir == '.' and d in exclude))
        for name in filenames:
            walked += 1
            if name.startswith('.') or name.startswith('~$') or not name.lower().endswith('.xlsx'):
                continue
            p = os.path.join(dirpath, name)
            try:
                st = os.lstat(p)
            except OSError:
                continue
            if not stat.S_ISREG(st.st_mode):
                continue
            if not os.path.realpath(p).startswith(root + os.sep):
                continue
            found.append({'abs': p, 'path': os.path.relpath(p, root), 'size': st.st_size, 'mtime': st.st_mtime})
        if walked >= cfg['maxWalk']:
            break
    found.sort(key=lambda f: -f['mtime'])
    picked, skipped = [], []
    for f in found:
        if f['size'] > cfg['maxBytes']:
            skipped.append({'path': f['path'], 'reason': 'too_large'})
        elif len(picked) >= cfg['maxFiles']:
            skipped.append({'path': f['path'], 'reason': 'over_limit'})
        else:
            picked.append(f)
    return picked, skipped, walked >= cfg['maxWalk']


def baseline_for(root, cfg, f):
    p = os.path.join(root, cfg['uploadsDir'], os.path.basename(f['abs']))
    if os.path.abspath(p) == os.path.abspath(f['abs']):
        return None
    try:
        st = os.lstat(p)
    except OSError:
        return None
    if not stat.S_ISREG(st.st_mode) or st.st_size > cfg['maxBytes'] or not os.path.realpath(p).startswith(root + os.sep):
        return None
    return p


def recalc(engine, tmp, inputs, timeout):
    profile = os.path.join(tmp, 'profile')
    os.makedirs(os.path.join(profile, 'user'), exist_ok=True)
    with open(os.path.join(profile, 'user', 'registrymodifications.xcu'), 'w') as fh:
        fh.write(XCU)
    home = os.path.join(tmp, 'home')
    os.makedirs(home, exist_ok=True)
    outdir = os.path.join(tmp, 'out')
    args = [engine, '-env:UserInstallation=file://' + profile, '--headless', '--norestore', '--nologo',
            '--nodefault', '--nolockcheck', '--convert-to', 'xlsx', '--outdir', outdir] + inputs
    env = dict(os.environ, HOME=home)
    proc = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                            env=env, cwd=tmp, start_new_session=True)
    try:
        proc.wait(timeout=timeout)
        return outdir, False
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            pass
        proc.wait()
        return outdir, True


def is_blank(v):
    return v is None or (isinstance(v, str) and v.strip() == '')


def cells_of(ws):
    cells = getattr(ws, '_cells', None)
    if isinstance(cells, dict):
        return cells
    return {(c.row, c.column): c for row in ws.iter_rows() for c in row}


def is_formula(cell):
    v = cell.value
    if getattr(cell, 'data_type', None) == 'f':
        return True
    return type(v).__name__ in ('ArrayFormula', 'DataTableFormula')


def formula_text(cell):
    v = cell.value
    t = getattr(v, 'text', None)
    return t if isinstance(t, str) else (v if isinstance(v, str) else '')


def is_error(v, cfg):
    return isinstance(v, str) and (v in cfg['errorValues'] or any(v.startswith(p) for p in cfg['errorPrefixes']))


def text_at(cells, ccells, r, c):
    cell = cells.get((r, c))
    if cell is None:
        return None
    v = cell.value
    if is_formula(cell):
        cc = ccells.get((r, c)) if ccells is not None else None
        v = cc.value if cc is not None else None
    if isinstance(v, str) and v.strip() and not is_error(v, CFG):
        return v.strip()
    return None


def labels(cells, ccells, r, c, scan):
    left = None
    for cc in range(c - 1, max(0, c - 1 - scan), -1):
        left = text_at(cells, ccells, r, cc)
        if left:
            break
    head = None
    for rr in range(1, min(r, scan + 1)):
        head = text_at(cells, ccells, rr, c)
        if head:
            break
    return left, head


def num_value(v):
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return v
    return None


def analyse(orig_path, calc_path, cfg, numbers_seen, budget):
    import openpyxl
    wb = openpyxl.load_workbook(orig_path, data_only=False)
    cwb = openpyxl.load_workbook(calc_path, data_only=True) if calc_path else None
    totals = [t.lower() for t in cfg['totalLabels']]
    out = {'sheets': [], 'errors': [], 'errorCount': 0, 'values': [], 'formulaCount': 0, 'truncated': False}
    candidates = []
    for si, ws in enumerate(wb.worksheets):
        cws = cwb[ws.title] if cwb is not None and ws.title in cwb.sheetnames else None
        ccells = cells_of(cws) if cws is not None else None
        if ccells is not None:
            for cc in ccells.values():
                n = num_value(cc.value)
                if n is not None:
                    numbers_seen.add(n)
        if si >= cfg['maxSheets']:
            out['truncated'] = True
            continue
        cells = cells_of(ws)
        merged = list(ws.merged_cells.ranges)
        # 병합 범위 안쪽 칸(왼쪽 위 칸 말고)은 빈 칸으로 세지 않는다 — 열마다 행 목록.
        interior, kept = {}, 0
        for rng in merged:
            for r in range(rng.min_row, rng.max_row + 1):
                for c in range(rng.min_col, rng.max_col + 1):
                    if (r, c) != (rng.min_row, rng.min_col) and kept < cfg['maxScan']:
                        interior.setdefault(c, []).append(r)
                        kept += 1
        last_row, last_col, first_in_col, filled_in_col = 0, 0, {}, {}
        formulas = []
        scanned = 0
        for (r, c), cell in cells.items():
            scanned += 1
            if scanned > budget[0]:
                out['truncated'] = True
                break
            if is_blank(cell.value):
                continue
            last_row, last_col = max(last_row, r), max(last_col, c)
            if c not in first_in_col or r < first_in_col[c]:
                first_in_col[c] = r
            filled_in_col.setdefault(c, []).append(r)
            if is_formula(cell):
                formulas.append((r, c, cell))
        budget[0] = max(0, budget[0] - scanned)
        blanks = []
        for c in sorted(first_in_col):
            first = first_in_col[c]
            after = sum(1 for r in filled_in_col[c] if r > first)
            inner = sum(1 for r in interior.get(c, ()) if first < r <= last_row)
            n = (last_row - first) - after - inner
            if n > 0:
                head = text_at(cells, ccells, first, c)
                blanks.append({'col': col_letter(c), 'header': clip(head, cfg['cellChars']) if head else None,
                               'count': n, 'from': first + 1, 'to': last_row})
        out['sheets'].append({'name': ws.title, 'rows': last_row, 'cols': last_col, 'merged': len(merged),
                              'formulas': len(formulas), 'blanks': blanks[:cfg['maxBlankColumns']],
                              'blankColumns': len(blanks)})
        out['formulaCount'] += len(formulas)
        formula_rows = [r for (r, _, _) in formulas]
        last_formula_row = max(formula_rows) if formula_rows else 0
        for (r, c, cell) in formulas:
            cc = ccells.get((r, c)) if ccells is not None else None
            v = cc.value if cc is not None else None
            ref = col_letter(c) + str(r)
            if is_error(v, cfg):
                out['errorCount'] += 1
                if len(out['errors']) < cfg['maxErrors']:
                    out['errors'].append({'sheet': ws.title, 'cell': ref, 'value': v,
                                          'formula': clip(formula_text(cell), cfg['formulaChars'])})
                continue
            left, head = labels(cells, ccells, r, c, cfg['labelScan'])
            # 행 이름표가 합계 → 마지막 수식 행 → 열 머리가 합계(열 전체가 "합계 금액" 인 표가 흔해 뒤로) → 나머지.
            if left and any(t in left.lower() for t in totals):
                prio = 0
            elif r == last_formula_row:
                prio = 1
            elif head and any(t in head.lower() for t in totals):
                prio = 2
            else:
                prio = 3
            if isinstance(v, str):
                v = clip(v, cfg['cellChars'])
            elif v is not None and num_value(v) is None:
                v = str(v)
            candidates.append((prio, si, r, c, {'sheet': ws.title, 'cell': ref, 'value': v,
                                                'label': clip(left, cfg['cellChars']) if left else None,
                                                'header': clip(head, cfg['cellChars']) if head else None,
                                                'formula': clip(formula_text(cell), cfg['formulaChars'])}))
    candidates.sort(key=lambda x: (x[0], x[1], x[2], x[3]))
    out['values'] = [x[4] for x in candidates[:cfg['maxValues']]]
    return out


def baseline_errors(orig_path, calc_path, cfg):
    import openpyxl
    errs = set()
    wb = openpyxl.load_workbook(orig_path, data_only=False)
    cwb = openpyxl.load_workbook(calc_path, data_only=True)
    for ws in wb.worksheets:
        if ws.title not in cwb.sheetnames:
            continue
        ccells = cells_of(cwb[ws.title])
        for (r, c), cell in cells_of(ws).items():
            if is_formula(cell):
                cc = ccells.get((r, c))
                if cc is not None and is_error(cc.value, cfg):
                    errs.add((ws.title, col_letter(c) + str(r), cc.value))
    return errs


def matches(numbers_seen, cands, max_dec):
    rounded = {d: set() for d in range(max_dec + 1)}
    for v in numbers_seen:
        a = abs(v)
        for d in range(max_dec + 1):
            rounded[d].add(round(a, d) if d else round(a))
    missing = []
    for i, cand in enumerate(cands):
        d = min(max_dec, int(cand.get('decimals', 0)))
        ok = False
        for v in cand['values']:
            key = round(abs(v), d) if d else round(abs(v))
            if key in rounded[d]:
                ok = True
                break
        if not ok:
            missing.append(i)
    return missing


def main():
    global CFG
    CFG = cfg = json.loads(base64.b64decode(sys.argv[1]).decode('utf-8'))
    started = time.time()
    try:
        import openpyxl  # noqa: F401
    except Exception:
        return emit({'engine': False, 'reason': 'openpyxl'})
    engine = shutil.which(cfg['engine'])
    if not engine:
        return emit({'engine': False, 'reason': 'engine'})
    root = os.path.realpath(cfg['root'])
    picked, skipped, walk_capped = find_files(root, cfg)
    result = {'engine': True, 'files': [], 'skipped': skipped, 'walkCapped': walk_capped, 'missing': [], 'timedOut': False}
    if not picked:
        return emit(result)
    tmp = tempfile.mkdtemp(prefix='omk-sheetcheck-', dir='/tmp')
    try:
        indir = os.path.join(tmp, 'in')
        os.makedirs(indir)
        inputs = []
        for i, f in enumerate(picked):
            dst = os.path.join(indir, 'f%d.xlsx' % i)
            try:
                shutil.copyfile(f['abs'], dst)
                f['copy'] = dst
                inputs.append(dst)
            except OSError as e:
                f['error'] = 'copy: ' + clip(e, 120)
            b = baseline_for(root, cfg, f)
            if b and f.get('copy'):
                bdst = os.path.join(indir, 'b%d.xlsx' % i)
                try:
                    shutil.copyfile(b, bdst)
                    f['bcopy'] = bdst
                    inputs.append(bdst)
                except OSError:
                    pass
        remaining = max(5.0, cfg['timeoutSec'] - (time.time() - started))
        outdir, timed_out = recalc(engine, tmp, inputs, remaining)
        result['timedOut'] = timed_out
        numbers_seen = set()
        for i, f in enumerate(picked):
            entry = {'path': f['path'], 'size': f['size']}
            result['files'].append(entry)
            if f.get('error'):
                entry['status'] = 'unreadable'
                entry['error'] = f['error']
                continue
            if time.time() - started > cfg['timeoutSec']:
                entry['status'] = 'timeout'
                continue
            calc = os.path.join(outdir, 'f%d.xlsx' % i)
            if not os.path.isfile(calc):
                entry['status'] = 'timeout' if timed_out else 'recalc_failed'
                continue
            try:
                info = analyse(f['copy'], calc, cfg, numbers_seen, [cfg['maxScan']])
            except Exception as e:
                entry['status'] = 'unreadable'
                entry['error'] = clip('%s: %s' % (type(e).__name__, e), 160)
                continue
            entry.update(info)
            entry['status'] = 'ok'
            bcalc = os.path.join(outdir, 'b%d.xlsx' % i)
            if f.get('bcopy') and os.path.isfile(bcalc) and entry['errors']:
                try:
                    base = baseline_errors(f['bcopy'], bcalc, cfg)
                    entry['baseline'] = os.path.join(cfg['uploadsDir'], os.path.basename(f['abs']))
                    for e in entry['errors']:
                        if (e['sheet'], e['cell'], e['value']) in base:
                            e['preexisting'] = True
                except Exception:
                    pass
        result['missing'] = matches(numbers_seen, cfg['numbers'], cfg['maxDecimals'])
    except Exception as e:
        result['error'] = clip('%s: %s' % (type(e).__name__, e), 200)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    result['elapsedMs'] = int((time.time() - started) * 1000)
    emit(result)


CFG = {}
try:
    main()
except Exception as e:
    emit({'engine': True, 'files': [], 'skipped': [], 'missing': [], 'error': clip('%s: %s' % (type(e).__name__, e), 200)})
`;
