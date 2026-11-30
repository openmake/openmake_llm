"use client";

import { Fragment, useMemo, useState } from "react";
import ReactMarkdown, { type Components, type ExtraProps } from "react-markdown";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { useTranslations } from "next-intl";
import { Download } from "lucide-react";
import { WEB_ADDONS } from "@/addons/registry";
import { InstallPlanCard } from "@/components/install/install-card";
import { CitationChip } from "./citation-chip";
import { citationNumber, linkCitations } from "@/lib/citations";
import { installPlanIdFromHref } from "@/lib/install-plan";
import type { SearchSourceRef } from "@openmake/shared-types";

/**
 * 마크다운 렌더러. react-markdown 은 기본적으로 raw HTML 을 렌더하지 않으므로
 * (rehype-raw 미사용) XSS 안전 — 기존 sanitize.js 화이트리스트 역할을 대체.
 * GFM(표/체크박스/취소선) + 코드 하이라이트 지원.
 *
 * 추가: add-on 이 등록한 펜스 블록(예: 지도 블록)은 그 add-on 의 컴포넌트로 렌더한다 (addons/registry).
 * 카카오 도구 결과가 동봉한 블록으로, 채팅 안에 실제 카카오 지도를 표시한다.
 *
 * 추가(P1 보고서 파이프라인): ```reportdata 펜스 블록(보고서 데이터 JSON)은 대형 JSON 이
 * 그대로 노출되지 않게 접는다. 스트리밍 중(미닫힘)은 진행 칩, 닫힌 블록은 접힌 details —
 * 정상 경로에선 done 시 서버 cleanedContent 가 블록을 제거하므로 details 는 렌더 실패
 * fail-open 잔존분에만 나타난다.
 */

/** 서버가 만든 미디어(`/generated/*`)의 확장자 → 인라인 플레이어 종류.
 *  오케스트레이터는 음성·영상을 `[🔊 …](/generated/x.wav)` 같은 **링크**로 붙이므로
 *  링크 그대로 두면 새 탭으로 나가야 들을 수 있다(2026-09-13 라이브 점검). 브라우저가
 *  재생할 수 있는 형식은 대화 안에서 바로 재생한다. 외부 URL 은 대상이 아니다(서버 소유 경로만). */
const AUDIO_EXT = /\.(mp3|wav|m4a|ogg|opus|flac|aac)(\?|$)/i;
const VIDEO_EXT = /\.(webm|mp4|mov|m4v)(\?|$)/i;
const isGeneratedMedia = (href: string | undefined): "audio" | "video" | null => {
  if (!href || !href.startsWith("/generated/")) return null;
  if (AUDIO_EXT.test(href)) return "audio";
  if (VIDEO_EXT.test(href)) return "video";
  return null;
};

type LinkProps = ComponentPropsWithoutRef<"a"> & ExtraProps;

/** 생성 미디어 저장 링크 — 서버가 `?download=1` 이면 attachment 로 내려준다(`generatedDownloadHeader`).
 *  `download` 속성만으로는 Safari 인라인 재생·새 탭 열기 경로가 저장을 보장하지 않아 서버 헤더와 함께 쓴다. */
function MediaDownloadLink({ href }: { href: string }) {
  const t = useTranslations("chat");
  const url = href + (href.includes("?") ? "&" : "?") + "download=1";
  const name = href.split("?")[0].split("/").pop() || undefined;
  return (
    <a
      href={url}
      download={name}
      className="mt-1 inline-flex items-center gap-1 text-xs text-muted hover:text-accent"
    >
      <Download className="h-3 w-3" aria-hidden="true" /> {t("mediaDownload")}
    </a>
  );
}

function MarkdownLink({ ...props }: LinkProps) {
  const href = typeof props.href === "string" ? props.href : undefined;
  // 설치 계획 링크는 카드로 — 그 자리에서 내용을 확인하고 설치한다
  const planId = installPlanIdFromHref(href, typeof window === "undefined" ? undefined : window.location.origin);
  if (planId) return <InstallPlanCard key={planId} planId={planId}>{props.children}</InstallPlanCard>;
  const kind = isGeneratedMedia(href);
  if (kind === "audio" && props.href) {
    return (
      <span className="my-2 block">
        <audio controls preload="metadata" src={props.href} className="w-full max-w-md">
          <a href={props.href}>{props.children}</a>
        </audio>
        <MediaDownloadLink href={props.href} />
      </span>
    );
  }
  if (kind === "video" && props.href) {
    return (
      <span className="my-2 block">
        <video controls preload="metadata" src={props.href} className="max-h-[420px] w-full max-w-xl rounded-lg border border-border">
          <a href={props.href}>{props.children}</a>
        </video>
        <MediaDownloadLink href={props.href} />
      </span>
    );
  }
  return (
    <a
      {...props}
      target="_blank"
      rel="noopener noreferrer"
      className="break-all text-accent underline underline-offset-2 hover:text-accent-hover"
    />
  );
}

