"use client";

import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { Switch } from "@astryxdesign/core/Switch";
import {
  Settings,
  Bot,
  Brain,
  Bell,
  ShieldCheck,
  Save,
  Loader2,
  BarChart3,
  ArrowUpRight,
  type LucideIcon,
} from "lucide-react";
import {
  Button,
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  Input,
  NativeSelect,
  PageFrame,
  PageHeader,
  Textarea,
} from "@/components/ui/primitives";
import type { ApiSuccess } from "@openmake/shared-types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { enablePushSubscription, isPushRegistrationRejected, syncExistingPushSubscription } from "@/lib/push-subscribe";
import { ApiClient, ApiError } from "@/lib/api-client";
import { isChatStyle, useAppStore, type ChatStyle } from "@/lib/store";
import { fetchModels } from "@/lib/models-api";
import { isFallbackStatus } from "@/lib/default-model-sync";
import { cn } from "@/lib/utils";
import { LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE, isLocale, toBcp47 } from "@/i18n/config";
import { SETTINGS_SAVED_BAR_LINGER_MS } from "@/lib/constants/ui-limits";
import { ModelPicker } from "@/components/model-picker";
import { MemorySection } from "@/components/settings/memory-section";
import { OrganizationSection } from "@/components/settings/organization-section";
import { ProviderKeysSection } from "@/components/settings/provider-keys-section";
import { ModelAssignmentsSection } from "@/components/settings/model-assignments-section";
import { useEnabledWebAddons } from "@/addons/registry";
import { useErrorText } from "@/lib/error-text";
import { confirmDialog } from "@/lib/confirm-dialog";
import { useDictationSupported } from "@/lib/speech-dictation";

/* ── 탭 정의 ────────────────────────────────────────────── */
/**
 * Base 탭 — 순서 값은 10 단위(일반 10 … 보안 80). 켜진 add-on 의 탭(`settingsTabs`)은 그 사이 값으로 끼운다.
 */
const BASE_TABS: { id: string; labelKey: string; icon: LucideIcon; order: number }[] = [
  { id: "general", labelKey: "tabs.general", icon: Settings, order: 10 },
  { id: "model", labelKey: "tabs.model", icon: Bot, order: 20 },
  { id: "notifications", labelKey: "tabs.notifications", icon: Bell, order: 40 },
  { id: "memory", labelKey: "tabs.memory", icon: Brain, order: 50 },
  { id: "privacy", labelKey: "tabs.privacy", icon: ShieldCheck, order: 70 },
  { id: "security", labelKey: "tabs.security", icon: ShieldCheck, order: 80 },
];


const RESPONSE_STYLES = [
  { value: "concise", labelKey: "responseStyles.concise" },
  { value: "default", labelKey: "responseStyles.default" },
  { value: "verbose", labelKey: "responseStyles.verbose" },
] as const;

type SettingsScope = "model" | "memory" | "privacy";
type Preferences = { defaultModel: string; responseStyle: ChatStyle; saveHistory: boolean; memoryLearning: boolean };
type SavedPreferences = { userId: string; value: Preferences };
type SavedInstructions = { userId: string; value: string };
type SaveFeedback = { saving: boolean; error?: boolean; time?: string };

/** 저장 막대를 쓰는 탭 → 그 탭이 저장하는 범위. 목록에 없는 탭(일반·알림·보안·add-on)은 막대가 없다. */
const TAB_SAVE_SCOPE: Partial<Record<string, SettingsScope>> = {
  model: "model",
  memory: "memory",
  privacy: "privacy",
};

const THEMES = [
  { value: "system", labelKey: "themes.system" },
  { value: "light", labelKey: "themes.light" },
  { value: "dark", labelKey: "themes.dark" },
];

/** NEXT_LOCALE 쿠키 값 (미설정/미지원 값 = "" → 자동 감지). */
function readLocaleCookie(): string {
  const v = document.cookie
    .split("; ")
    .find((c) => c.startsWith(`${LOCALE_COOKIE}=`))
    ?.split("=")[1];
  return isLocale(v) ? v : "";
}
// 쿠키 변경은 changeLanguage → router.refresh() 재렌더로만 발생 — 별도 구독 불필요.
const emptySubscribe = () => () => {};

/** UI 표시 언어. 언어명은 각 언어의 자기 표기(native name)라 번역하지 않고, "자동 감지"만 t 로 치환. */
const LANGUAGES = [
  { value: "", label: "" }, // label 은 렌더 시 t("languageAuto") 로 채움
  { value: "ko", label: "한국어" },
  { value: "en", label: "English" },
  { value: "ja", label: "日本語" },
  { value: "zh", label: "中文(简体)" },
  { value: "de", label: "Deutsch" },
];

const CUSTOM_INSTRUCTIONS_MAX = 4000;

/**
 * 설정 카드의 행 여백 — 시안 v2 .x-field(14 18). 카드 테두리 1px 안쪽이라 17 을 주면 글자가 카드 바깥선에서 18 에 놓인다
 * (CardContent 기본 px-5 는 1 + 20 = 21). 위아래는 행(FieldRow py-3.5)이 갖는다.
 */
const FIELD_CARD_CONTENT = "px-[17px] py-0";

/* ── 공통 폼 프리미티브 ─────────────────────────────────── */
/**
 * 설정 한 줄 = 라벨 · 도움말 · 컨트롤(시안 `.x-field`). 넓은 화면에선 한 줄, 좁은 화면에선 컨트롤이 아래로 간다.
 * `inline` — 짧은 컨트롤(스위치 · 세그먼트 · 단추 하나)은 좁은 화면에서도 라벨 오른쪽 한 줄에 둔다(시안 v2 설정 모바일).
 *   라벨 칸이 10rem 아래로 줄어들 만큼 좁으면(320 의 단추, 390 이하의 세그먼트) 컨트롤이 다음 줄 오른쪽으로 내려간다. 넓은 화면(sm 이상)은 종전과 같다.
 * 줄 사이 경계선은 카드 안에서만 — 마지막 줄 아래엔 없다.
 */
