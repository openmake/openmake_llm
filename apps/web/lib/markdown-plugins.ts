import type { Options } from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * 마크다운 렌더러가 함께 쓰는 remark 플러그인.
 *
 * GFM 취소선은 `~~두 개~~` 만 인정한다. remark-gfm 기본값은 `~한 개~` 도 취소선으로 보아,
 * 범위를 적은 물결표 둘("3~5개 … 10~20분") 사이가 통째로 지워진 글처럼 보였다.
 */
export const GFM_REMARK_PLUGINS: NonNullable<Options["remarkPlugins"]> = [[remarkGfm, { singleTilde: false }]];