type ImageProps = ComponentPropsWithoutRef<"img"> & ExtraProps;

/** 동일 출처 경로(`/x`, `//`·`/\` 프로토콜 상대 제외)나 `data:` 는 외부 요청이 없어 바로 그린다. */
const isLocalImageSrc = (src: string) => /^\/(?![/\\])/.test(src) || /^data:/i.test(src);

const imageHost = (src: string) => {
  try {
    return new URL(src).host || src;
  } catch {
    return src;
  }
};

function MarkdownImage({ ...props }: ImageProps) {
  const t = useTranslations("chat");
  const [revealed, setRevealed] = useState(false);
  // 외부 이미지는 클릭 전까지 요청하지 않는다 — 모델 출력의 외부 URL 이 열람자 IP·열람 시각을 새게 한다(W8).
  if (typeof props.src === "string" && props.src && !isLocalImageSrc(props.src) && !revealed) {
    return (
      <button
        type="button"
        onClick={() => setRevealed(true)}
        className="my-2 inline-flex max-w-full flex-col items-start gap-0.5 rounded-lg border border-dashed border-border px-3 py-2 text-left text-xs text-muted hover:text-accent"
      >
        <span>{t("loadExternalImage")}</span>
        <span className="break-all">{t("externalImageHost", { host: imageHost(props.src) })}</span>
      </button>
    );
  }
  const img = (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      {...props}
      alt={props.alt || ""}
      loading="lazy"
      className="my-2 max-w-full rounded-lg border border-border"
    />
  );
  // 저장 링크는 서버 소유 생성물에만 — 외부 이미지 URL 은 서버 헤더 경로가 아니다.
  if (typeof props.src !== "string" || !props.src.startsWith("/generated/")) return img;
  return (
    <span className="block">
      {img}
      <MediaDownloadLink href={props.src} />
    </span>
  );
}

const MD_COMPONENTS: Components = {
  a: MarkdownLink,
  img: MarkdownImage,
  table: ({ children }) => (
    <div className="my-3 overflow-x-auto">
      <table className="w-full border-collapse text-sm">{children}</table>
    </div>
  ),
  code: ({ className, children, ...props }) => {
    const isBlock = /language-/.test(className ?? "");
    if (isBlock) {
      return (
        <code className={className} {...props}>
          {children}
        </code>
      );
    }
    return (
      <code
        className="rounded bg-surface-3 px-1.5 py-0.5 font-mono text-[0.85em] text-fg"
        {...props}
      >
        {children}
      </code>
    );
  },
  pre: ({ children }) => (
    <pre className="my-3 overflow-x-auto rounded-lg border border-border bg-surface-2 p-3.5 text-sm">
      {children}
    </pre>
  ),
};

