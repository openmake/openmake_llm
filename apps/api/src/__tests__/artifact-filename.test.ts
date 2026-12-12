/**
 * 아티팩트 내려받기 파일 이름(@openmake/config) — 확장자 중복 방지(2026-12-12).
 *
 * 프론트·백엔드 공통 모듈이라 apps/api jest roots 에 둔다(artifact-runnable.test.ts 와 같은 자리).
 * 웹 tests/web/artifact-filename.test.ts 는 웹이 붙이는 확장자가 모두 이 표에 있는지와 패널 이름을 본다.
 *
 * 배경: 운영 v1.173.9 에서 모델이 제목을 `numbers-1-400.txt` 로 짓자 패널 상태 줄 · 원본 내려받기가
 * `numbers-1-400.txt.txt` 였다. 변환 내보내기도 `report.txt` → `report.txt.pdf`.
 */
import {
    ARTIFACT_FILE_EXTENSION_GROUPS,
    ARTIFACT_FILE_NAME,
    artifactConvertedFileName,
    artifactOriginalFileName,
    canonicalArtifactExtension,
    splitKnownArtifactExtension,
} from '@openmake/config';
import { EXPORT_FORMATS } from '../services/report/artifact-export-service';

const UUID = '3f2b1c9e-1d2a-4b3c-8d4e-5f6a7b8c9d0e';

/** 사례 표 — [제목, 원본 확장자, 원본 이름, 변환 형식, 변환 이름]. 보고서의 표와 같다. */
const CASES: ReadonlyArray<readonly [string | null, string, string, string, string]> = [
    // 중복 제거
    ['numbers-1-400.txt', 'txt', 'numbers-1-400.txt', 'pdf', 'numbers-1-400.pdf'],
    ['app.py', 'py', 'app.py', 'pdf', 'app.pdf'],
    ['App.PY', 'py', 'App.PY', 'docx', 'App.docx'],
    ['report.txt', 'md', 'report.txt.md', 'pdf', 'report.pdf'],
    ['data.csv', 'csv', 'data.csv', 'xlsx', 'data.xlsx'],
    ['Report.PDF', 'html', 'Report.PDF.html', 'docx', 'Report.docx'],
    ['3분기 보고서.html', 'html', '3분기_보고서.html', 'pdf', '3분기 보고서.pdf'],
    // 같은 뜻의 다른 표기
    ['config.yml', 'yaml', 'config.yml', 'pdf', 'config.pdf'],
    ['page.htm', 'html', 'page.htm', 'html', 'page.html'],
    ['notes.markdown', 'md', 'notes.markdown', 'pdf', 'notes.pdf'],
    ['photo.JPEG', 'jpg', 'photo.JPEG', 'pdf', 'photo.pdf'],
    ['server.mjs', 'js', 'server.mjs', 'pdf', 'server.pdf'],
    // 알려진 확장자가 아닌 점 — 버전 · 날짜는 그대로
    ['v1.2 계획', 'md', 'v1.2_계획.md', 'pdf', 'v1.2 계획.pdf'],
    ['2026.12 보고', 'html', '2026.12_보고.html', 'docx', '2026.12 보고.docx'],
    ['release-2.0', 'txt', 'release-2.0.txt', 'pdf', 'release-2.0.pdf'],
    // 한글 제목 · 정제(원본은 공백도 `_`, 변환은 파일 시스템이 막는 글자만)
    ['3분기 보고서', 'html', '3분기_보고서.html', 'pdf', '3분기 보고서.pdf'],
    ['월간/보고', 'html', '월간_보고.html', 'html', '월간_보고.html'],
    // 제목 없음 · UUID
    ['', 'txt', 'artifact.txt', 'pdf', 'artifact.pdf'],
    [null, 'md', 'artifact.md', 'html', 'artifact.html'],
    [UUID, 'txt', 'artifact.txt', 'pdf', 'artifact.pdf'],
    // 확장자만 있는 제목 · 끝 점
    ['.txt', 'txt', 'artifact.txt', 'pdf', 'artifact.pdf'],
    ['끝.', 'md', '끝.md', 'pdf', '끝.pdf'],
    ['report .txt', 'txt', 'report_.txt', 'pdf', 'report.pdf'],
];

