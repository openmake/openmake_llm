/**
 * 아티팩트 내려받기 파일 이름 — 웹(원본 내려받기 · 패널 상태 줄 · 변환 폴백)과 API(변환 내보내기 · 게시 번들)의 단일 출처.
 *
 * 모델이 제목을 파일 이름처럼 지으면(`numbers-1-400.txt`, `app.py`) 확장자가 한 번 더 붙던 것(`numbers-1-400.txt.txt`)을 막는다(2026-12-12).
 * - 원본: 제목 끝 확장자가 붙이려는 확장자와 같은 뜻이면 다시 붙이지 않는다(`config.yml` + yaml → `config.yml`).
 * - 변환 · 게시 번들: 제목 끝의 알려진 확장자를 떼고 형식을 붙인다(`report.txt` → `report.pdf`).
 * 알려진 확장자 표에 없는 점(`v1.2 계획`, `2026.12 보고`)은 확장자가 아니다 — 버전 · 날짜를 잘라 먹지 않는다.
 * 확장자를 먼저 떼고 이름을 자르므로, 긴 제목이 잘려도 확장자가 깨지지 않는다.
 */

/**
 * 파일 확장자로 알려진 것 — 한 줄이 같은 뜻의 표기 묶음이고 첫 표기가 대표다.
 * 웹이 붙이는 확장자(종류 · 언어별 표)와 변환 형식(pdf · docx · xlsx), 게시 번들(html)은 모두 여기 있어야 한다(양쪽 시험이 확인).
 */
export const ARTIFACT_FILE_EXTENSION_GROUPS: readonly (readonly string[])[] = [
  ["txt"],
  ["md", "markdown"],
  ["html", "htm"],
  ["svg"],
  ["csv"],
  ["tsv"],
  ["json"],
  ["yaml", "yml"],
  ["xml"],
  ["mmd", "mermaid"],
  ["js", "mjs", "cjs"],
  ["jsx"],
  ["ts", "mts", "cts"],
  ["tsx"],
  ["py"],
  ["ipynb"],
  ["java"],
  ["kt"],
  ["swift"],
  ["go"],
  ["rs"],
  ["rb"],
  ["php"],
  ["c"],
  ["h"],
  ["cpp", "cc", "cxx"],
  ["hpp"],
  ["cs"],
  ["sh", "bash"],
  ["sql"],
  ["css"],
  ["scss"],
  ["toml"],
  ["ini"],
  ["log"],
  ["pdf"],
  ["docx"],
  ["doc"],
  ["xlsx"],
  ["xls"],
  ["pptx"],
  ["png"],
  ["jpg", "jpeg"],
  ["gif"],
  ["webp"],
];

/** 이름 정제 · 길이 · 폴백 — 원본(웹 표시 · 내려받기)과 변환(서버 응답 · 웹 폴백)은 종전 규칙을 그대로 둔다. */
export const ARTIFACT_FILE_NAME = {
  /** 제목이 없거나 UUID(제목 없이 id 로 폴백)일 때 */
  FALLBACK_BASE: "artifact",
  /** 원본 내려받기 이름의 확장자 앞 최대 길이 */
  ORIGINAL_BASE_MAX: 60,
  /** 변환 내보내기 · 게시 번들 이름의 확장자 앞 최대 길이 */
  CONVERTED_BASE_MAX: 80,
} as const;

const CANONICAL_EXTENSION: ReadonlyMap<string, string> = new Map(
  ARTIFACT_FILE_EXTENSION_GROUPS.flatMap((group) => group.map((ext) => [ext, group[0]] as const)),
);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TRAILING_EXTENSION_RE = /\.([A-Za-z0-9]+)$/;
/** 원본: 낱말 · 한글 · 점 · 하이픈 밖은 `_` (웹 종전 규칙) */
const ORIGINAL_UNSAFE_RE = /[^\w가-힣.-]+/g;
/** 변환: 파일 시스템이 막는 글자와 줄바꿈만 `_` (서버 종전 규칙) */
const CONVERTED_UNSAFE_RE = /[\\/:*?"<>|\n\r]+/g;
const TRAILING_DOTS_RE = /[.\s]+$/;

/** 확장자의 대표 표기 — 알려진 것이 아니면 null (`YML` → `yaml`) */
export function canonicalArtifactExtension(ext: string): string | null {
  return CANONICAL_EXTENSION.get(ext.toLowerCase()) ?? null;
}

/** 이름 끝의 알려진 확장자를 가른다 — 알려진 것이 아니면 null. ext 는 이름에 적힌 표기 그대로 */
export function splitKnownArtifactExtension(name: string): { base: string; ext: string } | null {
  const match = TRAILING_EXTENSION_RE.exec(name);
  if (!match || !canonicalArtifactExtension(match[1])) return null;
  return { base: name.slice(0, match.index), ext: match[1] };
}

function titleOrFallback(title: string | null | undefined): string | null {
  const trimmed = (title ?? "").trim();
  return !trimmed || UUID_RE.test(trimmed) ? null : trimmed;
}

/**
 * 원본 내려받기 이름 — 제목 끝이 붙이려는 확장자와 같은 뜻이면(대소문자 · 다른 표기 무시) 제목의 확장자를 그대로 둔다.
 * `numbers-1-400.txt` + txt → `numbers-1-400.txt`, `config.yml` + yaml → `config.yml`, `report.txt` + md → `report.txt.md`.
 */
export function artifactOriginalFileName(title: string | null | undefined, ext: string): string {
  const name = titleOrFallback(title);
  const split = name ? splitKnownArtifactExtension(name) : null;
  const wanted = canonicalArtifactExtension(ext) ?? ext.toLowerCase();
  const kept = split && canonicalArtifactExtension(split.ext) === wanted ? split : null;
  const base = (kept ? kept.base : name ?? "")
    .replace(ORIGINAL_UNSAFE_RE, "_")
    .slice(0, ARTIFACT_FILE_NAME.ORIGINAL_BASE_MAX)
    .replace(TRAILING_DOTS_RE, "");
  return `${base || ARTIFACT_FILE_NAME.FALLBACK_BASE}.${kept ? kept.ext : ext}`;
}

/**
 * 변환 내보내기 · 게시 번들 이름 — 제목 끝의 알려진 확장자를 떼고 형식을 붙인다.
 * `report.txt` + pdf → `report.pdf`, `data.csv` + xlsx → `data.xlsx`, `v1.2 계획` + pdf → `v1.2 계획.pdf`.
 * 제목이 없으면 fallbackId(아티팩트 id)를 쓰고, 그것도 없거나 UUID 면 `artifact`.
 */
export function artifactConvertedFileName(title: string | null | undefined, format: string, fallbackId?: string | null): string {
  const name = titleOrFallback(title) ?? titleOrFallback(fallbackId);
  const split = name ? splitKnownArtifactExtension(name) : null;
  const base = (split ? split.base : name ?? "")
    .replace(CONVERTED_UNSAFE_RE, "_")
    .slice(0, ARTIFACT_FILE_NAME.CONVERTED_BASE_MAX)
    .replace(TRAILING_DOTS_RE, "");
  return `${base || ARTIFACT_FILE_NAME.FALLBACK_BASE}.${format}`;
}