// ```reportdata\n{json}\n``` 닫힌 블록 + 스트리밍 중 미닫힘 잔여(문서 끝까지).
const REPORTDATA_CLOSED_RE = /```reportdata\s*\n([\s\S]*?)```/g;
const REPORTDATA_OPEN_RE = /```reportdata(?:\s*\n[\s\S]*)?$/;

/** add-on 이 가져가 직접 렌더하는 블록 (addons/types.ts MessageBlockExtension) — 예: 지도 블록 */
const BLOCK_EXTENSIONS = WEB_ADDONS.flatMap((a) => a.messageBlocks ?? []);

interface AddonBlockSegment {
  kind: "addon";
  node: ReactNode;
}
interface TextSegment {
  kind: "text";
  text: string;
}
interface ReportSegment {
  kind: "report";
  /** 닫힌 블록의 JSON 원문 (미닫힘 스트리밍 중엔 빈 문자열) */
  json: string;
  /** true = 스트리밍 중 미닫힘 (진행 칩), false = 닫힌 블록 (접힌 details) */
  streaming: boolean;
}

/** reportdata 블록을 본문에서 분리 — 대형 JSON 원문이 채팅에 그대로 노출되지 않게. */
function splitReportSegments(content: string): (TextSegment | ReportSegment)[] {
  const segments: (TextSegment | ReportSegment)[] = [];
  let lastIndex = 0;
  let m: RegExpExecArray | null;
  REPORTDATA_CLOSED_RE.lastIndex = 0;
  while ((m = REPORTDATA_CLOSED_RE.exec(content)) !== null) {
    const before = content.slice(lastIndex, m.index);
    if (before.trim()) segments.push({ kind: "text", text: before });
    segments.push({ kind: "report", json: m[1].trim(), streaming: false });
    lastIndex = REPORTDATA_CLOSED_RE.lastIndex;
  }
  const rest = content.slice(lastIndex);
  const open = REPORTDATA_OPEN_RE.exec(rest);
  if (open) {
    const before = rest.slice(0, open.index);
    if (before.trim()) segments.push({ kind: "text", text: before });
    segments.push({ kind: "report", json: "", streaming: true });
  } else if (rest.trim() || segments.length === 0) {
    segments.push({ kind: "text", text: rest });
  }
  return segments;
}

/** 한 확장의 닫힌 블록을 떼어 낸다 — render 가 null 이면(파싱 실패) 그 구간은 텍스트로 남는다. */
function splitByExtension(content: string, ext: (typeof BLOCK_EXTENSIONS)[number]): (AddonBlockSegment | TextSegment)[] {
  const segments: (AddonBlockSegment | TextSegment)[] = [];
  let lastIndex = 0;
  let m: RegExpExecArray | null;
  ext.pattern.lastIndex = 0;
  while ((m = ext.pattern.exec(content)) !== null) {
    const node = ext.render(m);
    if (node !== null && node !== undefined) {
      const before = content.slice(lastIndex, m.index);
      if (before.trim()) segments.push({ kind: "text", text: before });
      segments.push({ kind: "addon", node });
      lastIndex = ext.pattern.lastIndex;
    }
  }
  const rest = content.slice(lastIndex);
  if (rest.trim() || segments.length === 0) segments.push({ kind: "text", text: rest });
  return segments;
}

function splitSegments(content: string): (AddonBlockSegment | TextSegment)[] {
  let segments: (AddonBlockSegment | TextSegment)[] = [{ kind: "text", text: content }];
  for (const ext of BLOCK_EXTENSIONS) {
    segments = segments.flatMap((seg) => (seg.kind === "text" ? splitByExtension(seg.text, ext) : [seg]));
  }
  return segments;
}

/** add-on 이 지정한 안내 마커를 텍스트에서 지운다 — 모델이 그대로 옮겨도 표시되지 않게. */
function stripAddonMarkers(text: string): string {
  let out = text;
  for (const ext of BLOCK_EXTENSIONS) if (ext.stripFromText) out = out.replace(ext.stripFromText, "");
  return out;
}

function MarkdownText({ text, sources }: { text: string; sources?: SearchSourceRef[] }) {
  // 인용 [N] → 칩(F19.4): 출처가 있을 때만 전처리하고 a override 가 #cite-N 을 칩으로 렌더한다
  const components = useMemo<Components>(() => {
    if (!sources?.length) return MD_COMPONENTS;
    return {
      ...MD_COMPONENTS,
      a: (props: LinkProps) => {
        const n = citationNumber(typeof props.href === "string" ? props.href : undefined);
        if (n !== null) return <CitationChip n={n} source={sources[n - 1]} />;
        return <MarkdownLink {...props} />;
      },
    };
  }, [sources]);
  const cleaned = stripAddonMarkers(text).trimEnd();
  if (!cleaned) return null;
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[rehypeHighlight]}
      components={components}
    >
      {sources?.length ? linkCitations(cleaned, sources.length) : cleaned}
    </ReactMarkdown>
  );
}

/** reportdata 블록 표시 — 스트리밍 중엔 진행 칩, 잔존(렌더 실패 fail-open)은 접힌 JSON. */
function ReportDataBlock({ seg }: { seg: ReportSegment }) {
  const t = useTranslations("chat");
  if (seg.streaming) {
    return (
      <div className="my-2 inline-flex items-center gap-2 rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-muted">
        <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-accent" />
        📊 {t("reportBuilding")}
      </div>
    );
  }
  return (
    <details className="my-2 rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm">
      <summary className="cursor-pointer select-none text-muted">📊 {t("reportData")}</summary>
      <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-muted">
        {seg.json}
      </pre>
    </details>
  );
}

export function Markdown({ content, sources }: { content: string; sources?: SearchSourceRef[] }) {
  const reportSegments = splitReportSegments(content);
  return (
    <div className="prose-chat break-words">
      {reportSegments.map((rseg, ri) => (
        <Fragment key={ri}>
          {rseg.kind === "report" ? (
            <ReportDataBlock seg={rseg} />
          ) : (
            splitSegments(rseg.text).map((seg, i) => (
              <Fragment key={i}>
                {seg.kind === "addon" ? (
                  seg.node
                ) : (
                  <MarkdownText text={seg.text} sources={sources} />
                )}
              </Fragment>
            ))
          )}
        </Fragment>
      ))}
    </div>
  );
}