function FieldRow({
  title,
  description,
  inline = false,
  headingLevel = 3,
  children,
}: {
  title: string;
  description?: string;
  inline?: boolean;
  /** 행 제목 단계 — 제목 줄이 없는 카드(대부분)는 쪽의 탭 제목(h2, 화면 낭독기 전용) 바로 아래라 h3, 제목 줄이 있는 카드(비밀번호 변경) 안은 h4 */
  headingLevel?: 3 | 4;
  children: React.ReactNode;
}) {
  const Heading = headingLevel === 4 ? "h4" : "h3";
  return (
    <div
      data-field-row={inline ? "inline" : "stack"}
      className={cn(
        "flex border-b border-border py-3.5 last:border-b-0 sm:flex-row sm:items-center sm:gap-5",
        inline ? "flex-wrap items-center gap-x-5 gap-y-3 sm:flex-nowrap" : "flex-col gap-3",
      )}
    >
      <div className={cn("min-w-0", inline ? "flex-[1_1_10rem]" : "flex-1")}>
        <Heading className="text-sm font-medium text-fg">{title}</Heading>
        {description && <p className="mt-0.5 text-[13px] leading-[1.45] text-muted">{description}</p>}
      </div>
      {/* 폭이 있는 컨트롤(select·입력)은 w-full 로 칸을 채우고, 스위치·세그먼트·버튼은 오른쪽에 붙는다 */}
      <div className={cn("flex shrink-0 flex-col sm:w-full sm:max-w-xs sm:items-end", inline && "ml-auto max-w-full items-end")}>{children}</div>
    </div>
  );
}

/** 개인정보 — 입력창 받아쓰기의 소리가 어디로 가는지(처음 켤 때 안내와 같은 내용)와 이 브라우저의 지원 여부 */
function DictationPrivacyRow() {
  const t = useTranslations("settings.dictation");
  const supported = useDictationSupported();
  return (
    <FieldRow inline title={t("title")} description={t("description")}>
      <span className="text-[13px] text-muted">{supported ? t("supported") : t("unsupported")}</span>
    </FieldRow>
  );
}

type SelectOption = { value: string; label: string };
type SelectGroup = { label: string; options: SelectOption[] };

/** 네이티브 select — 이름은 그 줄의 라벨(label)을 그대로 쓴다 */
function Select({
  label,
  value,
  onChange,
  options,
  groups,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options?: SelectOption[];
  /** 제공 시 <optgroup> 으로 분류 렌더 (provider 별 구분 등). options 보다 우선. */
  groups?: SelectGroup[];
}) {
  return (
    <NativeSelect aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {groups
        ? groups.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </optgroup>
          ))
        : (options ?? []).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
    </NativeSelect>
  );
}

/** 하나 고르기 — Astryx SegmentedControl(role=radiogroup) */
function Segment<T extends string>({
  label,
  value,
  onChange,
  options,
  disabled = false,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: readonly { value: T; label: string }[];
  disabled?: boolean;
}) {
  return (
    <SegmentedControl
      label={label}
      value={value}
      isDisabled={disabled}
      onChange={(next) => {
        const picked = options.find((o) => o.value === next);
        if (picked) onChange(picked.value);
      }}
    >
      {options.map((o) => (
        <SegmentedControlItem key={o.value} value={o.value} label={o.label} />
      ))}
    </SegmentedControl>
  );
}

