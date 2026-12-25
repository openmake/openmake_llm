/**
 * @module lib/server-error-text
 * @description 서버가 준 오류의 코드와 값을 화면의 글(`serverErrors`)로 옮긴다. 옮기는 규칙은 `lib/server-text` 하나다.
 *
 * 오류 응답(`error.code`·`error.details`)과, 정상 응답에 실린 까닭(모델 배정의 `code`·`errorParams`)이 같은 코드를 쓴다.
 * 서버에 코드가 늘면 `serverErrors.codes` 에 문구만 더한다 — `BAD_REQUEST` 처럼 갈래만 말하는 코드는 넣지 않는다(무엇이 잘못됐는지가 사라진다).
 */
import { useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { ModelAssignmentRefusal } from "@openmake/shared-types";
import { useProviderName } from "@/lib/provider-name";
import { serverOrTranslated, type CodeTranslator } from "@/lib/server-text";

type ServerErrorParams = Partial<Omit<ModelAssignmentRefusal, "reason">>;

export interface CodedServerText {
  code: string | null;
  message: string;
  /** HTTP 상태 — 오류 응답일 때만 */
  status?: number;
  params?: ServerErrorParams;
}

/** 문구의 `select` 에서 값이 없는 갈래 */
const NONE = "none";

/** 문구에 끼울 값(`details` 는 까닭마다 모양이 달라 저마다 타입을 확인한다) — 어느 문구나 같은 값을 받는다. owner 가 server 면 관리자가 고칠 일이다 */
type ServerErrorValues = { provider: string; owner: string; oauth: string; seconds: number; status: number; retry: string; kind: string; accepts: string; message: string };

/** 한국어 화면에서 쓸 서버의 글 — 오류에서는 조각이라도 쓴다. 자리의 이름처럼 옮긴 문구에 없는 값이 들어 있다. 외부 서비스의 영어 원문은 옮긴다 */
const KOREAN = /[가-힣]/;

/** 글이 없는 응답에 `packages/api-client` 가 붙인 코드 — 그 글은 서버의 말이 아니라 한국어 화면에서도 문구를 쓴다 */
const NO_SERVER_TEXT = "REQUEST_FAILED";
/** 다시 해 볼 만한 상태 — 서버나 앞단의 일이다. 그 아래(404 등)는 다시 해도 같다 */
const SERVER_FAULT = 500;

const text = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/** 오류가 실어 온 코드 — `ApiError` 의 본문이나, 오류에 직접 단 `code`(글이 없는 응답의 `REQUEST_FAILED`, 감싸며 옮겨 단 것). 까닭을 `details.reason` 으로 더 좁힌 것이 있으면 `reasons` 로 먼저 본다 */
export function codedServerText(e: Error, isKnown: (code: string) => boolean): CodedServerText {
  const { status, body, code: own } = e as Error & { status?: number; body?: { error?: { code?: unknown; details?: unknown } } | null; code?: unknown };
  const error = body && typeof body === "object" && typeof body.error === "object" ? body.error : null;
  const details = (error?.details && typeof error.details === "object" ? error.details : {}) as Record<string, unknown>;
  const reason = text(details.reason);
  return { code: reason && isKnown(reason) ? reason : text(error?.code) ?? text(own), message: e.message, status, params: details as ServerErrorParams };
}

export interface ServerTextFn {
  (item: CodedServerText): string;
  /** 오류의 글 */
  ofError(e: Error): string;
}

export function useServerText(): ServerTextFn {
  const codes = useTranslations("serverErrors.codes");
  const t = useTranslations("serverErrors");
  const providerName = useProviderName();
  const locale = useLocale();
  return useMemo(() => {
    const translate = codes as unknown as CodeTranslator<ServerErrorValues>;
    const kinds = (list: unknown) => (Array.isArray(list) ? list : []).filter((k) => text(k) && t.has(`modelKinds.${k}`)).map((k) => t(`modelKinds.${k}`));
    const either = new Intl.ListFormat(locale, { type: "disjunction" });
    const of = ({ code, message, status = 0, params }: CodedServerText): string => {
      const provider = text(params?.provider);
      return serverOrTranslated(translate, locale, { code, message: code === NO_SERVER_TEXT ? "" : message }, {
        provider: provider ? providerName(provider) : t("someProvider"),
        owner: text(params?.keyOwner) ?? "user", oauth: params?.oauth ? "yes" : "no", seconds: count(params?.timeoutSeconds), message,
        status, retry: status === 0 || status >= SERVER_FAULT ? "yes" : "no",
        kind: kinds([params?.modelKind])[0] ?? NONE, accepts: either.format(kinds(params?.acceptedKinds)) || NONE,
      }, KOREAN);
    };
    return Object.assign(of, { ofError: (e: Error) => of(codedServerText(e, (code) => translate.has(code))) });
  }, [codes, t, providerName, locale]);
}
