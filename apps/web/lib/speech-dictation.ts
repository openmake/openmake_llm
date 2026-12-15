"use client";

/**
 * 입력창 받아쓰기(E8) — 브라우저 Web Speech API(SpeechRecognition)로 말한 것을 글자로 바꿔 입력창에 넣는다.
 * 서버는 바꾸지 않는다 — 소리는 브라우저가 자기 회사 음성 인식(예: Chrome 은 Google)으로 보내고, 이 앱은 바뀐 글자만 받는다.
 *
 * 지키는 것
 * - 지원하지 않는 브라우저에서는 단추를 그리지 않는다. 서버 그림·하이드레이션 그림은 언제나 "지원 안 함"이라 둘이 같다
 *   (useSyncExternalStore 의 서버 스냅샷) — 그 뒤 클라이언트 값으로 다시 그린다.
 * - 받은 글은 커서 자리에 넣는다. 고른 글(선택 영역)을 덮어쓰지 않고 그 끝에 붙인다 — 쓴 글을 지우지 않는다. 자동 전송하지 않는다.
 * - 한글 등 조합 입력 중에 온 글은 조합이 끝난 뒤에 넣는다(조합 중인 음절이 깨지지 않게).
 * - 값은 textarea 의 네이티브 setter + input 이벤트로 넣는다 — 입력창의 onChange(상태·높이·슬래시 메뉴)가 사람이 친 것과 똑같이 돈다.
 * - 멈춤: 다시 누름·언마운트·탭 숨김(stop — 마지막 결과는 받는다), 대화 전환·새 대화(cancel — 늦게 온 결과를 버린다).
 *   보내기는 입력창이 cancel 을 부른다(보낸 뒤 빈 입력창에 늦은 결과가 들어오지 않게).
 *
 * Astryx `useSpeechRecognition`/`ChatDictationButton` 을 쓰지 않은 까닭: 볼륨 막대를 그리려 마이크 스트림(getUserMedia)을
 * 하나 더 열고 듣는 동안 매 프레임 상태를 바꾼다(입력창 전체가 초당 60번 다시 그려진다). 단추는 aria-pressed 대신 이름을 바꾼다.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { useAppStore } from "@/lib/store";

// lib.dom 에 SpeechRecognition 형이 없다 — 쓰는 만큼만 적는다
interface RecognitionAlternative { readonly transcript: string }
interface RecognitionResult { readonly isFinal: boolean; readonly length: number; readonly [index: number]: RecognitionAlternative }
export interface RecognitionResultEvent { readonly resultIndex: number; readonly results: ArrayLike<RecognitionResult> }
export interface RecognitionErrorEvent { readonly error: string }
export interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onresult: ((event: RecognitionResultEvent) => void) | null;
  onerror: ((event: RecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognitionConstructor = new () => Recognition;

/** 브라우저의 SpeechRecognition 생성자 — 없으면 null (Chrome·Edge·Safari 는 webkit 접두) */
export function speechRecognitionConstructor(): RecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const subscribeNothing = () => () => {};
/** 받아쓰기를 쓸 수 있나 — 서버·하이드레이션 그림은 false */
export function useDictationSupported(): boolean {
  return useSyncExternalStore(subscribeNothing, () => speechRecognitionConstructor() !== null, () => false);
}

/** 사용자에게 알릴 오류 갈래 — `aborted` 는 우리가 멈춘 것이라 알리지 않는다(null) */
export type DictationErrorKind = "denied" | "noMic" | "network" | "noSpeech" | "language" | "failed";
export function dictationErrorKind(code: string): DictationErrorKind | null {
  switch (code) {
    case "aborted":
      return null;
    case "not-allowed":
    case "service-not-allowed":
      return "denied";
    case "audio-capture":
      return "noMic";
    case "network":
      return "network";
    case "no-speech":
      return "noSpeech";
    case "language-not-supported":
      return "language";
    default:
      return "failed";
  }
}

/** 띄어 쓰지 않는 언어 — 받은 글 앞뒤에 빈칸을 넣지 않는다 */
const NO_SPACE_LANGS = ["ja", "zh"];

/**
 * 커서 자리(`caret`)에 받은 글을 넣은 값과 넣은 뒤 커서 — 앞뒤 글자와 붙지 않게 빈칸을 둔다(띄어 쓰지 않는 언어는 그대로 붙인다).
 * 지우는 글자는 없다.
 */
export function insertTranscript(value: string, caret: number, transcript: string, lang: string): { value: string; caret: number } {
  const piece = transcript.trim();
  const at = Math.max(0, Math.min(caret, value.length));
  if (!piece) return { value, caret: at };
  const spaced = !NO_SPACE_LANGS.includes(lang.toLowerCase().split("-")[0]);
  const before = value.slice(0, at);
  const after = value.slice(at);
  const lead = spaced && before && !/\s$/.test(before) ? " " : "";
  const trail = spaced && after && !/^\s/.test(after) ? " " : "";
  return { value: before + lead + piece + trail + after, caret: at + lead.length + piece.length };
}

