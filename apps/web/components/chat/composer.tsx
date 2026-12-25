"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowUp,
  Sparkles,
  Square,
  Brain,
  SlidersHorizontal,
  Check,
  Paperclip,
  X,
  Lock,
  Plus,
  FolderOpen, ListPlus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import type { AttachedFileUI } from "@/lib/use-chat-socket";
import { useAppStore } from "@/lib/store";
import { useEnabledWebAddons } from "@/addons/registry";
import { useChatSocket } from "@/lib/use-chat-socket";
import { useChatModels } from "@/lib/use-chat-models";
import { useDefaultModelSync, isFallbackStatus } from "@/lib/default-model-sync";
import { ApiClient } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { canQueueFollowup, FOLLOWUP_QUEUE_MAX } from "@/lib/followup-queue";
import { ModelChipMenu } from "./model-menu";
import { DictationButton, useComposerDictation } from "./composer-dictation";
import { mergeRestoredAttachments, mergeRestoredText } from "@/lib/composer-restore";
import { detectFileTaskIntent, detectPresentationChatIntent } from "@/lib/file-task-intent";
import { detectReportTaskIntent } from "@/lib/report-task-intent";
import { autoDelegationApprovalPolicy } from "@/lib/auto-delegation-approval";
import { rerouteTaskToChat } from "@/lib/agent-task-chat-reroute";
import { SLASH_COMMAND_DEBOUNCE_MS } from "@/lib/constants/ui-limits";
import { uuid } from "@/lib/local-id";
import { groupBridgeDevicesByHost } from "@/lib/bridge-devices";
import { CHAT_MAX_IMAGES } from "@/lib/chat-history-wire";
import { isOutside } from "@/lib/outside-pointer";
import { ModeMenu, ModeSegmented, type ModeToggle } from "@/components/chat/composer-mode-menu";
import { ComposerAttachments } from "@/components/chat/composer-attachments";
import { LongRunningToggle } from "@/components/chat/composer-long-running";
import { useLongRunningDefaults } from "@/lib/agent-task-long-running";
import { useAuthBusy } from "@/lib/use-auth-busy";

// 슬래시 스킬 호출: "/" + 공백없는 단일 토큰일 때만 드롭다운 표시.
const SLASH_PATTERN = /^\/(\S*)$/;

// 클라이언트 첨부 캡 — 백엔드 FILE_ATTACH_LIMITS 기본값과 일치(서버가 재절단하므로 advisory).
const MAX_FILES = 50;
const MAX_CHARS_PER_FILE = 2_000_000;
const MAX_TOTAL_CHARS = 10_000_000;
// base64 인라인(채팅 WS 경로 호환) 상한 — 백엔드 DOC_EXTRACT MAX_BYTES_PER_FILE 기본값과 일치.
// 초과 문서는 rawFile 만 유지 → 에이전트 작업 생성 시 multipart 로 원본 스트리밍(크기 무관).
const MAX_INLINE_DOC_BYTES = 30 * 1024 * 1024;
// 모든 파일 타입 허용(accept 미지정). 처리 분기:
//  - 이미지(image/*) → base64 data URL → vision 채널(images)
//  - 문서(EXTRACT_EXTS: PDF/Word/Excel/PowerPoint 등) → base64 원본(data) → 백엔드가 텍스트 추출
//  - 오디오·영상(MEDIA_EXTS) → base64 원본(data) → 백엔드 오케스트레이터(STT/영상 이해)
//  - 그 외 → 텍스트로 읽어 content (바이너리는 깨질 수 있으나 백엔드가 메타로 처리)
// 백엔드가 추출하는 형식 — 이 목록에 없으면 readAsText 로 읽혀 **깨진 바이너리가 content 로**
// 전송되고, 서버는 "이미 content 있음" 으로 추출을 건너뛴다(조용한 실패). hwp/hwpx/hml 은
// kordoc 경로가 생겼는데 여기 누락돼 363KB 문서가 140K 토큰 쓰레기로 들어갔다(2026-08-31 실측).
// ⚠️ 백엔드 DOC_EXTRACT_LIMITS 의 PDF_EXTS·OFFICE_EXTS·HWP_EXTS 와 한 쌍으로 유지할 것.
const EXTRACT_EXTS = ["pdf", "docx", "xlsx", "pptx", "odt", "odp", "ods", "rtf", "hwp", "hwpx", "hml"];
// 오디오·영상 — base64 원본(data)으로 보내 백엔드 오케스트레이터가 STT/영상 이해 capability 로
// 처리한다(텍스트로 읽으면 깨진 바이너리가 content 로 가는 같은 조용한 실패). 서버 STT 상한 25MB.
const MEDIA_EXTS = ["mp3", "wav", "m4a", "ogg", "opus", "flac", "webm", "mp4"];
const BINARY_EXTS = [...EXTRACT_EXTS, ...MEDIA_EXTS];

// 모델 칩이 여는 곳 — 지금의 모델 선택 방식(설정 → 모델 & 응답 → 기본 모델). 저장된 기본 모델의 의미는 그대로다.
const MODEL_SETTINGS_HREF = "/settings?tab=model";
const CHAT_STYLES = ["concise", "default", "verbose"] as const;

const extOf = (name: string): string => {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i + 1).toLowerCase() : "";
};

/** 파일을 텍스트로 읽는다(바이너리는 깨질 수 있으나 백엔드가 처리). */
function readFileText(file: File): Promise<string> {
  return new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(typeof r.result === "string" ? r.result : "");
    r.onerror = () => resolve("");
    r.readAsText(file);
  });
}

/** 이미지를 base64 data URL 로 읽는다(vision 채널 전송용). */
function readFileDataURL(file: File): Promise<string> {
  return new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(typeof r.result === "string" ? r.result : "");
    r.onerror = () => resolve("");
    r.readAsDataURL(file);
  });
}

/** 문서 바이너리를 순수 base64(data URL prefix 제외)로 읽는다(백엔드 추출용). */
function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => {
      const s = typeof r.result === "string" ? r.result : "";
      const comma = s.indexOf(",");
      resolve(comma >= 0 ? s.slice(comma + 1) : "");
    };
    r.onerror = () => resolve("");
    r.readAsDataURL(file);
  });
}