describe('아티팩트 파일 이름 — 사례 표', () => {
    it.each(CASES)('%p — 원본 .%s → %p, 변환 .%s → %p', (title, ext, original, format, converted) => {
        expect(artifactOriginalFileName(title, ext)).toBe(original);
        expect(artifactConvertedFileName(title, format)).toBe(converted);
    });
});

describe('길이 자르기와의 순서 — 확장자를 먼저 떼고 자른다', () => {
    it('원본: 60자를 넘는 제목도 확장자가 깨지지 않는다(종전 `…report.t.txt`)', () => {
        const title = `${'a'.repeat(58)}.txt`;
        expect(artifactOriginalFileName(title, 'txt')).toBe(`${'a'.repeat(58)}.txt`);
        const long = `${'가'.repeat(70)}.txt`;
        expect(artifactOriginalFileName(long, 'txt')).toBe(`${'가'.repeat(ARTIFACT_FILE_NAME.ORIGINAL_BASE_MAX)}.txt`);
        // 확장자가 달라 제목째 자르면 60자 끝이 `가….` — 끝 점은 떼고 붙인다(`가…..md` 가 아니다)
        expect(artifactOriginalFileName(`${'가'.repeat(59)}.txt`, 'md')).toBe(`${'가'.repeat(59)}.md`);
    });

    it('변환: 80자를 넘는 제목은 확장자를 뗀 뒤 80자로 자르고 형식을 붙인다', () => {
        expect(artifactConvertedFileName(`${'가'.repeat(90)}.txt`, 'pdf')).toBe(`${'가'.repeat(ARTIFACT_FILE_NAME.CONVERTED_BASE_MAX)}.pdf`);
        expect(artifactConvertedFileName(`${'b'.repeat(78)}.csv`, 'xlsx')).toBe(`${'b'.repeat(78)}.xlsx`);
    });

    it('잘린 끝의 점 · 공백은 남기지 않는다(`보고..pdf` 가 되지 않게)', () => {
        expect(artifactConvertedFileName(`${'c'.repeat(79)}. 뒤`, 'pdf')).toBe(`${'c'.repeat(79)}.pdf`);
    });
});

describe('제목이 없을 때 — 아티팩트 id 로, UUID 면 artifact', () => {
    it('변환은 사람이 지은 id 를 쓰고 UUID 는 쓰지 않는다', () => {
        expect(artifactConvertedFileName('', 'pdf', 'q3-report')).toBe('q3-report.pdf');
        expect(artifactConvertedFileName('  ', 'pdf', UUID)).toBe('artifact.pdf');
        expect(artifactConvertedFileName(undefined, 'xlsx', 'table.csv')).toBe('table.xlsx');
    });
});

describe('알려진 확장자 표', () => {
    it('대표 표기와 다른 표기를 가린다(대소문자 무시) — 표에 없으면 null', () => {
        expect(canonicalArtifactExtension('YML')).toBe('yaml');
        expect(canonicalArtifactExtension('htm')).toBe('html');
        expect(canonicalArtifactExtension('jpeg')).toBe('jpg');
        expect(canonicalArtifactExtension('markdown')).toBe('md');
        expect(canonicalArtifactExtension('2')).toBeNull();
        expect(canonicalArtifactExtension('12 보고')).toBeNull();
        expect(splitKnownArtifactExtension('v1.2')).toBeNull();
        expect(splitKnownArtifactExtension('a.b.CSV')).toEqual({ base: 'a.b', ext: 'CSV' });
    });

    it('한 표기는 한 묶음에만 있다(대표가 둘이 되지 않게)', () => {
        const all = ARTIFACT_FILE_EXTENSION_GROUPS.flat();
        expect(new Set(all).size).toBe(all.length);
        expect(all.every((ext) => ext === ext.toLowerCase() && /^[a-z0-9]+$/.test(ext))).toBe(true);
    });

    it('변환 형식(pdf · docx · xlsx)과 게시 번들(html)은 알려진 확장자다 — 변환한 파일을 다시 변환해도 겹치지 않는다', () => {
        for (const format of [...EXPORT_FORMATS, 'html']) {
            expect(canonicalArtifactExtension(format)).toBe(format);
            expect(artifactConvertedFileName(`보고.${format}`, 'pdf')).toBe('보고.pdf');
        }
    });
});