/** 입력창 값을 사람이 친 것처럼 바꾼다 — React 의 onChange 가 돈다 */
function writeTextarea(textarea: HTMLTextAreaElement, value: string, caret: number): void {
  const setValue = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(textarea), "value")?.set;
  if (!setValue) return;
  setValue.call(textarea, value);
  const EventCtor = textarea.ownerDocument.defaultView?.Event ?? Event;
  textarea.dispatchEvent(new EventCtor("input", { bubbles: true }));
  textarea.setSelectionRange(caret, caret);
}

export interface DictationOptions {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** 인식 언어(BCP-47) — UI 로케일 */
  lang: string;
  /** 알릴 오류 — 듣기는 이미 멈춘 뒤다 */
  onError: (kind: DictationErrorKind) => void;
}

export interface Dictation {
  supported: boolean;
  listening: boolean;
  start: () => void;
  /** 멈춘다 — 말하던 끝의 결과는 받는다 */
  stop: () => void;
  /** 바로 멈추고 아직 오지 않은 결과는 버린다 */
  cancel: () => void;
}

export function useDictation({ textareaRef, lang, onError }: DictationOptions): Dictation {
  const supported = useDictationSupported();
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef<Recognition | null>(null);
  /** 조합 입력 중에 온 글 — 조합이 끝나면 넣는다 */
  const pendingRef = useRef<string[]>([]);
  const composingRef = useRef(false);
  const latest = useRef({ lang, onError });
  useEffect(() => {
    latest.current = { lang, onError };
  });

  const insert = useCallback((transcript: string) => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    if (composingRef.current) {
      pendingRef.current.push(transcript);
      return;
    }
    const next = insertTranscript(textarea.value, textarea.selectionEnd ?? textarea.value.length, transcript, latest.current.lang);
    writeTextarea(textarea, next.value, next.caret);
  }, [textareaRef]);

  // 조합 입력 — 시작·끝을 입력창에서 듣는다. 끝난 뒤 조합 확정 입력이 반영된 다음 쌓인 글을 넣는다.
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const onStart = () => { composingRef.current = true; };
    const onEnd = () => {
      composingRef.current = false;
      const queued = pendingRef.current.splice(0);
      if (queued.length) setTimeout(() => queued.forEach(insert), 0);
    };
    textarea.addEventListener("compositionstart", onStart);
    textarea.addEventListener("compositionend", onEnd);
    return () => {
      textarea.removeEventListener("compositionstart", onStart);
      textarea.removeEventListener("compositionend", onEnd);
    };
  }, [textareaRef, insert]);

  const release = useCallback((recognition: Recognition) => {
    if (recognitionRef.current !== recognition) return;
    recognitionRef.current = null;
    setListening(false);
  }, []);

  const stop = useCallback(() => {
    recognitionRef.current?.stop();
  }, []);

  const cancel = useCallback(() => {
    const recognition = recognitionRef.current;
    if (!recognition) return;
    // 늦게 오는 결과·오류·끝 알림을 받지 않는다
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
    recognition.abort();
    pendingRef.current = [];
    release(recognition);
  }, [release]);

  const start = useCallback(() => {
    const Ctor = speechRecognitionConstructor();
    if (!Ctor || recognitionRef.current) return;
    const recognition = new Ctor();
    recognition.lang = latest.current.lang;
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal && result.length > 0) insert(result[0].transcript);
      }
    };
    recognition.onerror = (event) => {
      const kind = dictationErrorKind(event.error);
      if (kind) latest.current.onError(kind);
    };
    recognition.onend = () => release(recognition);
    recognitionRef.current = recognition;
    setListening(true);
    try {
      recognition.start();
    } catch {
      release(recognition);
      latest.current.onError("failed");
    }
  }, [insert, release]);

  // 탭을 숨기면 멈춘다
  useEffect(() => {
    if (!listening) return;
    const onVisibility = () => {
      if (document.visibilityState === "hidden") stop();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [listening, stop]);

  // 대화를 바꾸거나 새 대화를 열면 — 그 대화에서 말한 글이 다음 대화로 넘어가지 않게 버린다.
  // 새 대화의 첫 답변이 흐르는 중에 대화 id 가 생기는 것(없음 → 있음, 답변 중)은 같은 대화라 그대로 둔다.
  useEffect(() => useAppStore.subscribe((state, previous) => {
    const sessionChanged = state.currentSessionId !== previous.currentSessionId;
    const createdByAnswer = previous.currentSessionId === null && state.isGenerating;
    if (state.chatEpoch !== previous.chatEpoch || (sessionChanged && !createdByAnswer)) cancel();
  }), [cancel]);

  // 언마운트(화면 이동)
  useEffect(() => cancel, [cancel]);

  return { supported, listening, start, stop, cancel };
}