export function Composer() {
  const t = useTranslations("composer");
  const tSettings = useTranslations("settings");
  const tBusy = useTranslations("authBusy");
  const authBusy = useAuthBusy();
  const { sendChat, abort, startAgentTask, delegateAgentTask } = useChatSocket();
  const router = useRouter();
  const [text, setText] = useState("");
  const [files, setFiles] = useState<AttachedFileUI[]>([]);
  // 이미지 첨부 — base64 data URL 로 vision 채널 전송. 미리보기/제거를 위해 메타와 함께 보관.
  const [images, setImages] = useState<{ id: string; name: string; dataUrl: string }[]>([]);
  // 드래그앤드롭 오버레이 표시 상태
  const [dragging, setDragging] = useState(false);
  // 모드 메뉴 — '모드' 알약을 누르면 스위치와 설명이 있는 메뉴가 뜬다(켠 모드의 조절 행·응답 스타일 포함)
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const modeMenuRef = useRef<HTMLDivElement>(null);
  const modeButtonRef = useRef<HTMLButtonElement>(null);
  const modeMenuId = useId();
  const modesOnId = useId();
  // 빈 화면(새 대화) — 입력창이 가운데 떠 있다. 같은 컴포넌트가 배치만 바뀐다(ChatStage)
  const heroMode = useAppStore((s) => s.chatHistory.length === 0);
  // 모델 칩을 눌러 설정으로 갈 때 쓰던 글을 들고 간다 — 화면을 떠나며(언마운트) 드래프트로 넘기고, 돌아오면 아래 prefill 이 채운다.
  // 다른 이동(사이드바 등)에서는 넘기지 않는다(기존 동작: 떠나면 빈 입력창 — composer-unsent-restore).
  const draftCarry = useRef({ text: "" });
  useEffect(() => {
    const carry = draftCarry.current;
    return () => {
      if (carry.text) useAppStore.getState().setInputDraft(carry.text);
    };
  }, []);
  // + 메뉴 — 파일 첨부/폴더 선택 진입점 통합. 폴더 선택은 에이전트 모드+로컬 실행이
  // 전제라 클릭 시 함께 활성화한다(폴더는 로컬 실행 작업에서만 의미가 있음).
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const plusMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!plusMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (plusMenuRef.current && !plusMenuRef.current.contains(e.target as Node)) setPlusMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [plusMenuOpen]);
  // add-on 컨텍스트 참조(예: 고정한 노트북) — 선택 시 백엔드가 LLM 전용 메시지 앞에 접두를 주입하고,
  // 해제 전까지 같은 대화 내에서 유지된다. 상태는 store(contextRefs) — 대화 전환/새 대화 리셋은
  // clearChat·대화 로드 지점(sidebar/history)이 담당해 다른 대화로 누수되지 않는다.
  const contextRefs = useAppStore((s) => s.contextRefs);
  const setContextRef = useAppStore((s) => s.setContextRef);
  /** 팝오버가 열린 컨텍스트 선택기의 add-on id */
  const [openContextPicker, setOpenContextPicker] = useState<string | null>(null);
  // 꺼진 add-on 의 진입점은 숨긴다 — 라우트가 없는 배포에서 선택기를 열면 404 가 "미설치" 설치 안내로 보인다.
  const enabledAddons = useEnabledWebAddons();
  const contextAddons = enabledAddons.filter((a) => a.composerContext);
  const modeAddons = enabledAddons.filter((a) => a.chatMode);
  const taRef = useRef<HTMLTextAreaElement>(null);
  // 받아쓰기(E8) — 받은 글을 입력창 커서 자리에 넣는다. 동작은 composer-dictation · lib/speech-dictation
  const dictation = useComposerDictation(taRef);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // 선택/드롭한 파일들을 타입별로 분기해 첨부 목록에 추가.
  // 이미지 → base64 vision, 그 외 → 텍스트(캡 적용). 모든 파일 타입 허용.
  const addFiles = async (list: FileList | null) => {
    if (!list || list.length === 0) return;
    const { chatEpoch } = useAppStore.getState();
    const nextFiles = [...files];
    const nextImages = [...images];
    let total = nextFiles.reduce((n, f) => n + (f.content?.length ?? 0), 0);
    for (const file of Array.from(list)) {
      if (file.type.startsWith("image/")) {
        if (nextImages.length >= CHAT_MAX_IMAGES) continue;
        const dataUrl = await readFileDataURL(file);
        if (!dataUrl) continue;
        nextImages.push({ id: uuid(), name: file.name.slice(0, 200), dataUrl });
      } else if (BINARY_EXTS.includes(extOf(file.name))) {
        // 문서(PDF/Word/Excel/PPT 등)·오디오·영상 — File 원본을 유지해 에이전트 작업은 multipart 로
        // 스트리밍 전송. 추출 상한 이하만 base64 를 병행(채팅 WS 경로에서 백엔드 텍스트 추출용).
        if (nextFiles.length >= MAX_FILES) continue;
        const data = file.size <= MAX_INLINE_DOC_BYTES ? await readFileBase64(file) : undefined;
        nextFiles.push({
          id: uuid(),
          name: file.name.slice(0, 200),
          type: file.type || "application/octet-stream",
          ...(data ? { data } : {}),
          size: file.size,
          rawFile: file,
        });
      } else {
        if (nextFiles.length >= MAX_FILES || total >= MAX_TOTAL_CHARS) continue;
        let content = await readFileText(file);
        let truncated = false;
        if (content.length > MAX_CHARS_PER_FILE) {
          content = content.slice(0, MAX_CHARS_PER_FILE);
          truncated = true;
        }
        if (total + content.length > MAX_TOTAL_CHARS) {
          content = content.slice(0, Math.max(0, MAX_TOTAL_CHARS - total));
          truncated = true;
        }
        total += content.length;
        nextFiles.push({
          id: uuid(),
          name: file.name.slice(0, 200),
          type: file.type || "text/plain",
          content,
          size: file.size,
          truncated,
        });
      }
    }
    if (useAppStore.getState().chatEpoch !== chatEpoch) return;
    setFiles(nextFiles);
    setImages(nextImages);
  };

  const removeFile = (id: string) => setFiles((prev) => prev.filter((f) => f.id !== id));
  const removeImage = (id: string) => setImages((prev) => prev.filter((i) => i.id !== id));

  // 보낸 메시지가 소켓이 열리기를 기다리다 보내지 않고 끝났다(시간 초과·그 사이 중단·다른 대화로 전환, use-chat-socket onUnsent) — 그때의 본문·첨부를 입력창에 되돌린다.
  // 그 사이 새로 쓴 글·붙인 첨부는 지우지 않고 되돌린 것 뒤에 잇는다(lib/composer-restore).
  const restoreUnsent = (sent: { text: string; files: AttachedFileUI[]; images: typeof images }) => {
    setText((current) => mergeRestoredText(sent.text, current));
    setFiles((current) => mergeRestoredAttachments(sent.files, current));
    setImages((current) => mergeRestoredAttachments(sent.images, current));
  };


  // 로컬 vLLM + 등록된 외부 LLM(OpenRouter 등) 통합 모델 목록 — 사용자 단위 캐시(lib/use-chat-models, 오류 안내의 "다른 모델로" 와 같은 캐시)
  const currentUserId = useAppStore((s) => s.auth.currentUser?.id ?? null);
  const authResolved = useAppStore((s) => s.authResolved);
  const { data: modelsData } = useChatModels();
  const {
    isGenerating,
    thinkingEnabled,
    activeChatMode,
    toggleChatMode,
    agentTaskMode,
    agentApprovalMode,
    agentApprovalModeChosen,
    agentThinkingLevel,
    agentLocalExecutor,
    agentLocalDeviceId,
    agentLocalFolderRel,
    agentLongRunning,
    selectedModel,
    style,
    thinkingLevel,
    inputDraft,
    toggle,
    setAgentApprovalMode,
    setAgentThinkingLevel,
    setAgentLocalExecutor,
    setAgentLocalDeviceId,
    setAgentLocalFolderRel,
    setAgentLongRunning,
    setStyle,
    setThinkingLevel,
    setInputDraft,
    auth,
  } = useAppStore();
  // 게스트(비로그인)는 기본 모델만 사용 가능 — 외부 provider(Ollama/OpenRouter)는 가입 이용자 전용.
  const isGuest = !auth.currentUser;
  // 장기 실행 — 서버가 켜 둔 경우에만 토글을 보인다(꺼짐·옛 서버·실패는 null). 에이전트 모드를 켰을 때만 묻는다.
  const longRunningDefaults = useLongRunningDefaults(agentTaskMode && !isGuest);

  // ── 슬래시(/) 메뉴 — 후보 조회·표시·삽입 텍스트는 켜진 add-on 의 slashMenu 가 준다(없으면 메뉴 없음) ──
  const slashExt = enabledAddons.find((a) => a.slashMenu)?.slashMenu;
  const [slashActiveIndex, setSlashActiveIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const slashMatch = SLASH_PATTERN.exec(text);
  // 후보 조건: 메뉴를 주는 add-on + "/토큰" 패턴 + Esc/외부클릭으로 닫지 않음 + 생성중 아님
  const slashCandidate = !!slashExt && !!slashMatch && !slashDismissed && !isGenerating;
  const slashQuery = slashMatch?.[1] ?? "";
  // 디바운스된 검색어 (입력 폭주 시 과도한 요청 방지)
  const [slashDebounced, setSlashDebounced] = useState("");
  useEffect(() => {
    if (!slashCandidate) return;
    const timer = setTimeout(() => setSlashDebounced(slashQuery), SLASH_COMMAND_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [slashQuery, slashCandidate]);

  const { data: slashItemsData, isLoading: slashLoading } = useQuery({
    queryKey: [slashExt?.queryKey ?? "slash-menu", slashDebounced],
    queryFn: () => (slashExt ? slashExt.fetch(slashDebounced) : Promise.resolve([])),
    enabled: slashCandidate,
    staleTime: 30_000,
  });
  // Cowork D2: 로컬 브리지(데스크톱 앱) 연결 상태 — 토글 활성 판단. 15s 갱신.
  const { data: bridgeData } = useQuery({
    queryKey: ["local-bridge-status"],
    queryFn: () => ApiClient.get<{ data: { enabled: boolean; connected: boolean; folderName: string | null; devices?: { deviceId: string; hostId?: string; label: string; folderName: string; connectedAt: number }[] } }>("/api/local-bridge/status"),
    enabled: agentTaskMode,
    refetchInterval: 15_000,
    staleTime: 10_000,
  });
  const bridgeConnected = !!bridgeData?.data?.connected;
  const bridgeDevices = bridgeData?.data?.devices ?? [];
  // PC(hostId) 단위 묶음 — 라벨은 "PC이름 · 폴더" 형식이라 앞부분을 PC 이름으로 쓴다. hostId 가 없는 구버전 서버는 연결마다 한 묶음.
  const bridgeHostGroups = groupBridgeDevicesByHost(bridgeDevices);
  // 폴더 선택(102): 연결 루트 하위 폴더 온디맨드 탐색 — 열 때마다 루트부터(서버 세션 캐시가
  // 탐색 경로를 따라 쌓여야 folderRel 검증을 통과한다. 재접속 후 이전 선택 경로 직행 금지).
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [folderBrowsePath, setFolderBrowsePath] = useState("");

  // 같은 URL에서 새 대화로 전환해도 이전 입력과 첨부를 이어받지 않는다.
  useEffect(() => useAppStore.subscribe((state, previous) => {
    if (state.chatEpoch === previous.chatEpoch) return;
    setText("");
    setFiles([]);
    setImages([]);
    setDragging(false);
    setSlashDismissed(false);
    setPlusMenuOpen(false);
    setModeMenuOpen(false);
    setOpenContextPicker(null);
    setFolderPickerOpen(false);
    if (taRef.current) taRef.current.style.height = "auto";
  }), []);

  // 다중 디바이스(101): 선택 디바이스가 있으면 그것, 없으면 최근 접속(마지막) 디바이스로 고정.
  // 선택기가 안 뜨는 단일 디바이스에서도 명시 deviceId 를 작업에 실어 create↔execute 간
  // "최근 접속" 폴백이 다른 디바이스로 튀는 것을 막는다(서버 M3 회귀 차단).
  const selectedBridgeDevice = bridgeDevices.find((d) => d.deviceId === agentLocalDeviceId)
    ?? bridgeDevices[bridgeDevices.length - 1] ?? null;
  const bridgeFolder = selectedBridgeDevice?.folderName ?? bridgeData?.data?.folderName ?? "";
  const { data: bridgeFoldersData, isLoading: bridgeFoldersLoading, isError: bridgeFoldersError } = useQuery({
    queryKey: ["local-bridge-folders", selectedBridgeDevice?.deviceId, folderBrowsePath],
    queryFn: () => ApiClient.get<{ data: { folders: { rel: string; name: string }[]; truncated: boolean } }>(
      `/api/local-bridge/folders?deviceId=${encodeURIComponent(selectedBridgeDevice?.deviceId ?? "")}${folderBrowsePath ? `&path=${encodeURIComponent(folderBrowsePath)}` : ""}`,
    ),
    enabled: agentTaskMode && agentLocalExecutor && folderPickerOpen && !!selectedBridgeDevice,
    staleTime: 10_000,
    retry: false, // 구 디바이스(kind 미지원)는 재시도 무의미 — 즉시 미지원 안내
  });
  // 검색어 없으면("/") add-on 이 묶음 정렬(전체), 있으면 평면 검색 목록
  const slashGrouped = slashDebounced.trim() === "";
  const rawSlashItems: unknown[] = slashCandidate ? slashItemsData ?? [] : [];
  const slashItems: readonly unknown[] = slashGrouped && slashExt?.arrangeGrouped
    ? slashExt.arrangeGrouped(rawSlashItems)
    : rawSlashItems;
  // 메뉴 표시: 후보 상태이며 로딩 중이거나 결과가 있을 때
  const slashMenuOpen = slashCandidate && (slashLoading || slashItems.length > 0);
  // 키보드 순회 길이: 항목 + "전체 보기" 1
  const slashNavCount = slashItems.length + 1;
  const slashViewAllIndex = slashItems.length;

  // 검색 결과가 바뀌면 활성 인덱스 초기화
  useEffect(() => {
    setSlashActiveIndex(0);
  }, [slashDebounced, slashItemsData]);

  // "전체 보기" → add-on 이 정한 화면으로 이동하고 메뉴 닫기
  const goToSlashViewAll = () => {
    setSlashDismissed(true);
    if (slashExt) router.push(slashExt.viewAllHref);
  };

  // 외부 클릭 시 닫기
  useEffect(() => {
    if (!slashMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setSlashDismissed(true);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [slashMenuOpen]);

  // 항목 선택 → add-on 이 준 텍스트로 채우고 포커스 유지 (이후 메시지 이어쓰기)
  const selectSlashItem = (item: unknown) => {
    if (!slashExt) return;
    setText(slashExt.insertText(item));
    setSlashActiveIndex(0);
    const ta = taRef.current;
    if (ta) {
      ta.focus();
      ta.style.height = "auto";
      ta.style.height = Math.min(ta.scrollHeight, 200) + "px";
    }
  };

  // 기본 모델 — 서버 판정(defaultModelSelection.effective)만 store 에 적용한다. 저장한 모델의 키가 꺼지면
  // 서버가 'default'(자동)로 내리고, 다시 켜면 저장한 모델로 돌려준다. 종전의 "목록에 없으면 구체 로컬 모델로
  // 바꾸기" 는 조용한 교체·화면마다 다른 값·새로 고침 순서 경쟁을 만들어 지웠다(2026-11-18).
  // ⚠️ 적용은 **인증 확정 + 로그인 사용자의 목록**일 때만 — 게스트/미확정 목록으로 저장된 선택을 덮지 않는다(2026-09-08).
  useDefaultModelSync(modelsData, authResolved && !!currentUserId);
  const fallbackStatus = modelsData?.defaultModelSelection?.status;

  // 재생성 요청(MessageList) 처리 — 소켓은 이 컴포넌트만 보유하므로 여기서 히스토리를
  // fromIndex 이전으로 되돌린 뒤 원 질문을 재전송한다(사용자 말풍선은 sendChat 이 다시 추가).
  // 전송 실패(소켓 닫힘 등) 시 되감은 대화를 원복해 질문·답변 쌍이 증발하지 않게 한다
  // (sendChat 이 남긴 disconnected notice 는 유지).
  const resendRequest = useAppStore((s) => s.resendRequest);
  useEffect(() => {
    if (!resendRequest) return;
    const s = useAppStore.getState();
    s.clearResendRequest();
    if (s.isGenerating) return;
    const snapshot = s.chatHistory;
    s.setChatHistory((prev) => prev.slice(0, resendRequest.fromIndex));
    // model — 오류 안내의 "다른 모델로"(L14)가 고른 모델, 이번 한 번만(저장한 기본 모델은 그대로)
    if (!sendChat(resendRequest.content, resendRequest.images, undefined, undefined, { failIfDisconnected: true, model: resendRequest.model })) {
      useAppStore
        .getState()
        .setChatHistory((prev) => [...snapshot, ...prev.slice(resendRequest.fromIndex)]);
    }
  }, [resendRequest, sendChat]);

  // "채팅으로 다시 보내기"(자동 위임 작업 카드) — 소켓은 이 컴포넌트만 가지므로 여기서 처리한다(lib/agent-task-chat-reroute).
  // sendChat 으로 바로 보내 아래 submit() 의 자동 위임 판정을 거치지 않고, 이 턴의 위임 도구를 꺼 서버의 위임 확정(파일 제작 요청)도
  // 막는다 — 같은 문장이 다시 위임되지 않는다.
  // 카드(와 버튼)가 사라지므로 보냈으면 포커스를 입력창으로 옮긴다.
  const chatReroute = useAppStore((s) => s.chatReroute);
  useEffect(() => {
    if (chatReroute?.phase !== "requested") return;
    void rerouteTaskToChat(chatReroute.taskId, (message, rerouteImages, rerouteFiles) => {
      const s = useAppStore.getState();
      return sendChat(message, rerouteImages, rerouteFiles, s.activeChatMode ? undefined : s.contextRefs, { failIfDisconnected: true, noDelegation: true });
    }).then((outcome) => {
      if (outcome === "sent") taRef.current?.focus();
    });
  }, [chatReroute, sendChat]);

  const followupQueue = useAppStore((s) => s.followupQueue);
  const removeFollowup = useAppStore((s) => s.removeFollowup);
  // 답변 중에 보낸 텍스트 메시지는 대기열에 넣는다 — 답변이 끝나면 순서대로 나간다(lib/followup-queue).
  const queueable = canQueueFollowup({ isGenerating, text, hasAttachments: files.length > 0 || images.length > 0, agentTaskMode });
  const queueFull = followupQueue.length >= FOLLOWUP_QUEUE_MAX;

  const submit = () => {
    dictation.cancel(); // 보낸 뒤 늦게 온 받아쓰기 결과가 빈 입력창에 들어가지 않게
    if (queueable) {
      if (!useAppStore.getState().enqueueFollowup(text)) return; // 가득 참 — 입력은 그대로 둔다
      setText("");
      if (taRef.current) taRef.current.style.height = "auto";
      return;
    }
    if ((!text.trim() && files.length === 0 && images.length === 0) || isGenerating) return;
    if (agentTaskMode) {
      // 에이전트 토글 ON — 메시지를 목표로 자율 에이전트 작업 실행 (REST).
      // 파일 첨부는 작업 workspace 로, 이미지는 vision 채널로 전달.
      void startAgentTask(
        text.trim(),
        files.length ? files : undefined,
        images.length ? images.map((i) => i.dataUrl) : undefined,
        agentApprovalMode,
        agentLocalExecutor || undefined,
        agentLocalExecutor ? (selectedBridgeDevice?.deviceId ?? null) : null,
        agentLocalExecutor ? agentLocalFolderRel : null,
        agentThinkingLevel,
        undefined,
        longRunningDefaults ? agentLongRunning : undefined,
      );
      // 장기 실행은 작업 하나에만 — 보내면 끈다(다른 에이전트 옵션은 보낸 뒤에도 그대로 남는다).
      if (agentLongRunning) setAgentLongRunning(false);
    } else if (
      !activeChatMode &&
      files.length > 0 && detectFileTaskIntent(text, files.map((f) => f.name)) && !detectPresentationChatIntent(text)
    ) {
      // 이미지만 붙인 제작 요청("이 악보로 pptx 파일 만들어줘")은 여기서 정하지 않고 채팅으로 보낸다 — 서버가 로그인·샌드박스·아티팩트
      // 의도까지 보고 맡긴다(services/chat-service/confirmed-delegation). 맡기지 못하는 턴은 채팅이 이미지를 보고 답한다.
      // 발표자료 제작 요청은 위임하지 않고 채팅 유지 — presentation-designer 스킬
      // (open-design 디자인 워크플로우)이 채팅 경로에 배선되어 있다. 단 명시적 pptx
      // 파일 요청은 detectPresentationChatIntent 가 false 라 기존대로 위임된다.
      // 자동 위임(Option B) — 파일 첨부 + 가공/편집/생성/정밀분석 의도면, 스트리밍 채팅 대신
      // 에이전트 작업으로 매끄럽게 위임한다. 샌드박스가 원본 파일을 python
      // (openpyxl/python-docx/reportlab 등)으로 처리 → 진행·결과·생성파일 다운로드는
      // 인라인 AgentTaskCard 가 그대로 렌더(별도 모드 전환 없음). 순수 읽기/요약은 채팅 유지.
      // 승인정책: 작성창 "승인:"을 직접 골랐으면 그 값(수동이면 all), 고른 적 없으면 매끄러움 우선으로 high-risk
      // (파일 읽기/쓰기는 자동, bash/python/파일삭제만 1회 승인) — lib/auto-delegation-approval.
      // 카드에 위임 까닭과 "채팅으로 다시 보내기" 를 그린다(같은 첨부로 채팅에 다시 보낸다).
      void delegateAgentTask(
        "file",
        text.trim(),
        autoDelegationApprovalPolicy(agentApprovalMode, agentApprovalModeChosen),
        files.length ? files : undefined,
        images.length ? images.map((i) => i.dataUrl) : undefined,
      );
    } else if (
      !activeChatMode &&
      files.length === 0 && images.length === 0 && detectReportTaskIntent(text)
    ) {
      // 조사형 보고서 자동 위임(P1 Phase 2) — "X를 조사해서 보고서로" 류 self-contained
      // 요청은 채팅(도구 5턴 예산) 대신 에이전트 작업으로. 백엔드가 goal 의 보고서 의도를
      // 감지해 reportdata 계약 주입 → 완료 시 고정 템플릿 아티팩트가 칩으로 인라인 도착.
      // 승인정책은 Option B 와 동일(고른 값, 고른 적 없으면 high-risk — web_search 등 조사 도구는 자동).
      // 카드에 위임 까닭과 "채팅으로 다시 보내기" 를 그린다 — 문구만 보고 바꾼 경로라 사용자가 되돌릴 수 있게.
      void delegateAgentTask("report", text.trim(), autoDelegationApprovalPolicy(agentApprovalMode, agentApprovalModeChosen));
    } else {
      // add-on 컨텍스트 참조 — 접두 주입은 백엔드(그 add-on 의 채팅 통합)가 한다.
      // 가로채기 모드(토론/딥리서치)는 도구를 우회하므로 미전송 — 칩은 흐림 표시로 안내.
      const contextApplies = !activeChatMode;
      const submitted = { text: text.trim(), files, images };
      const accepted = sendChat(
        submitted.text,
        images.length ? images.map((i) => i.dataUrl) : undefined,
        files.length ? files : undefined,
        contextApplies ? contextRefs : undefined,
        { onUnsent: () => restoreUnsent(submitted) },
      );
      // 보내지 못했으면(끊긴 답변의 이어받기를 기다리는 중 등 — sendChat 이 안내를 붙인다) 입력·첨부를 그대로 둔다
      if (!accepted) return;
    }
    setText("");
    setFiles([]);
    setImages([]);
    if (taRef.current) taRef.current.style.height = "auto";
  };

  // 빠른 시작 카드(message-list)에서 설정한 draft 를 textarea 에 prefill 후 소비.
  useEffect(() => {
    if (!inputDraft) return;
    setText(inputDraft);
    setInputDraft("");
    const ta = taRef.current;
    if (ta) {
      ta.focus();
      ta.style.height = "auto";
      ta.style.height = Math.min(ta.scrollHeight, 200) + "px";
    }
  }, [inputDraft, setInputDraft]);

  // 모드 메뉴: Escape 로 닫기(포커스가 메뉴 밖에 있을 때 — 안에서는 메뉴가 닫고 트리거로 돌려준다)
  useEffect(() => {
    if (!modeMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setModeMenuOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [modeMenuOpen]);

  // 모드 메뉴: 바깥 pointerdown 으로 닫기. 투명 막을 깔면 전송·승인 첫 클릭을 막이 삼킨다 —
  // 막 없이 눌린 대상은 그대로 동작한다. '모드' 버튼은 빼야 pointerdown 닫힘 뒤 click 이 다시 열지 않는다.
  useEffect(() => {
    if (!modeMenuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (isOutside(e.target as Node, [modeMenuRef.current, modeButtonRef.current])) setModeMenuOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [modeMenuOpen]);

  // 토글 = Base 토글 + 켜진 add-on 의 채팅 모드(chatMode 확장점). 모드는 가로채기(intercept) — 백엔드가 전용 파이프라인을 타며
  // 일반 도구·아티팩트를 무시한다(앰버 신호). 자리는 order 로 정하고, 메뉴에서는 가로채기 모드를 따로 묶는다.
  const TOGGLES: ModeToggle[] = [
    { key: "thinkingEnabled", on: thinkingEnabled, icon: Brain, label: t("toggle.thinking"), description: t("modeHint.thinking"), order: 20, intercept: false, flip: () => toggle("thinkingEnabled") },
    { key: "agentTaskMode", on: agentTaskMode, icon: Sparkles, label: t("toggle.agent"), description: t("modeHint.agent"), order: 50, intercept: false, flip: () => toggle("agentTaskMode") },
    ...modeAddons.map((addon) => ({
      key: `mode:${addon.id}`,
      on: activeChatMode === addon.id,
      icon: addon.chatMode!.Icon,
      label: t(addon.chatMode!.labelKey),
      description: addon.chatMode!.descriptionKey ? t(addon.chatMode!.descriptionKey) : undefined,
      order: addon.chatMode!.toggleOrder,
      intercept: true,
      flip: () => toggleChatMode(addon.id),
    })),
  ].sort((x, y) => x.order - y.order);

  // 승인 3모드 세그먼트 — all=Manual, high-risk=Auto, none=Skip (에이전트 작업 위임 시 노출).
  const APPROVAL_MODES = [
    { v: "all" as const, label: t("approvalMode.manual"), hint: t("approvalMode.manualHint") },
    { v: "high-risk" as const, label: t("approvalMode.auto"), hint: t("approvalMode.autoHint") },
    { v: "none" as const, label: t("approvalMode.skip"), hint: t("approvalMode.skipHint") },
  ];
  const THINKING_MODES = [
    { v: "off" as const, label: t("thinkingMode.off"), hint: t("thinkingMode.offHint") },
    { v: "low" as const, label: t("thinkingMode.low"), hint: t("thinkingMode.levelHint") },
    { v: "medium" as const, label: t("thinkingMode.medium"), hint: t("thinkingMode.levelHint") },
    { v: "high" as const, label: t("thinkingMode.high"), hint: t("thinkingMode.highHint") },
  ];
  // 채팅 추론 강도 — Thinking 을 켰을 때만. 모델마다 받는 값이 달라(qwen3.8 은 high 거절) 정규화는 서버가 담당한다.
  const THINKING_LEVELS = THINKING_MODES.filter((m) => m.v !== "off").map((m) => ({ v: m.v, label: m.label }));
  const STYLE_OPTIONS = CHAT_STYLES.map((v) => ({ v, label: tSettings(`responseStyles.${v}`) }));
  // 켠 모드 · 기본이 아닌 응답 스타일 — 좁은 폭에서 칩 대신 모드 단추가 알린다(L18)
  const modesOn = [
    ...TOGGLES.filter((m) => m.on).map((m) => m.label),
    ...(style !== "default" ? [tSettings(`responseStyles.${style}`)] : []),
  ];
  const modesOnText = modesOn.length > 0 ? t("modesOn", { modes: modesOn.join(", ") }) : "";

  // 가로채기(bypass) 모드: 켜지면 백엔드가 전용 파이프라인을 타며 일반 도구·아티팩트를 무시.
  // (2026-08-27: 웹·이미지·아티팩트·구조화 답변 토글은 제거 — 모델이 질의에 따라 자동으로
  //  web_search·generate_image·<artifact>·구조 가드를 쓰므로 수동 토글이 이중이었다.)
  const interceptActive = TOGGLES.some((m) => m.on && m.intercept);

  // 외부 provider 모델 판별 — 모델 목록의 provider 필드가 SoT('local-llm' 이 로컬).
  // 목록 미로드 시 fullId prefix('provider:model', local-llm 제외)로 폴백 판별.
  const selectedModelIsExternal = (() => {
    if (!selectedModel || selectedModel === "default") return false;
    const entry = modelsData?.models.find((m) => m.modelId === selectedModel);
    if (entry) return entry.provider !== "local-llm";
    return selectedModel.includes(":") && !selectedModel.startsWith("local-llm:");
  })();
  // 토론·딥 리서치도 선택한 외부 모델로 실행된다(백엔드 mode-external-client). 지정 모델로
  // 돈다는 사실만 안내한다 — 로컬 강제 아님.
  const externalModeNotice = selectedModelIsExternal && !!activeChatMode;

  // 사용 중인 LLM 모델 — '자동' 이면 서버 기본모델명을 병기해 실제 사용 모델을 노출한다.
  const isAutoModel = selectedModel === "default" || !selectedModel;
  const modelName = (() => {
    const nameOf = (fullId: string) =>
      modelsData?.models.find((m) => m.modelId === fullId)?.name ??
      fullId.split(":").slice(1).join(":");
    if (isAutoModel) {
      return modelsData?.defaultModel ? `${t("modelAuto")} · ${nameOf(modelsData.defaultModel)}` : t("modelAuto");
    }
    return nameOf(selectedModel);
  })();
  const modelFallback = !isGuest && isFallbackStatus(fallbackStatus);
  const modelTitle = modelFallback
    ? tSettings(`defaultModel.status.${fallbackStatus}`)
    : isAutoModel
      ? (modelsData?.defaultModel ?? t("modelAuto"))
      : selectedModel;
  const localFolderLabel = agentLocalFolderRel ? `${bridgeFolder}/${agentLocalFolderRel}` : bridgeFolder;
  const openFolderPicker = () => {
    setFolderBrowsePath("");
    setFolderPickerOpen(true);
  };
  const canSend = !!text.trim() || files.length > 0 || images.length > 0;
  const chipClass = "inline-flex h-8 shrink-0 items-center gap-1 rounded-full px-2.5 text-[13px] font-medium transition pointer-coarse:h-11";
  const roundButtonClass = "grid h-9 w-9 shrink-0 place-items-center rounded-full transition pointer-coarse:h-11 pointer-coarse:w-11";
  // 보내기 · 중단 · 대기열 — 시안 .x-send 34(sm 부터. 좁은 폭은 종전 36, 터치 44 — pointer-coarse 규칙이 뒤에 와서 이긴다)
  const sendSizeClass = "sm:h-[34px] sm:w-[34px]";

  // 메뉴 안 조절 행 — 켠 토글 아래에 붙는다(추론 강도 / 승인 방식·에이전트 추론·로컬 실행)
  const subRows: Record<string, ReactNode> = {
    thinkingEnabled: (
      <ModeSegmented label={t("thinkingLevel.title")} options={THINKING_LEVELS} value={thinkingLevel} onChange={setThinkingLevel} />
    ),
    agentTaskMode: (
      <>
        {/* 승인 3모드(Manual/Auto/Skip) — 에이전트 작업 위임 시 이 실행의 도구 승인 정책 선택. */}
        <ModeSegmented label={t("approvalMode.label")} options={APPROVAL_MODES} value={agentApprovalMode} onChange={setAgentApprovalMode} />
        {/* 추론 수준(184) — 이 실행의 주 에이전트 턴 thinking. off 가 기본(종전 동작). */}
        <ModeSegmented label={t("thinkingMode.label")} options={THINKING_MODES} value={agentThinkingLevel} onChange={setAgentThinkingLevel} />
        {/* 장기 실행(188) — 상한에 닿아도 후속 작업으로 이어 간다. 서버가 꺼 두면 숨긴다. */}
        {longRunningDefaults && <LongRunningToggle defaults={longRunningDefaults} on={agentLongRunning} onChange={setAgentLongRunning} />}
        {/* Cowork D2 — 로컬 실행: 데스크톱 앱이 연결한 폴더에서 작업 실행. */}
        <div className="space-y-1">
          <p className="text-xs text-muted">{t("localExec.label")}</p>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <button
              type="button"
              aria-pressed={agentLocalExecutor && bridgeConnected}
              onClick={() => setAgentLocalExecutor(!agentLocalExecutor)}
              disabled={!bridgeConnected}
              className={cn(
                "min-h-8 max-w-full truncate rounded-md border px-2 text-xs pointer-coarse:min-h-11",
                agentLocalExecutor && bridgeConnected
                  ? "border-accent! bg-accent-soft text-accent"
                  : "border-border bg-surface-2 text-fg-2",
                !bridgeConnected && "opacity-50",
              )}
            >
              {!bridgeConnected
                ? t("localExec.disconnected")
                : agentLocalExecutor
                  ? t("localExec.on", { folder: localFolderLabel })
                  : t("localExec.off")}
            </button>
            {!bridgeConnected && (
              <Link href="/desktop-app" className="inline-flex min-h-8 shrink-0 items-center whitespace-nowrap px-1 text-muted underline hover:text-fg">
                {t("localExec.getApp")}
              </Link>
            )}
            {/* 폴더 선택(102): 연결 루트 하위 폴더 탐색·선택 — 메뉴를 닫고 입력창 위 탐색 패널을 연다 */}
            {agentLocalExecutor && bridgeConnected && (
              <button
                type="button"
                onClick={() => { setModeMenuOpen(false); openFolderPicker(); }}
                className="min-h-8 rounded-md border border-border bg-surface-2 px-2 text-xs text-fg-2 pointer-coarse:min-h-11"
              >
                {t("localExec.folderPick")}
              </button>
            )}
            {/* 다중 디바이스(101): 2대 이상 접속 시 대상 디바이스 선택 — 1대면 현행 토글 UX 유지 */}
            {agentLocalExecutor && bridgeConnected && bridgeDevices.length > 1 && (
              <select
                value={selectedBridgeDevice?.deviceId ?? bridgeDevices[bridgeDevices.length - 1]?.deviceId ?? ""}
                onChange={(e) => setAgentLocalDeviceId(e.target.value || null)}
                className="min-h-8 max-w-[220px] truncate rounded-md border border-border bg-surface-2 px-1.5 text-xs text-fg-2"
              >
                {/* 같은 PC 의 폴더별 연결은 묶어 보여 준다 — PC 가 한 대뿐이면 묶음 없이 그대로 */}
                {bridgeHostGroups.length > 1
                  ? bridgeHostGroups.map((g) => (
                      <optgroup key={g.hostId} label={g.name}>
                        {g.devices.map((d) => (
                          <option key={d.deviceId} value={d.deviceId}>{d.folderName || d.label}</option>
                        ))}
                      </optgroup>
                    ))
                  : bridgeDevices.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label}
                      </option>
                    ))}
              </select>
            )}
          </div>
        </div>
      </>
    ),
  };

  return (
    // 폭 — 시안 입력창 760(.x-hero-in · .x-dock-in) + 좌우 16. 아래 여백은 sm 부터 시안 18(.x-dock), 좁은 폭은 종전 16
    <div className="mx-auto w-full max-w-[49.5rem] shrink-0 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:pb-[max(1.125rem,env(safe-area-inset-bottom))]">
      <div
        ref={rootRef}
        data-composer-hero={heroMode || undefined}
        // z-30 — 메뉴가 아래 카드·메시지 위에 뜨도록 쌓임 맥락을 만든다(생성 중 테두리 빛은 이 안의 -z 층)
        className={cn(
          // 그림자 = 떠 있는 입력창(--sh-float, 없으면 테두리 1px + sh-2). 입력 중엔 강조 링 4px, 끌어다 놓을 땐 2px.
          // 생성 중에는 강조 링 대신 도는 그라데이션 테두리만 보인다(시안 .x-comp.glow — 포커스 링과 겹치면 굵은 파란 빛이 된다).
          // ⚠️ Tailwind 가 소스에서 찾을 수 있게 클래스는 글자 그대로 쓴다(문자열 조립 금지)
          "relative z-30 rounded-[var(--r-2xl,24px)] bg-surface transition-shadow [box-shadow:var(--sh-float,0_0_0_1px_var(--border),var(--sh-2))] [[data-theme=dark]_&]:bg-surface-2",
          !isGenerating && "has-[textarea:focus]:[box-shadow:var(--sh-float,0_0_0_1px_var(--border),var(--sh-2)),0_0_0_4px_var(--accent-ring)]",
          dragging && "[box-shadow:var(--sh-float,0_0_0_1px_var(--border),var(--sh-2)),0_0_0_2px_var(--accent)]!",
        )}
        onDragOver={(e) => {
          e.preventDefault();
          if (!dragging) setDragging(true);
        }}
        onDragLeave={(e) => {
          // 자식으로의 dragleave 무시 — 컴포저 경계를 실제로 벗어날 때만 해제
          if (e.currentTarget.contains(e.relatedTarget as Node)) return;
          setDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void addFiles(e.dataTransfer.files);
        }}
      >
        {/* 생성 중에만 테두리를 도는 빛 — 큰 원뿔 그라데이션을 transform 으로만 돌려(합성 단계) 매 프레임 다시 그리지 않는다.
            덮개(bg-surface)가 1.5px 테두리만 남긴다. reduced-motion 이면 전역 규칙이 회전을 멈춘다.
            색은 시안 .x-comp.glow — 로고 파랑 → 초록 → 강조색으로 한 바퀴 이어지는 고리(빈 구간 없음), 불투명도 .9 */}
        {isGenerating && (
          <span aria-hidden data-composer-glow className="pointer-events-none absolute -inset-[1.5px] -z-10 overflow-hidden rounded-[calc(var(--r-2xl,24px)+1.5px)] opacity-90">
            <span className="absolute left-1/2 top-1/2 aspect-square w-[max(150%,40rem)] -translate-x-1/2 -translate-y-1/2 animate-[spin_4s_linear_infinite] bg-[conic-gradient(var(--mk-blue-a),var(--mk-green-a),var(--accent),var(--mk-blue-a))]" />
            <span className="absolute inset-[1.5px] rounded-[var(--r-2xl,24px)] bg-surface [[data-theme=dark]_&]:bg-surface-2" />
          </span>
        )}
        {dragging && (
          <div className="pointer-events-none absolute inset-0 z-50 grid place-items-center rounded-[inherit] border-2 border-dashed border-accent bg-surface/85 backdrop-blur-sm">
            <div className="flex items-center gap-2 text-sm font-medium text-accent">
              <Paperclip className="h-4 w-4" />
              {t("dropToAttach")}
            </div>
          </div>
        )}
        {modeMenuOpen && (
          <ModeMenu
            id={modeMenuId}
            heading={t("modeHeading")}
            interceptHeading={t("interceptHeading")}
            toggles={TOGGLES}
            subRows={subRows}
            openBelow={heroMode}
            panelRef={modeMenuRef}
            triggerRef={modeButtonRef}
            onClose={() => setModeMenuOpen(false)}
            footer={
              <>
                <div className="mx-2 my-1 border-t border-border" aria-hidden />
                <div className="px-2.5 pb-1.5 pt-1">
                  <ModeSegmented label={t("responseStyle")} options={STYLE_OPTIONS} value={style} onChange={setStyle} />
                </div>
                {/* add-on 컨텍스트 선택 — 토글이 아닌 선택기(2단): 메뉴를 닫고 picker 팝오버를 연다.
                    고른 참조는 아래 줄의 컨텍스트 칩으로 표시·해제. */}
                {contextAddons.length > 0 && <div className="mx-2 my-1 border-t border-border" aria-hidden />}
                {contextAddons.map((addon) => {
                  const ext = addon.composerContext!;
                  const selected = contextRefs[addon.id];
                  return (
                    <button
                      key={addon.id}
                      type="button"
                      onClick={() => {
                        setModeMenuOpen(false);
                        setOpenContextPicker(addon.id);
                      }}
                      className={cn(
                        "flex min-h-11 w-full items-center gap-3 rounded-lg px-2.5 text-sm transition",
                        selected ? "text-accent" : "text-fg-2 hover:bg-surface-2",
                      )}
                    >
                      <ext.Icon className="h-[18px] w-[18px] shrink-0" />
                      <span className="flex-1 truncate text-left">
                        {t(ext.labelKey)}
                        {selected && <span className="ml-1.5 text-xs text-muted">{selected.title}</span>}
                      </span>
                      {selected && <Check className="h-4 w-4 shrink-0 text-accent" />}
                    </button>
                  );
                })}
              </>
            }
          />
        )}

        {/* 외부 모델 + 토론/딥리서치 조합 안내 — 이 모드는 선택한 외부 모델로 실행됨. */}
        {externalModeNotice && (
          <p className="px-[1.125rem] pt-3 text-[11px] text-muted">
            {t("externalModeNotice")}
          </p>
        )}

        {/* 폴더 선택(102) 탐색 패널 — 디바이스가 folders 로 열거해 보고한 하위 폴더만 표시 */}
        {agentTaskMode && agentLocalExecutor && bridgeConnected && folderPickerOpen && (
          <div className="mx-3 mt-3 rounded-lg border border-border bg-surface-2 p-2 text-xs">
            <div className="flex items-center gap-2 pb-1">
              <span className="min-w-0 flex-1 truncate text-muted">{bridgeFolder}/{folderBrowsePath}</span>
              {folderBrowsePath && (
                <button
                  type="button"
                  onClick={() => setFolderBrowsePath(folderBrowsePath.split("/").slice(0, -1).join("/"))}
                  className="shrink-0 rounded border border-border px-1.5 py-0.5 text-fg-2"
                >
                  {t("localExec.folderUp")}
                </button>
              )}
              <button
                type="button"
                onClick={() => { setAgentLocalFolderRel(folderBrowsePath || null); setFolderPickerOpen(false); }}
                className="shrink-0 rounded border border-accent! bg-accent-soft px-1.5 py-0.5 text-accent"
              >
                {t("localExec.folderSelectHere")}
              </button>
            </div>
            {bridgeFoldersError ? (
              <p className="text-muted">{t("localExec.folderUnsupported")}</p>
            ) : bridgeFoldersLoading ? (
              <p className="text-muted">…</p>
            ) : (bridgeFoldersData?.data?.folders?.length ?? 0) === 0 ? (
              <p className="text-muted">{t("localExec.folderEmpty")}</p>
            ) : (
              <div className="flex max-h-40 flex-wrap gap-1 overflow-y-auto">
                {bridgeFoldersData?.data?.folders?.map((f) => (
                  <button
                    key={f.rel}
                    type="button"
                    onClick={() => setFolderBrowsePath(f.rel)}
                    className="rounded border border-border px-1.5 py-0.5 text-fg-2 hover:bg-surface-3"
                  >
                    {f.name}/
                  </button>
                ))}
                {bridgeFoldersData?.data?.truncated && <span className="text-muted">{t("localExec.folderTruncated")}</span>}
              </div>
            )}
          </div>
        )}

        {/* 후속 메시지 대기열 — 답변이 끝나면 위에서부터 하나씩 보낸다 */}
        {followupQueue.length > 0 && (
          <div className="px-3 pt-3">
            <p className="mb-1 text-[11px] text-muted">
              {isGenerating ? t("followupQueue.hint") : t("followupQueue.paused")}
            </p>
            <ul className="space-y-1">
              {followupQueue.map((q, i) => (
                <li key={q.id} className="flex items-center gap-2 rounded-md border border-border bg-surface-2 px-2 py-1 text-xs text-fg-2">
                  <span className="shrink-0 font-mono text-[10px] text-muted">{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate" title={q.text}>{q.text}</span>
                  <button
                    type="button"
                    onClick={() => removeFollowup(q.id)}
                    aria-label={t("followupQueue.remove")}
                    title={t("followupQueue.remove")}
                    className="grid h-5 w-5 shrink-0 place-items-center rounded text-muted transition hover:bg-surface-3 hover:text-fg"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* 첨부 줄 — 그림 썸네일 + 파일 카드(시안 .x-attach · .x-file). 보내는 내용 · 지우기는 여기 상태가 쥔다 */}
        <ComposerAttachments images={images} files={files} onRemoveImage={removeImage} onRemoveFile={removeFile} />

        {slashMenuOpen && slashExt && (
          <slashExt.View
            items={slashItems}
            grouped={slashGrouped}
            activeIndex={slashActiveIndex}
            loading={slashLoading}
            onSelect={selectSlashItem}
            onHover={setSlashActiveIndex}
            onViewAll={goToSlashViewAll}
          />
        )}

        <textarea
          ref={taRef}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            // 사용자가 다시 입력하면 Esc/외부클릭으로 닫았던 메뉴 후보를 재활성화
            if (slashDismissed) setSlashDismissed(false);
            e.target.style.height = "auto";
            e.target.style.height = Math.min(e.target.scrollHeight, 200) + "px";
          }}
          onPaste={(e) => {
            // 클립보드에 파일이 있으면(스크린샷 캡처·Finder 파일 복사) 드롭과 동일하게
            // addFiles 로 첨부한다. preventDefault 로 파일명 텍스트가 입력창에 붙는 것을
            // 막고, 파일이 없는 일반 텍스트 붙여넣기는 기본 동작 그대로 둔다.
            if (e.clipboardData?.files?.length) {
              e.preventDefault();
              void addFiles(e.clipboardData.files);
            }
          }}
          onKeyDown={(e) => {
            // 한글 등 IME 조합 중 Enter 는 조합 확정 이벤트가 keydown 을 한 번 더 발생시켜
            // 제출이 2회 실행된다(조합 중이던 음절만 담긴 유령 메시지/작업 생성 실측).
            // keyCode 229 는 isComposing 이 false 로 오는 WebKit 조합 커밋 케이스 보강.
            if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) return;
            // 슬래시 메뉴가 열려 있으면 네비게이션/선택 우선 처리.
            // 활성 인덱스는 항목(0..n-1) + "전체 보기"(n) 를 순회.
            if (slashMenuOpen) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSlashActiveIndex((i) => (i + 1) % slashNavCount);
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setSlashActiveIndex((i) => (i - 1 + slashNavCount) % slashNavCount);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setSlashDismissed(true);
                return;
              }
              if (e.key === "Enter" && !e.shiftKey) {
                // "전체 보기" 활성 → 그 화면으로 이동
                if (slashActiveIndex === slashViewAllIndex) {
                  e.preventDefault();
                  goToSlashViewAll();
                  return;
                }
                // 항목 활성 → 선택. 없으면 아래 submit 으로 fall-through
                if (slashActiveIndex < slashItems.length) {
                  e.preventDefault();
                  selectSlashItem(slashItems[slashActiveIndex]);
                  return;
                }
              }
            }
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          rows={1}
          placeholder={t("placeholder")}
          // sm 부터 시안 .x-comp .ta — 15.5/1.6, 글자 위 16(입력창 14 + 2) · 아래 10 · 좌 18 · 우 14. 빈 화면은 시안 최소 높이(14 + 52).
          // 좁은 폭은 종전 그대로(모바일 시안 값은 따로다. 767px 이하는 전역 규칙이 16px 로 둔다)
          // 자리표시자는 한 줄 — 320 처럼 시안(390)보다 좁으면 둘째 줄 윗부분이 한 줄 높이 입력칸 아래로 비치던 것을 줄임표(WebKit)·잘림(Chromium)으로
          className={cn(
            "block w-full resize-none bg-transparent px-[1.125rem] pt-3.5 text-[15px] leading-relaxed text-fg outline-none placeholder:text-muted placeholder:overflow-hidden placeholder:text-ellipsis placeholder:whitespace-nowrap",
            "sm:pb-2.5 sm:pl-[18px] sm:pr-3.5 sm:pt-4 sm:text-[15.5px] sm:leading-[1.6]",
            heroMode && "min-h-[3.25rem] sm:min-h-[4.125rem]",
          )}
        />

        {/* 하단: 첨부(+) · 모드 · 켠 모드 칩 … 모델 칩 · 대기열 · 전송
            좁은 폭(<sm)에서는 한 줄을 지킨다 — 시안 v2 모바일 컴포저처럼 '모드'는 아이콘만, 켠 모드 칩은 아이콘+× 만,
            모델 칩은 숨긴다. 그래도 넘치는 칩은 칩 영역만 가로로 밀린다(+·모드·전송은 늘 보인다). 줄바꿈은 sm 부터(종전 그대로).
            (iOS 신고 2026-12-12: 기본으로 켜진 Thinking 칩이 둘째 줄로 접혀 입력창이 한 줄만큼 두꺼웠다) */}
        {/* sm 부터 시안 .x-comp-row — 입력창 안쪽 여백(좌 18 · 우 14 · 아래 10)에 맞추고, 위 여백은 글자 칸의 아래 10 이 맡는다 */}
        <div className="flex items-end gap-1.5 px-2.5 pb-2.5 pt-1.5 sm:pl-[18px] sm:pr-3.5 sm:pt-0">
          <div className="flex min-w-0 flex-1 items-center gap-1 sm:flex-wrap">
            {/* 파일 첨부 */}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                void addFiles(e.target.files);
                e.target.value = ""; // 같은 파일 재선택 허용
              }}
            />
            <div ref={plusMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setPlusMenuOpen((v) => !v)}
                className={cn(roundButtonClass, "h-8 w-8 text-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40")}
                title={t("plusMenu.label")}
                aria-label={t("plusMenu.label")}
                aria-expanded={plusMenuOpen}
              >
                <Plus className="h-4 w-4" />
              </button>
              {plusMenuOpen && (
                <div
                  className={cn(
                    "absolute bottom-full left-0 z-40 mb-1 w-44 rounded-lg border border-border bg-surface p-1 [box-shadow:var(--sh-pop,var(--sh-3))]",
                    heroMode && "md:bottom-auto md:top-full md:mb-0 md:mt-1",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => { setPlusMenuOpen(false); fileInputRef.current?.click(); }}
                    className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-xs text-fg-2 hover:bg-surface-2"
                    title={t("attachFile")}
                  >
                    <Paperclip className="h-3.5 w-3.5" />
                    {t("plusMenu.file")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPlusMenuOpen(false);
                      if (!agentTaskMode) toggle("agentTaskMode");
                      setAgentLocalExecutor(true);
                      openFolderPicker();
                    }}
                    className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-xs text-fg-2 hover:bg-surface-2"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    {t("plusMenu.folder")}
                  </button>
                </div>
              )}
            </div>

            {/* 모드 — 스위치·설명이 있는 메뉴를 연다(키보드: ↓ 로도 연다) */}
            <button
              ref={modeButtonRef}
              type="button"
              onClick={() => setModeMenuOpen((v) => !v)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" && !modeMenuOpen) {
                  e.preventDefault();
                  setModeMenuOpen(true);
                }
              }}
              aria-expanded={modeMenuOpen}
              aria-haspopup="dialog"
              aria-controls={modeMenuOpen ? modeMenuId : undefined}
              aria-label={t("modeSelect")}
              aria-describedby={modesOnText ? modesOnId : undefined}
              data-modes-on={modesOnText ? "" : undefined}
              className={cn(
                chipClass,
                // 좁은 폭에서는 아이콘만 — 높이와 같은 정사각(터치 44px). 이름은 aria-label 이 맡는다
                "relative gap-1.5 max-sm:w-8 max-sm:justify-center max-sm:px-0 max-sm:pointer-coarse:w-11",
                modeMenuOpen ? "bg-surface-2 text-fg" : "text-fg-2 hover:bg-surface-2 hover:text-fg",
                // 좁은 폭에서는 켠 모드 칩을 숨기고 이 단추가 켜짐을 알린다(시안 v2 모바일 — ＋ · 모드 · 🎤 · 보내기만, L18)
                modesOnText && !modeMenuOpen && "max-sm:bg-accent-soft max-sm:text-accent max-sm:ring-1 max-sm:ring-inset max-sm:ring-accent",
              )}
            >
              <SlidersHorizontal className="h-4 w-4" aria-hidden />
              <span className="max-sm:hidden">{t("toolsButton")}</span>
              {modesOnText && (
                <span id={modesOnId} className="sr-only">
                  {modesOnText}
                </span>
              )}
            </button>

            {contextAddons.map((addon) => {
              const Picker = addon.composerContext!.Picker;
              return (
                <Picker
                  key={addon.id}
                  value={contextRefs[addon.id] ?? null}
                  onChange={(ref) => setContextRef(addon.id, ref)}
                  open={openContextPicker === addon.id}
                  onOpenChange={(open) => setOpenContextPicker(open ? addon.id : null)}
                  suppressed={interceptActive || agentTaskMode}
                />
              );
            })}

            {/* 칩 영역 — 좁은 폭에서는 넘치면 이 안에서만 가로로 밀린다(줄을 늘리지 않는다). sm 부터는 contents 라
                칩이 바깥 줄의 줄바꿈에 그대로 참여한다(종전 배치). +·모드 메뉴가 잘리지 않도록 그 둘은 이 밖에 둔다. */}
            <div data-composer-chips className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] sm:contents">
              {/* 켠 모드 칩 — 누르면 끈다. 가로채기 모드 칩은 앰버색(도구·아티팩트를 무시한다는 신호).
                  좁은 폭에서는 숨긴다(시안 v2 모바일, L18) — 켜짐은 모드 단추의 색과 설명(aria-describedby)이, 끄기는 모드 메뉴의 스위치가 맡는다. */}
              {TOGGLES.filter((m) => m.on).map((m) => (
                <button
                  key={m.key}
                  type="button"
                  onClick={m.flip}
                  title={t("toggleOff", { label: m.label })}
                  data-mode-chip=""
                  className={cn(chipClass, "hover:opacity-80 max-sm:hidden", m.intercept ? "bg-warn-soft text-warn" : "bg-accent-soft text-accent")}
                >
                  <m.icon className="h-3.5 w-3.5" />
                  <span>{m.label}</span>
                  <X className="h-3 w-3 opacity-70" />
                </button>
              ))}
              {/* 기본이 아닌 응답 스타일도 칩으로 보인다 — 누르면 기본으로. 좁은 폭에서는 모드 메뉴의 "응답 스타일"이 맡는다(L18) */}
              {style !== "default" && (
                <button
                  type="button"
                  onClick={() => setStyle("default")}
                  title={t("toggleOff", { label: tSettings(`responseStyles.${style}`) })}
                  data-mode-chip=""
                  className={cn(chipClass, "bg-surface-2 text-fg-2 hover:text-fg max-sm:hidden")}
                >
                  {tSettings(`responseStyles.${style}`)}
                  <X className="h-3 w-3 opacity-70" />
                </button>
              )}
              {/* 로컬 폴더에서 실행 중이면 어디서 도는지 보인다 — 누르면 폴더 탐색 */}
              {agentTaskMode && agentLocalExecutor && bridgeConnected && (
                <button
                  type="button"
                  onClick={() => (folderPickerOpen ? setFolderPickerOpen(false) : openFolderPicker())}
                  title={t("localExec.on", { folder: localFolderLabel })}
                  className={cn(chipClass, "max-w-[12rem] bg-surface-2 font-normal text-fg-2 hover:text-fg")}
                >
                  <FolderOpen className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  <span className="truncate">{localFolderLabel}</span>
                </button>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {/* 모델 칩 — 누르면 모델 팝오버(시안 v2, E7): 고르면 설정의 기본 모델과 같은 길로 저장한다. 저장된 기본 모델의 의미는 바꾸지 않는다
                (store.selectedModel 은 서버 판정만 쓴다 — default-model-sync). 게스트는 기본 모델만 써서 잠금 표시.
                좁은 폭(<sm)에서는 숨긴다 — 시안 v2 모바일 컴포저에 모델 칩이 없다(아래 줄을 한 줄로 지키는 몫). */}
            {isGuest ? (
              <span
                className="hidden h-8 max-w-[13rem] items-center gap-1.5 rounded-full px-2.5 text-[13px] font-medium text-muted sm:inline-flex"
                title={tSettings("guestModelNotice")}
                aria-label={t("modelLabel")}
              >
                <Lock className="h-3 w-3 shrink-0" aria-hidden />
                <span className="truncate">{modelName}</span>
              </span>
            ) : (
              <ModelChipMenu
                modelsData={modelsData}
                current={modelsData?.defaultModelSelection?.saved ?? selectedModel}
                chipName={modelName}
                chipTitle={modelTitle}
                isAuto={isAutoModel}
                // 저장한 기본 모델을 못 써(키 꺼짐 등) 자동으로 답하는 중 — 서버 판정 사유를 경고로 보인다
                fallbackText={modelFallback ? tSettings(`defaultModel.status.${fallbackStatus}`) : null}
                settingsHref={MODEL_SETTINGS_HREF}
                onLeave={() => {
                  draftCarry.current.text = text.trim() ? text : "";
                }}
              />
            )}

            <DictationButton dictation={dictation} />

            {queueable && (
              <button
                type="button"
                onClick={submit}
                disabled={queueFull}
                title={queueFull ? t("followupQueue.full", { max: FOLLOWUP_QUEUE_MAX }) : t("followupQueue.add")}
                aria-label={t("followupQueue.add")}
                className={cn(roundButtonClass, sendSizeClass, "bg-accent-soft text-accent hover:bg-accent hover:text-accent-fg disabled:opacity-40")}
              >
                <ListPlus className="h-4 w-4" />
              </button>
            )}
            {isGenerating ? (
              <button
                type="button"
                onClick={abort}
                aria-label={t("stop")}
                className={cn(roundButtonClass, sendSizeClass, "bg-fg text-surface hover:opacity-85")}
              >
                <Square className="h-3.5 w-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                onClick={submit}
                disabled={!canSend}
                aria-label={t("send")}
                className={cn(
                  roundButtonClass,
                  sendSizeClass,
                  "bg-accent text-accent-fg [box-shadow:var(--hl-top,none)] hover:bg-accent-hover disabled:bg-surface-3 disabled:text-muted disabled:[box-shadow:none]",
                )}
              >
                <ArrowUp className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </div>
      {isGuest && (
        <p className="mt-2 flex items-center justify-center gap-1 text-center text-[11px] text-muted">
          <Lock className="h-3 w-3 shrink-0" aria-hidden />
          {authBusy ? tBusy("note") : tSettings("guestModelNotice")}
        </p>
      )}
      {/* 안내 문구 — 대화 중에만(빈 화면의 가운데 입력창 아래에는 빠른 시작 카드가 온다). 크기는 시안 .x-disc 12/1.45 */}
      {!heroMode && (
        <p className="mt-2 text-center text-xs leading-[1.45] text-muted">
          {t("disclaimer")}
        </p>
      )}
    </div>
  );
}