/* ── 페이지 ─────────────────────────────────────────────── */
export default function SettingsPage() {
  const tSettings = useTranslations("settings");
  const errorText = useErrorText();
  const bcp47 = toBcp47(useLocale());
  // /memory·/api-keys 흡수(2026-07-11): 구 라우트 redirect 가 ?tab= 으로 진입한다.
  const searchParams = useSearchParams();
  const tabParam = searchParams.get("tab");
  const tRoot = useTranslations();
  const enabledAddons = useEnabledWebAddons();
  const addonTabs = useMemo(() => enabledAddons.flatMap((a) => a.settingsTabs ?? []), [enabledAddons]);
  const tabs = useMemo(
    () =>
      [
        ...BASE_TABS.map((t) => ({ id: t.id, label: tSettings(t.labelKey), icon: t.icon, order: t.order })),
        ...addonTabs.map((t) => ({ id: t.id, label: tRoot(t.labelKey), icon: t.Icon, order: t.order })),
      ].sort((a, b) => a.order - b.order),
    [addonTabs, tSettings, tRoot],
  );
  const [tab, setTab] = useState<string>(tabParam ?? "general");
  // 뒤로가기/앞으로가기로 ?tab= 이 바뀌면 상태 동기화 (탭 클릭은 selectTab 이 URL 에 반영)
  useEffect(() => {
    const p = searchParams.get("tab");
    setTab(p ?? "general");
  }, [searchParams]);
  // 모르는 탭(꺼진 add-on 의 탭 포함)은 일반 탭으로 연다
  const activeTab = tabs.some((t) => t.id === tab) ? tab : "general";
  // 오른쪽 칸의 이름 — 카드의 탭 이름 제목 줄을 뺀 대신(시안 v2) 고른 탭 이름을 화면 낭독기 전용 h2 로 둔다(제목 단계 h1 → h2 → h3)
  const panelHeadingId = useId();
  const activeTabLabel = tabs.find((t) => t.id === activeTab)?.label;
  const addonTab = addonTabs.find((t) => t.id === activeTab);

  // 일반 / 모델
  // 기본 모델 편집값은 화면 지역 상태(초기값 = 서버 선호) — store `selectedModel` 은 채팅이 보내는 값이라 저장 전엔
  // 건드리지 않는다. 종전엔 고르기만 해도 채팅 모델이 바뀌고 localStorage 에 남았다(2026-11-18 D2).
  // 채팅 반영은 저장 뒤 `["models"]` 재조회 → 서버 판정 → 컴포저(lib/default-model-sync)가 한다.
  const [draftModel, setDraftModel] = useState("default");
  const queryClient = useQueryClient();
  // 계정 기본값의 편집은 채팅의 빠른 설정에 영향을 주지 않는다.
  const [responseStyle, setResponseStyle] = useState<ChatStyle>("default");
  const setPrivacyPrefs = useAppStore((s) => s.setPrivacyPrefs);
  // 게스트(비로그인)는 기본 모델만 사용 가능 — 외부 provider(Ollama/OpenRouter)는 가입 이용자 전용.
  const isGuest = !useAppStore((s) => s.auth.currentUser);
  const currentUserIdForModels = useAppStore((s) => s.auth.currentUser?.id ?? null);
  const { data: modelsData } = useQuery({
    queryKey: ["models", "chat", currentUserIdForModels ?? "guest"],
    queryFn: () => fetchModels({ chatOnly: true }),
    staleTime: 60_000,
  });
  // 기본 모델은 2단계 선택(provider → model)으로 노출 — components/model-picker.tsx 공용
  const allModels = modelsData?.models ?? [];
  const selection = modelsData?.defaultModelSelection ?? null;
  const externalModels = allModels.filter((m) => m.provider !== "local-llm");
  // UI 표시 언어 — NEXT_LOCALE 쿠키가 SoT (i18n/request.ts 가 서버 렌더 시 읽음).
  // 로컬 state 중복 없이 쿠키를 직접 구독: 서버 스냅샷 "" → hydration 후 클라 값으로 갱신.
  const language = useSyncExternalStore(
    emptySubscribe,
    readLocaleCookie,
    () => "",
  );
  const [customInstructions, setCustomInstructions] = useState("");
  const router = useRouter();

  const changeLanguage = (v: string) => {
    if (isLocale(v)) {
      document.cookie = `${LOCALE_COOKIE}=${v}; path=/; max-age=${LOCALE_COOKIE_MAX_AGE}; samesite=lax`;
    } else {
      // "자동 감지" — 쿠키 제거 → Accept-Language 협상으로 복귀
      document.cookie = `${LOCALE_COOKIE}=; path=/; max-age=0`;
    }
    router.refresh(); // 재렌더 → useSyncExternalStore 가 쿠키를 다시 읽음
  };

  // 인터페이스 — 테마는 next-themes 가 SoT(상단 토글과 같은 저장소). preferences.theme 은
  // 저장만 되고 어디서도 읽지 않던 죽은 값이라 더 쓰지 않는다.
  const { theme: themeValue, setTheme } = useTheme();
  const theme = themeValue ?? "system";

  // 알림 (이메일 알림 토글은 제거 — preferences.emailAlerts 는 저장만 되고 발송 로직이 읽지 않았다)
  const [pushAlerts, setPushAlerts] = useState(false);
  const [pushSupported, setPushSupported] = useState<boolean | null>(null);
  const [pushSwReady, setPushSwReady] = useState(false);
  const [pushLoading, setPushLoading] = useState(false);
  // 푸시 토글 실패 시 서버 오류 원문(빈 문자열이면 원문 없이 안내 문구만)
  const [pushError, setPushError] = useState<string | null>(null);
  // 토글 처리 재진입 차단 / 사용자가 토글을 조작했으면 늦게 도착한 초기 재등록 결과는 버린다
  const pushBusyRef = useRef(false);
  const pushUserActedRef = useRef(false);

  // 개인정보
  const [saveHistory, setSaveHistory] = useState(true);
  const [memoryLearning, setMemoryLearning] = useState(true);

  // 보안 — 비밀번호 변경
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [pwSaving, setPwSaving] = useState(false);
  const [pwMessage, setPwMessage] = useState<{ text: string; ok: boolean } | null>(null);

  const [savedPreferences, setSavedPreferences] = useState<SavedPreferences | null>(null);
  const [savedInstructions, setSavedInstructions] = useState<SavedInstructions | null>(null);
  const [preferencesError, setPreferencesError] = useState(false);
  const [instructionsError, setInstructionsError] = useState(false);
  const [feedback, setFeedback] = useState<Partial<Record<SettingsScope, SaveFeedback>>>({});
  // 저장 막대에서 저장한 직후 그 막대에 "저장됨" 을 잠시 남긴다 — 바로 사라지면 저장됐는지 보이지 않는다.
  // 저장마다 새 객체라 연달아 저장해도 남기는 시간이 다시 시작된다.
  const [savedFlash, setSavedFlash] = useState<{ scope: SettingsScope } | null>(null);
  useEffect(() => {
    if (!savedFlash) return;
    const id = setTimeout(() => setSavedFlash(null), SETTINGS_SAVED_BAR_LINGER_MS);
    return () => clearTimeout(id);
  }, [savedFlash]);
  const prefs = savedPreferences?.userId === currentUserIdForModels ? savedPreferences.value : null;
  const instructions = savedInstructions?.userId === currentUserIdForModels ? savedInstructions.value : null;
  const [exporting, setExporting] = useState(false);
  // 동의(consent) 상태 + 철회/재동의
  const [consents, setConsents] = useState<{ type: string; granted: boolean; version: string; locale?: string }[]>([]);
  const [consentBusy, setConsentBusy] = useState<string | null>(null);

  // 푸시 지원 여부 및 현재 구독 상태 초기화
  useEffect(() => {
    if (typeof window === "undefined") return;
    const supported =
      "serviceWorker" in navigator && "PushManager" in window;
    setPushSupported(supported);
    if (!supported) return;

    let alive = true;
    // 언마운트됐거나 사용자가 이미 토글을 조작했으면 초기 결과를 반영하지 않는다
    const stale = () => !alive || pushUserActedRef.current;
    navigator.serviceWorker.ready
      .then((reg) => {
        if (!alive) return;
        setPushSwReady(true);
        // 초기 재등록 중에는 토글을 비활성화한다
        setPushLoading(true);
        let hadSub = false;
        // 브라우저 구독만 남고 서버 등록이 없을 수 있다 → 다시 등록이 성공해야 켜짐으로 그린다
        return syncExistingPushSubscription({
          getSubscription: async () => {
            const sub = await reg.pushManager.getSubscription();
            hadSub = sub !== null;
            return sub;
          },
          register: (body) => ApiClient.post("/api/push/subscribe", body),
        })
          .then(
            (on) => {
              if (!stale()) setPushAlerts(on);
            },
            (err: unknown) => {
              if (stale()) return;
              if (isPushRegistrationRejected(err)) {
                // 서버 검증 거부(400·422, 호스트 거부 등) → 꺼짐 + 오류 문구
                setPushAlerts(false);
                setPushError(err instanceof Error ? err.message : "");
              } else {
                // 일시 오류(네트워크·401·403·429·5xx) → 브라우저 구독이 있으면 켜짐 유지, 문구 없음
                setPushAlerts(hadSub);
              }
            },
          )
          .finally(() => {
            if (!stale()) setPushLoading(false);
          });
      })
      .catch(() => {
        // SW 등록 안 됨
      });
    return () => {
      alive = false;
    };
  }, []);

  function urlBase64ToUint8Array(base64String: string): ArrayBuffer {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
    const rawData = atob(base64);
    const arr = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; i++) {
      arr[i] = rawData.charCodeAt(i);
    }
    return arr.buffer;
  }

  async function handlePushToggle(on: boolean) {
    if (typeof window === "undefined") return;
    if (pushBusyRef.current) return;
    pushBusyRef.current = true;
    pushUserActedRef.current = true;
    setPushLoading(true);
    setPushError(null);
    try {
      if (on) {
        const permission = await Notification.requestPermission();
        if (permission !== "granted") return;
        const reg = await navigator.serviceWorker.ready;
        // 서버 등록 실패 시 새로 만든 구독은 해제되고 오류가 던져진다 → 토글은 꺼짐 유지
        await enablePushSubscription({
          getSubscription: () => reg.pushManager.getSubscription(),
          createSubscription: async () => {
            const vapidRes = await ApiClient.get<{ data: { publicKey: string } }>(
              "/api/push/vapid-key",
            );
            const key = vapidRes?.data?.publicKey;
            if (!key) throw new Error("VAPID key 없음");
            return reg.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: urlBase64ToUint8Array(key),
            });
          },
          register: (body) => ApiClient.post("/api/push/subscribe", body),
        });
        setPushAlerts(true);
      } else {
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.getSubscription();
        if (sub) {
          await sub.unsubscribe();
          await ApiClient.post("/api/push/unsubscribe", { endpoint: sub.endpoint });
        }
        setPushAlerts(false);
      }
    } catch (err) {
      console.error("push toggle error", err);
      setPushError(errorText(err, ""));
    } finally {
      pushBusyRef.current = false;
      setPushLoading(false);
    }
  }

  useEffect(() => {
    setSavedPreferences(null);
    setSavedInstructions(null);
    setPreferencesError(false);
    setInstructionsError(false);
    setFeedback({});
    setSavedFlash(null);
    if (!currentUserIdForModels) return;
    const userId = currentUserIdForModels;
    const controller = new AbortController();
    const options = { signal: controller.signal };
    void ApiClient.get<ApiSuccess<{ customInstructions: string | null }>>("/api/users/me/custom-instructions", options)
      .then((res) => {
        if (controller.signal.aborted) return;
        const value = res.data?.customInstructions ?? "";
        setCustomInstructions(value);
        setSavedInstructions({ userId, value });
      })
      .catch(() => { if (!controller.signal.aborted) setInstructionsError(true); });

    void ApiClient.get<ApiSuccess<{ preferences: Record<string, unknown> }>>("/api/users/me/preferences", options)
      .then((res) => {
        if (controller.signal.aborted) return;
        const p = res.data?.preferences ?? {};
        const value: Preferences = {
          defaultModel: typeof p.defaultModel === "string" ? p.defaultModel : "default",
          responseStyle: isChatStyle(p.responseStyle) ? p.responseStyle : "default",
          saveHistory: typeof p.saveHistory === "boolean" ? p.saveHistory : true,
          memoryLearning: typeof p.memoryLearning === "boolean" ? p.memoryLearning : true,
        };
        setDraftModel(value.defaultModel);
        setResponseStyle(value.responseStyle);
        setSaveHistory(value.saveHistory);
        setMemoryLearning(value.memoryLearning);
        setSavedPreferences({ userId, value });
      })
      .catch(() => { if (!controller.signal.aborted) setPreferencesError(true); });
    return () => controller.abort();
  }, [currentUserIdForModels]);

  // 동의(consent) 상태 로드
  useEffect(() => {
    let alive = true;
    ApiClient.get<ApiSuccess<{ consents: { type: string; granted: boolean; version: string; locale?: string }[] }>>(
      "/api/users/me/consent",
    )
      .then((res) => {
        if (alive) setConsents(res?.data?.consents ?? []);
      })
      .catch(() => {
        /* 미로그인/실패 */
      });
    return () => {
      alive = false;
    };
  }, []);

  const modelPatch: Partial<Preferences> = {};
  if (prefs && draftModel !== prefs.defaultModel) modelPatch.defaultModel = draftModel;
  if (prefs && responseStyle !== prefs.responseStyle) modelPatch.responseStyle = responseStyle;
  const patches = {
    model: modelPatch,
    memory: prefs && memoryLearning !== prefs.memoryLearning ? { memoryLearning } : {},
    privacy: prefs && saveHistory !== prefs.saveHistory ? { saveHistory } : {},
  };
  const instructionDraft = customInstructions.trim();
  const instructionChanged = instructions !== null && instructionDraft !== instructions.trim();

  async function handleSave(scope: SettingsScope) {
    const userId = currentUserIdForModels;
    if (!userId || feedback[scope]?.saving) return;
    const patch: Partial<Preferences> = patches[scope];
    const operations: Promise<void>[] = [];
    const isCurrentUser = () => useAppStore.getState().auth.currentUser?.id === userId;
    const shouldSaveInstructions = scope === "model" && instructionChanged;
    if (!shouldSaveInstructions && !Object.keys(patch).length) return;

    setFeedback((state) => ({ ...state, [scope]: { saving: true } }));
    if (shouldSaveInstructions) {
      operations.push(ApiClient.put("/api/users/me/custom-instructions", { customInstructions: instructionDraft || null })
        .then(() => {
          if (isCurrentUser()) setSavedInstructions({ userId, value: instructionDraft });
        }));
    }
    if (Object.keys(patch).length) {
      operations.push(ApiClient.put("/api/users/me/preferences", patch).then(() => {
        if (!isCurrentUser()) return;
        setSavedPreferences((saved) => saved?.userId === userId ? { userId, value: { ...saved.value, ...patch } } : saved);
        if (patch.defaultModel !== undefined) void queryClient.invalidateQueries({ queryKey: ["models"] });
        if (patch.responseStyle !== undefined) useAppStore.getState().setStyle(patch.responseStyle);
        if (patch.saveHistory !== undefined || patch.memoryLearning !== undefined) {
          setPrivacyPrefs({
            ...(patch.saveHistory !== undefined ? { saveHistory: patch.saveHistory } : {}),
            ...(patch.memoryLearning !== undefined ? { memoryLearning: patch.memoryLearning } : {}),
          });
        }
      }));
    }

    const results = await Promise.allSettled(operations);
    if (!isCurrentUser()) return;
    const error = results.some((result) => result.status === "rejected");
    setFeedback((state) => ({
      ...state,
      [scope]: { saving: false, error, time: error ? undefined : new Date().toLocaleTimeString(bcp47) },
    }));
    if (!error) setSavedFlash({ scope });
  }

  function isChanged(scope: SettingsScope): boolean {
    return Object.keys(patches[scope]).length > 0 || (scope === "model" && instructionChanged);
  }

  /** 저장 막대를 띄우는가 — 저장할 변경이 있거나, 저장 중이거나, 막대에서 방금 저장했을 때. */
  function saveBarShown(scope: SettingsScope): boolean {
    return isChanged(scope) || Boolean(feedback[scope]?.saving) || savedFlash?.scope === scope;
  }

  /**
   * 카드 안의 저장 상태 — 불러오기 실패와, 막대가 내려간 뒤의 지난 저장 결과(시각·실패).
   * 저장 버튼은 저장할 변경이 생기면 뜨는 저장 막대(saveBar)에 있다 — 종전엔 이 자리(카드 맨 아래)의 버튼이
   * 아래 카드들 사이에 묻혀, 모델을 바꾼 뒤 저장 버튼을 찾지 못했다(2026-12-07 신고).
   */
  function saveStatus(scope: SettingsScope) {
    if (!currentUserIdForModels) return null;
    const status = feedback[scope];
    const loadFailed = preferencesError || (scope === "model" && instructionsError);
    const past = !saveBarShown(scope) && Boolean(status?.error || status?.time);
    if (!loadFailed && !past) return null;
    return (
      <div className="flex flex-wrap items-center justify-end gap-3 py-4">
        {loadFailed && (
          <span role="alert" className="text-xs text-danger">{tSettings("loadFailedSaveBlocked")}</span>
        )}
        {past && status?.error && <span role="alert" className="text-xs text-danger">{tSettings("saveFailed")}</span>}
        {past && status?.time && <span role="status" className="text-xs text-muted">{tSettings("savedAt", { time: status.time })}</span>}
      </div>
    );
  }

  /**
   * 저장 막대 — 저장할 변경이 생기면 설정 화면 스크롤 영역(PageFrame) 아래에 붙어 스크롤 위치와 무관하게 보인다.
   * 오른쪽 열의 마지막 자식이어야 한다: 카드(overflow-hidden) 안에 두면 카드가 sticky 의 기준이 돼 붙지 않는다.
   * sticky 는 스크롤 영역의 아래 여백(PageFrame: 모바일 24 · 데스크톱 28)만큼 위에서 멈추므로 -bottom-3 으로 아래 틈을 줄인다.
   * 상태 문구(role=status)는 막대가 떠 있는 동안 한 요소로 남아 바뀐 내용만 읽힌다.
   */
  function saveBar(scope: SettingsScope) {
    if (!currentUserIdForModels || !saveBarShown(scope)) return null;
    const status = feedback[scope];
    const changed = isChanged(scope);
    const message = status?.saving
      ? tSettings("saving")
      : changed
        ? tSettings("unsavedChanges")
        : status?.time
          ? tSettings("savedAt", { time: status.time })
          : "";
    return (
      <div
        data-testid="settings-save-bar"
        className="sticky -bottom-3 z-10 flex flex-wrap items-center justify-end gap-x-3 gap-y-2 rounded-lg border border-border bg-surface px-4 py-3 shadow-2"
      >
        <p role="status" className="min-w-0 flex-1 text-sm text-fg-2">{message}</p>
        {status?.error && <span role="alert" className="text-xs text-danger">{tSettings("saveFailed")}</span>}
        <Button onClick={() => void handleSave(scope)} disabled={status?.saving || !changed}>
          {status?.saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          {tSettings("saveButton")}
        </Button>
      </div>
    );
  }

  const saveScope = TAB_SAVE_SCOPE[activeTab];

  async function handleExport() {
    if (exporting) return;
    setExporting(true);
    try {
      // GET /api/users/me/export 는 Content-Disposition attachment(JSON) — blob 다운로드.
      const res = await fetch("/api/users/me/export", { credentials: "include" });
      if (!res.ok) throw new Error(String(res.status));
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `openmake_export_${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      /* 실패 — 조용히 무시(재시도 가능) */
    } finally {
      setExporting(false);
    }
  }

  type ConsentRow = { type: string; granted: boolean; version: string; locale?: string };

  async function reloadConsent() {
    try {
      const res = await ApiClient.get<ApiSuccess<{ consents: ConsentRow[] }>>("/api/users/me/consent");
      setConsents(res?.data?.consents ?? []);
    } catch {
      /* 미로그인/실패 */
    }
  }

  async function handleWithdraw(c: ConsentRow) {
    if (consentBusy) return;
    if (!(await confirmDialog({ message: tSettings("consent.withdrawConfirm"), confirmLabel: tSettings("consent.withdraw"), tone: "danger" }))) return;
    setConsentBusy(c.type);
    try {
      await ApiClient.post("/api/users/me/consent/withdraw", { type: c.type });
      await reloadConsent();
    } catch {
      /* 실패 — 재시도 가능 */
    } finally {
      setConsentBusy(null);
    }
  }

  async function handleGrant(c: ConsentRow) {
    if (consentBusy) return;
    setConsentBusy(c.type);
    try {
      await ApiClient.post("/api/users/me/consent", { type: c.type, version: c.version, locale: c.locale ?? "ko" });
      await reloadConsent();
    } catch {
      /* 실패 — 재시도 가능 */
    } finally {
      setConsentBusy(null);
    }
  }

  async function handlePasswordChange() {
    if (newPassword !== confirmPassword) {
      setPwMessage({ text: tSettings("password.mismatch"), ok: false });
      return;
    }
    if (newPassword.length < 8) {
      setPwMessage({ text: tSettings("password.tooShort"), ok: false });
      return;
    }
    setPwSaving(true);
    setPwMessage(null);
    try {
      await ApiClient.put("/api/auth/password", { currentPassword, newPassword });
      setPwMessage({ text: tSettings("password.changed"), ok: true });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : tSettings("password.changeFailed");
      setPwMessage({ text: msg, ok: false });
    } finally {
      setPwSaving(false);
    }
  }

  return (
    // 쪽 틀(시안 v2 .x-page — 설정은 안쪽 최대 1000)
    <PageFrame width="form">
      <PageHeader
        title={tSettings("pageTitle")}
        description={tSettings("pageDescription")}
      />

      <div className="flex flex-col gap-6 lg:flex-row lg:gap-8">
          {/* 좌측 세로 탭(시안 .x-set-nav). 좁은 폭(lg 아래)은 가로 세그먼트(시안 v2 설정 모바일 .x-seg — app.css:57–61):
              바탕 surface-2(다크 bg) · 안쪽 3 · 모서리 10, 칸 26 · 13px · 아이콘 없음, 고른 칸은 surface(다크 surface-3) + 안쪽 테두리 · 그림자.
              칸 26 은 마우스에서만 — 터치(pointer-coarse)는 44 를 지킨다(종전 34 보다 작아지지 않게).
              탭 수가 넘치면 종전처럼 가로로 스크롤한다(모든 탭이 그대로 닿는다). */}
          <nav
            aria-label={tSettings("pageTitle")}
            data-settings-tabs=""
            className="flex shrink-0 gap-0.5 overflow-x-auto max-lg:rounded-[10px] max-lg:bg-surface-2 max-lg:p-[3px] max-lg:in-data-[theme=dark]:bg-app lg:w-[200px] lg:flex-col"
          >
            {tabs.map((t) => {
              const Icon = t.icon;
              const active = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() => {
                    setTab(t.id);
                    // URL 동기화 — 새로고침/뒤로가기가 딥링크 탭으로 되돌리지 않게
                    router.replace(`/settings?tab=${t.id}`, { scroll: false });
                  }}
                  className={cn(
                    "flex h-[34px] items-center gap-2.5 whitespace-nowrap rounded-md px-2.5 text-sm transition max-lg:h-[26px] max-lg:pointer-coarse:h-11 max-lg:shrink-0 max-lg:rounded-[6px] max-lg:text-[13px] max-lg:font-medium",
                    active
                      ? "bg-surface font-medium text-fg shadow-[inset_0_0_0_1px_var(--border),var(--sh-1)] max-lg:in-data-[theme=dark]:bg-surface-3"
                      : "text-fg-2 hover:bg-surface-2 hover:text-fg max-lg:hover:bg-surface",
                  )}
                >
                  <Icon className={cn("h-4 w-4 max-lg:hidden", active ? "text-fg" : "text-muted")} />
                  {t.label}
                </button>
              );
            })}
            {/* 사용량은 자기 화면(/usage)에 있다 — 설정에서는 그리로 가는 링크만 둔다. */}
            <Link
              href="/usage"
              className="flex h-[34px] items-center gap-2.5 whitespace-nowrap rounded-md px-2.5 text-sm text-fg-2 transition hover:bg-surface-2 hover:text-fg max-lg:h-[26px] max-lg:pointer-coarse:h-11 max-lg:shrink-0 max-lg:gap-1.5 max-lg:rounded-[6px] max-lg:text-[13px] max-lg:font-medium max-lg:hover:bg-surface"
            >
              <BarChart3 className="h-4 w-4 text-muted max-lg:hidden" />
              {tSettings("usageLink")}
              <ArrowUpRight aria-hidden="true" className="ml-auto h-3.5 w-3.5 text-muted" />
            </Link>
          </nav>

          {/* 우측 폼 — 이름은 고른 탭(화면 낭독기 전용 h2) */}
          <section aria-labelledby={panelHeadingId} className="min-w-0 flex-1 space-y-6">
            <h2 id={panelHeadingId} className="sr-only">{activeTabLabel}</h2>
            {/* 탭 이름 · 행 제목과 겹치는 카드 제목 줄은 두지 않는다(시안 v2 — 카드는 행만). 비밀번호 변경처럼 탭과 다른 제목만 남긴다 */}
            {activeTab === "general" && (
              <Card>
                <CardContent className={FIELD_CARD_CONTENT}>
                  <FieldRow
                    title={tSettings("language.title")}
                    description={tSettings("language.description")}
                  >
                    <Select
                      label={tSettings("language.title")}
                      value={language}
                      onChange={changeLanguage}
                      options={LANGUAGES.map((o) =>
                        o.value === "" ? { ...o, label: tSettings("languageAuto") } : o,
                      )}
                    />
                  </FieldRow>
                  <FieldRow
                    title={tSettings("theme.title")}
                    description={tSettings("theme.description")}
                  >
                    <Select
                      label={tSettings("theme.title")}
                      value={theme}
                      onChange={setTheme}
                      options={THEMES.map((th) => ({
                        value: th.value,
                        label: tSettings(th.labelKey),
                      }))}
                    />
                  </FieldRow>
                </CardContent>
              </Card>
            )}
            {activeTab === "general" && <OrganizationSection />}

            {activeTab === "model" && (
              <>
              <Card>
                <CardContent className={FIELD_CARD_CONTENT}>
                  <FieldRow
                    title={tSettings("defaultModel.title")}
                    description={tSettings("defaultModel.description")}
                  >
                    {isGuest ? (
                      <div className="flex w-full flex-col gap-2">
                        <div className="flex h-9 items-center rounded-md border border-border bg-surface-2 px-3 text-sm text-muted">
                          {tSettings("modelGroup.auto")}
                          {modelsData?.defaultModel ? ` · ${modelsData.defaultModel}` : ""}
                        </div>
                        <p className="rounded-md border border-border bg-surface-2/60 px-3 py-2 text-xs leading-relaxed text-muted">
                          {tSettings("guestModelNotice")}
                        </p>
                      </div>
                    ) : prefs && allModels.length ? (
                      <div className="flex w-full flex-col gap-1.5">
                        <ModelPicker
                          models={allModels}
                          value={draftModel}
                          onChange={setDraftModel}
                        />
                        {/* 저장한 모델을 지금 못 쓰면(키 꺼짐 등) 서버 판정 사유 — 편집 중인 다른 값에는 붙이지 않는다 */}
                        {selection && draftModel === selection.saved && isFallbackStatus(selection.status) && (
                          <p className="text-xs text-warn">{tSettings(`defaultModel.status.${selection.status}`)}</p>
                        )}
                        {/* 키 등록 섹션이 같은 탭 하단(ProviderKeysSection)으로 흡수됨 — 링크 대신 안내만 */}
                        {externalModels.length === 0 && (
                          <p className="text-xs text-muted">
                            {tSettings("externalLlmHint.prefix")}{" "}
                            <span className="font-medium text-fg-2">{tSettings("externalLlmHint.link")}</span>
                            {tSettings("externalLlmHint.suffix")}
                          </p>
                        )}
                      </div>
                    ) : (
                      <Select
                        label={tSettings("defaultModel.title")}
                        value=""
                        onChange={() => {}}
                        options={[{ value: "", label: tSettings("modelLoading") }]}
                      />
                    )}
                  </FieldRow>
                  <FieldRow
                    inline
                    title={tSettings("responseStyle.title")}
                    description={tSettings("responseStyle.description")}
                  >
                    <Segment
                      label={tSettings("responseStyle.title")}
                      value={responseStyle}
                      disabled={!prefs}
                      onChange={setResponseStyle}
                      options={RESPONSE_STYLES.map((s) => ({
                        value: s.value,
                        label: tSettings(s.labelKey),
                      }))}
                    />
                  </FieldRow>
                  <div className="py-3.5">
                    <h3 className="text-sm font-medium text-fg">
                      {tSettings("customInstructions.title")}
                    </h3>
                    {/* 시안 v2 "모든 대화에 붙는 안내 · 0 / 4000 자" — 글자 수는 설명 줄 끝(입력 아래 오른쪽이 아니라) */}
                    <p className="mt-0.5 text-[13px] leading-[1.45] text-muted">
                      {tSettings("customInstructions.description")}
                      <span aria-hidden="true"> · </span>
                      <span data-char-count="" className="whitespace-nowrap tabular-nums">
                        {tSettings("customInstructions.charCount", {
                          count: customInstructions.length,
                          max: CUSTOM_INSTRUCTIONS_MAX,
                        })}
                      </span>
                    </p>
                    <Textarea
                      value={instructions === null ? "" : customInstructions}
                      disabled={instructions === null}
                      onChange={(e) =>
                        setCustomInstructions(
                          e.target.value.slice(0, CUSTOM_INSTRUCTIONS_MAX),
                        )
                      }
                      // 시안 v2 설정 "사용자 지시문" 입력(높이 72) — 세 줄로 두고 늘리고 싶으면 끌어서 늘린다(resize-y)
                      rows={3}
                      placeholder={tSettings("customInstructions.placeholder")}
                      className="mt-2.5"
                    />
                  </div>
                  {saveStatus("model")}
                </CardContent>
              </Card>
              <ProviderKeysSection />
              <ModelAssignmentsSection scope="user" />
              </>
            )}

            {activeTab === "notifications" && (
              <Card>
                <CardContent className={FIELD_CARD_CONTENT}>
                  <FieldRow
                    inline
                    title={tSettings("pushAlerts.title")}
                    description={tSettings("pushAlerts.description")}
                  >
                    {pushSupported === false ? (
                      <p className="text-xs text-muted">
                        {tSettings("pushNotSupported")}
                      </p>
                    ) : pushSupported === true && !pushSwReady ? (
                      <p className="text-xs text-muted">
                        {tSettings("pushSwNotReady")}
                      </p>
                    ) : (
                      <div className="flex flex-col items-end gap-1">
                        <div className="flex items-center gap-2">
                          <Toggle
                            label={tSettings("pushAlerts.title")}
                            checked={pushAlerts}
                            disabled={pushLoading}
                            onChange={(v) => void handlePushToggle(v)}
                          />
                          {pushLoading && (
                            <Loader2 className="h-4 w-4 animate-spin text-muted" />
                          )}
                        </div>
                        {pushError !== null && (
                          <p role="alert" className="text-xs text-danger">
                            {tSettings("pushToggleFailed")}
                            {pushError && ` (${pushError})`}
                          </p>
                        )}
                      </div>
                    )}
                  </FieldRow>
                </CardContent>
              </Card>
            )}

            {activeTab === "memory" && (
              <>
                <Card>
                  <CardContent className={FIELD_CARD_CONTENT}>
                  <FieldRow
                    inline
                    title={tSettings("memoryLearning.title")}
                    description={tSettings("memoryLearning.description")}
                  >
                    <Toggle
                      checked={memoryLearning}
                      disabled={!prefs}
                      label={tSettings("memoryLearning.title")}
                      onChange={setMemoryLearning}
                    />
                  </FieldRow>
                    {saveStatus("memory")}
                  </CardContent>
                </Card>
                <MemorySection />
              </>
            )}


            {addonTab && <addonTab.Component />}

            {activeTab === "privacy" && (
              <Card>
                <CardContent className={FIELD_CARD_CONTENT}>
                  <FieldRow
                    inline
                    title={tSettings("saveHistory.title")}
                    description={tSettings("saveHistory.descriptionPrivacy")}
                  >
                    <Toggle checked={saveHistory} disabled={!prefs} label={tSettings("saveHistory.title")} onChange={setSaveHistory} />
                  </FieldRow>
                  <FieldRow
                    inline
                    title={tSettings("dataExport.title")}
                    description={tSettings("dataExport.description")}
                  >
                    <Button variant="outline" onClick={handleExport} disabled={exporting}>
                      {exporting ? tSettings("dataExport.exporting") : tSettings("dataExport.button")}
                    </Button>
                  </FieldRow>
                  <DictationPrivacyRow />
                  {consents.map((c) => (
                    <FieldRow
                      inline
                      key={c.type}
                      title={tSettings(`consent.${c.type}` as "consent.privacy_policy")}
                      description={c.granted ? tSettings("consent.granted") : tSettings("consent.withdrawn")}
                    >
                      {c.granted ? (
                        <Button
                          variant="outline"
                          onClick={() => void handleWithdraw(c)}
                          disabled={consentBusy === c.type}
                          className="border-danger/40 text-danger hover:bg-danger-soft"
                        >
                          {consentBusy === c.type ? tSettings("consent.withdrawing") : tSettings("consent.withdraw")}
                        </Button>
                      ) : (
                        <Button
                          variant="outline"
                          onClick={() => void handleGrant(c)}
                          disabled={consentBusy === c.type}
                        >
                          {consentBusy === c.type ? tSettings("consent.granting") : tSettings("consent.regrant")}
                        </Button>
                      )}
                    </FieldRow>
                  ))}
                  {consents.length > 0 && (
                    <p className="pb-3 pt-1 text-xs text-muted">{tSettings("consent.note")}</p>
                  )}
                  {saveStatus("privacy")}
                </CardContent>
              </Card>
            )}

            {activeTab === "security" && (
              <Card>
                <CardHeader className="px-[17px]">
                  <CardTitle>{tSettings("passwordChange.title")}</CardTitle>
                </CardHeader>
                <CardContent className={FIELD_CARD_CONTENT}>
                  {pwMessage && (
                    <div
                      className={cn(
                        "my-4 rounded-md px-3 py-2 text-xs",
                        pwMessage.ok
                          ? "bg-success-soft text-success"
                          : "bg-danger-soft text-danger",
                      )}
                    >
                      {pwMessage.text}
                    </div>
                  )}
                  <FieldRow title={tSettings("password.current")} headingLevel={4}>
                    <Input
                      type="password"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      placeholder="••••••••"
                    />
                  </FieldRow>
                  <FieldRow title={tSettings("password.new")} description={tSettings("password.newHint")} headingLevel={4}>
                    <Input
                      type="password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="••••••••"
                    />
                  </FieldRow>
                  <FieldRow title={tSettings("password.confirm")} headingLevel={4}>
                    <Input
                      type="password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="••••••••"
                    />
                  </FieldRow>
                  <div className="py-4">
                    <Button
                      onClick={() => void handlePasswordChange()}
                      disabled={pwSaving || !currentPassword || !newPassword || !confirmPassword}
                    >
                      {pwSaving ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Save className="h-4 w-4" />
                      )}
                      {tSettings("passwordChange.title")}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )}

            {/* 열의 마지막 자식 — 카드 밖이라야 스크롤 영역 아래에 붙는다(saveBar 주석) */}
            {saveScope && saveBar(saveScope)}
          </section>
      </div>
    </PageFrame>
  );
}

/* ── Toggle ─────────────────────────────────────────────── */
/** 켜고 끄기 — Astryx Switch(input role=switch). 이름은 그 줄의 라벨이라 화면에서는 숨긴다 */
function Toggle({
  checked,
  onChange,
  disabled = false,
  label,
}: {
  checked: boolean;
  label: string;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return <Switch label={label} isLabelHidden value={checked} isDisabled={disabled} onChange={(next) => onChange(next)} />;
}
