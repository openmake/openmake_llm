// 화면 문구 — 웹·macOS Companion 과 같은 5개 언어. 키가 언어마다 같아야 한다(test/i18n.test.mjs 가 확인).
export const MESSAGES = {
  ko: {
    'menu.checkUpdates': '업데이트 확인', 'update.title': '업데이트', 'update.available': '새 버전 {0} 이 있습니다. 지금 내려받아 설치할까요?', 'update.install': '내려받아 설치', 'update.later': '나중에', 'update.none': '최신 버전입니다.', 'update.failed': '업데이트를 받지 못했습니다: {0}', 'update.badHash': '내려받은 파일이 게시된 것과 다릅니다(무결성 확인 실패). 설치하지 않았습니다.',
    'tray.tooltip': 'OpenMake Companion', 'menu.status': '상태: {0}', 'menu.connectFolder': '작업 폴더 연결…', 'menu.addFolder': '작업 폴더 추가…',
    'menu.disconnect': '연결 해제', 'menu.disconnectAll': '모두 연결 해제', 'menu.openWeb': '웹에서 열기', 'menu.settings': '설정…', 'menu.quit': '종료',
    'menu.browser.takeover': '브라우저 넘겨받기 (에이전트 일시 정지)', 'menu.browser.release': '브라우저 돌려주기 (에이전트 재개)', 'menu.browser.stop': '브라우저 작업 중지',
    'status.idle': '연결된 폴더 없음', 'status.needKey': 'API key 필요 — 설정에서 입력', 'status.connected': '연결됨', 'status.connecting': '연결 중…', 'status.reconnecting': '끊김 — 재연결 대기', 'status.serverError': '서버 오류: {0}',
    'status.auth.apiKeyRevoked': 'API key 가 폐기되었습니다 — 새 키를 발급해 설정에 넣으세요', 'status.auth.apiKeyInvalid': 'API key 가 없거나 올바르지 않습니다 — 새 키를 발급해 설정에 넣으세요', 'status.auth.apiKeyExpired': 'API key 가 만료되었습니다 — 새 키를 발급해 설정에 넣으세요', 'status.auth.apiKeyInactive': 'API key 가 비활성화되었습니다 — 키를 다시 켜거나 새 키를 설정에 넣으세요', 'status.auth.accountDisabled': '계정이 비활성화되었습니다 — 관리자에게 문의하세요', 'status.auth.accountDeleted': '계정이 삭제되었습니다 — 관리자에게 문의하세요', 'status.auth.scopeRequired': '이 API key 에는 bridge 스코프가 없습니다 — bridge 스코프 키를 발급해 설정에 넣으세요', 'status.deviceConflict': '같은 기기 id 로 다른 앱이 이미 연결돼 있습니다 — 실행 중인 다른 OpenMake Companion·CLI 를 종료하세요',
    'confirm.title': '명령 실행 확인', 'confirm.message': '에이전트가 이 PC 에서 명령을 실행하려 합니다.', 'confirm.detail': '폴더: {0}\n\n{1}', 'confirm.allow': '허용', 'confirm.allowAll': '이 작업 동안 모두 허용', 'confirm.deny': '거부',
    'notice.approval.title': '승인 대기', 'notice.approval.body': '작업이 승인을 기다립니다: {0}',
    'notice.question.title': '답 대기', 'notice.question.body': '작업이 답을 기다립니다', 'notice.question.bodyAbout': '작업이 답을 기다립니다: {0}', 'notice.question.modelSwitch': '배정한 모델을 지금 쓸 수 없어요',
    'settings.title': 'OpenMake Companion 설정', 'settings.server': '서버 주소', 'settings.serverHelp': '브라우저에서 OpenMake 를 여는 주소를 그대로 넣으세요(예: https://chat.회사.co.kr, http://서버:3010). 비워 두면 기본 주소를 씁니다.', 'settings.serverInsecure': '암호화되지 않은 연결(http)입니다. API key 와 작업 내용이 그대로 전송되므로 사내망처럼 믿을 수 있는 네트워크에서만 쓰세요.', 'settings.serverInvalid': '서버 주소가 올바르지 않습니다. http:// 또는 https:// 로 시작하는 주소를 넣으세요.', 'settings.apiKey': 'API key (bridge 스코프)', 'settings.browser': '에이전트의 브라우저 사용 허용 (전용 Chrome 프로필)', 'settings.save': '저장', 'settings.saved': '저장됨', 'settings.noEncryption': '이 PC 에서 자격증명 암호화를 쓸 수 없어 API key 를 저장하지 않았습니다',
  },
  en: {
    'menu.checkUpdates': 'Check for Updates', 'update.title': 'Update', 'update.available': 'Version {0} is available. Download and install it now?', 'update.install': 'Download and Install', 'update.later': 'Later', 'update.none': 'You are up to date.', 'update.failed': 'Could not get the update: {0}', 'update.badHash': 'The downloaded file does not match the published one (integrity check failed). It was not installed.',
    'tray.tooltip': 'OpenMake Companion', 'menu.status': 'Status: {0}', 'menu.connectFolder': 'Connect Work Folder…', 'menu.addFolder': 'Add Work Folder…',
    'menu.disconnect': 'Disconnect', 'menu.disconnectAll': 'Disconnect All', 'menu.openWeb': 'Open on the Web', 'menu.settings': 'Settings…', 'menu.quit': 'Quit',
    'menu.browser.takeover': 'Take Over Browser (Pause Agent)', 'menu.browser.release': 'Hand Back Browser (Resume Agent)', 'menu.browser.stop': 'Stop Browser Task',
    'status.idle': 'No folder connected', 'status.needKey': 'API key required — enter it in Settings', 'status.connected': 'Connected', 'status.connecting': 'Connecting…', 'status.reconnecting': 'Disconnected — waiting to reconnect', 'status.serverError': 'Server error: {0}',
    'status.auth.apiKeyRevoked': 'The API key was revoked — create a new key and enter it in Settings', 'status.auth.apiKeyInvalid': 'The API key is missing or invalid — create a new key and enter it in Settings', 'status.auth.apiKeyExpired': 'The API key has expired — create a new key and enter it in Settings', 'status.auth.apiKeyInactive': 'The API key is deactivated — reactivate it or enter a new key in Settings', 'status.auth.accountDisabled': 'Your account has been deactivated — contact your administrator', 'status.auth.accountDeleted': 'Your account has been deleted — contact your administrator', 'status.auth.scopeRequired': 'This API key lacks the bridge scope — create a key with the bridge scope and enter it in Settings', 'status.deviceConflict': 'Another app is already connected with the same device id — quit the other OpenMake Companion or CLI that is running',
    'confirm.title': 'Confirm Command', 'confirm.message': 'The agent wants to run a command on this PC.', 'confirm.detail': 'Folder: {0}\n\n{1}', 'confirm.allow': 'Allow', 'confirm.allowAll': 'Allow All for This Task', 'confirm.deny': 'Deny',
    'notice.approval.title': 'Approval Needed', 'notice.approval.body': 'A task is waiting for approval: {0}',
    'notice.question.title': 'Answer Needed', 'notice.question.body': 'A task is waiting for your answer', 'notice.question.bodyAbout': 'A task is waiting for your answer: {0}', 'notice.question.modelSwitch': "The assigned model can't be used right now",
    'settings.title': 'OpenMake Companion Settings', 'settings.server': 'Server URL', 'settings.serverHelp': 'Enter the address you use to open OpenMake in your browser (for example https://chat.company.com or http://server:3010). Leave empty to use the default.', 'settings.serverInsecure': 'This connection is not encrypted (http). Your API key and task content are sent as-is, so use it only on a network you trust, such as your company network.', 'settings.serverInvalid': 'The server address is not valid. Enter an address that starts with http:// or https://.', 'settings.apiKey': 'API key (bridge scope)', 'settings.browser': 'Allow the agent to use a browser (dedicated Chrome profile)', 'settings.save': 'Save', 'settings.saved': 'Saved', 'settings.noEncryption': 'Credential encryption is unavailable on this PC, so the API key was not saved',
  },
  ja: {
    'menu.checkUpdates': 'アップデートを確認', 'update.title': 'アップデート', 'update.available': '新しいバージョン {0} があります。今すぐダウンロードしてインストールしますか？', 'update.install': 'ダウンロードしてインストール', 'update.later': '後で', 'update.none': '最新バージョンです。', 'update.failed': 'アップデートを取得できませんでした: {0}', 'update.badHash': 'ダウンロードしたファイルが公開されたものと一致しません（整合性確認に失敗）。インストールしませんでした。',
    'tray.tooltip': 'OpenMake Companion', 'menu.status': '状態: {0}', 'menu.connectFolder': '作業フォルダを接続…', 'menu.addFolder': '作業フォルダを追加…',
    'menu.disconnect': '接続解除', 'menu.disconnectAll': 'すべて接続解除', 'menu.openWeb': 'Web で開く', 'menu.settings': '設定…', 'menu.quit': '終了',
    'menu.browser.takeover': 'ブラウザを引き継ぐ（エージェントを一時停止）', 'menu.browser.release': 'ブラウザを戻す（エージェントを再開）', 'menu.browser.stop': 'ブラウザ作業を停止',
    'status.idle': '接続中のフォルダなし', 'status.needKey': 'API key が必要です — 設定で入力してください', 'status.connected': '接続済み', 'status.connecting': '接続中…', 'status.reconnecting': '切断 — 再接続待ち', 'status.serverError': 'サーバーエラー: {0}',
    'status.auth.apiKeyRevoked': 'API key が取り消されました — 新しいキーを発行して設定に入力してください', 'status.auth.apiKeyInvalid': 'API key がないか正しくありません — 新しいキーを発行して設定に入力してください', 'status.auth.apiKeyExpired': 'API key の有効期限が切れました — 新しいキーを発行して設定に入力してください', 'status.auth.apiKeyInactive': 'API key が無効になっています — キーを再度有効にするか、新しいキーを設定に入力してください', 'status.auth.accountDisabled': 'アカウントが無効化されました — 管理者にお問い合わせください', 'status.auth.accountDeleted': 'アカウントが削除されました — 管理者にお問い合わせください', 'status.auth.scopeRequired': 'この API key には bridge スコープがありません — bridge スコープのキーを発行して設定に入力してください', 'status.deviceConflict': '同じデバイス id で別のアプリがすでに接続しています — 実行中の他の OpenMake Companion・CLI を終了してください',
    'confirm.title': 'コマンド実行の確認', 'confirm.message': 'エージェントがこの PC でコマンドを実行しようとしています。', 'confirm.detail': 'フォルダ: {0}\n\n{1}', 'confirm.allow': '許可', 'confirm.allowAll': 'このタスク中はすべて許可', 'confirm.deny': '拒否',
    'notice.approval.title': '承認待ち', 'notice.approval.body': 'タスクが承認を待っています: {0}',
    'notice.question.title': '回答待ち', 'notice.question.body': 'タスクが回答を待っています', 'notice.question.bodyAbout': 'タスクが回答を待っています: {0}', 'notice.question.modelSwitch': '割り当てたモデルが今は使えません',
    'settings.title': 'OpenMake Companion 設定', 'settings.server': 'サーバーアドレス', 'settings.serverHelp': 'ブラウザで OpenMake を開くアドレスをそのまま入力してください（例: https://chat.company.co.jp、http://server:3010）。空欄の場合は既定のアドレスを使います。', 'settings.serverInsecure': '暗号化されていない接続（http）です。API キーと作業内容がそのまま送信されるため、社内ネットワークなど信頼できるネットワークでのみ使用してください。', 'settings.serverInvalid': 'サーバーアドレスが正しくありません。http:// または https:// で始まるアドレスを入力してください。', 'settings.apiKey': 'API key（bridge スコープ）', 'settings.browser': 'エージェントのブラウザ使用を許可（専用 Chrome プロファイル）', 'settings.save': '保存', 'settings.saved': '保存しました', 'settings.noEncryption': 'この PC では資格情報の暗号化を使えないため、API key を保存しませんでした',
  },
  zh: {
    'menu.checkUpdates': '检查更新', 'update.title': '更新', 'update.available': '有新版本 {0}。现在下载并安装吗？', 'update.install': '下载并安装', 'update.later': '稍后', 'update.none': '已是最新版本。', 'update.failed': '无法获取更新：{0}', 'update.badHash': '下载的文件与发布的不一致（完整性校验失败），未安装。',
    'tray.tooltip': 'OpenMake Companion', 'menu.status': '状态：{0}', 'menu.connectFolder': '连接工作文件夹…', 'menu.addFolder': '添加工作文件夹…',
    'menu.disconnect': '断开连接', 'menu.disconnectAll': '全部断开', 'menu.openWeb': '在网页中打开', 'menu.settings': '设置…', 'menu.quit': '退出',
    'menu.browser.takeover': '接管浏览器（暂停代理）', 'menu.browser.release': '交还浏览器（恢复代理）', 'menu.browser.stop': '停止浏览器任务',
    'status.idle': '未连接文件夹', 'status.needKey': '需要 API key — 请在设置中输入', 'status.connected': '已连接', 'status.connecting': '连接中…', 'status.reconnecting': '已断开 — 等待重连', 'status.serverError': '服务器错误：{0}',
    'status.auth.apiKeyRevoked': 'API key 已被吊销 — 请生成新密钥并在设置中输入', 'status.auth.apiKeyInvalid': 'API key 缺失或无效 — 请生成新密钥并在设置中输入', 'status.auth.apiKeyExpired': 'API key 已过期 — 请生成新密钥并在设置中输入', 'status.auth.apiKeyInactive': 'API key 已停用 — 请重新启用或在设置中输入新密钥', 'status.auth.accountDisabled': '账户已被停用 — 请联系管理员', 'status.auth.accountDeleted': '账户已被删除 — 请联系管理员', 'status.auth.scopeRequired': '此 API key 没有 bridge 范围 — 请生成具有 bridge 范围的密钥并在设置中输入', 'status.deviceConflict': '另一个应用已使用相同的设备 id 连接 — 请退出正在运行的其他 OpenMake Companion 或 CLI',
    'confirm.title': '确认执行命令', 'confirm.message': '代理想在这台电脑上执行命令。', 'confirm.detail': '文件夹：{0}\n\n{1}', 'confirm.allow': '允许', 'confirm.allowAll': '本任务期间全部允许', 'confirm.deny': '拒绝',
    'notice.approval.title': '等待批准', 'notice.approval.body': '任务正在等待批准：{0}',
    'notice.question.title': '等待回答', 'notice.question.body': '任务正在等待你的回答', 'notice.question.bodyAbout': '任务正在等待你的回答：{0}', 'notice.question.modelSwitch': '所分配的模型暂时无法使用',
    'settings.title': 'OpenMake Companion 设置', 'settings.server': '服务器地址', 'settings.serverHelp': '请输入在浏览器中打开 OpenMake 时使用的地址（例如 https://chat.company.com、http://server:3010）。留空则使用默认地址。', 'settings.serverInsecure': '这是未加密的连接（http）。API key 和任务内容将以明文发送，请仅在公司内网等可信网络中使用。', 'settings.serverInvalid': '服务器地址不正确。请输入以 http:// 或 https:// 开头的地址。', 'settings.apiKey': 'API key（bridge 范围）', 'settings.browser': '允许代理使用浏览器（专用 Chrome 配置文件）', 'settings.save': '保存', 'settings.saved': '已保存', 'settings.noEncryption': '这台电脑无法使用凭据加密，因此没有保存 API key',
  },
  de: {
    'menu.checkUpdates': 'Nach Updates suchen', 'update.title': 'Update', 'update.available': 'Version {0} ist verfügbar. Jetzt herunterladen und installieren?', 'update.install': 'Herunterladen und installieren', 'update.later': 'Später', 'update.none': 'Sie sind auf dem neuesten Stand.', 'update.failed': 'Update konnte nicht abgerufen werden: {0}', 'update.badHash': 'Die heruntergeladene Datei stimmt nicht mit der veröffentlichten überein (Integritätsprüfung fehlgeschlagen). Sie wurde nicht installiert.',
    'tray.tooltip': 'OpenMake Companion', 'menu.status': 'Status: {0}', 'menu.connectFolder': 'Arbeitsordner verbinden…', 'menu.addFolder': 'Arbeitsordner hinzufügen…',
    'menu.disconnect': 'Trennen', 'menu.disconnectAll': 'Alle trennen', 'menu.openWeb': 'Im Web öffnen', 'menu.settings': 'Einstellungen…', 'menu.quit': 'Beenden',
    'menu.browser.takeover': 'Browser übernehmen (Agent pausieren)', 'menu.browser.release': 'Browser zurückgeben (Agent fortsetzen)', 'menu.browser.stop': 'Browser-Aufgabe stoppen',
    'status.idle': 'Kein Ordner verbunden', 'status.needKey': 'API key erforderlich — in den Einstellungen eingeben', 'status.connected': 'Verbunden', 'status.connecting': 'Verbinden…', 'status.reconnecting': 'Getrennt — warte auf Wiederverbindung', 'status.serverError': 'Serverfehler: {0}',
    'status.auth.apiKeyRevoked': 'Der API key wurde widerrufen — neuen Schlüssel erstellen und in den Einstellungen eingeben', 'status.auth.apiKeyInvalid': 'Der API key fehlt oder ist ungültig — neuen Schlüssel erstellen und in den Einstellungen eingeben', 'status.auth.apiKeyExpired': 'Der API key ist abgelaufen — neuen Schlüssel erstellen und in den Einstellungen eingeben', 'status.auth.apiKeyInactive': 'Der API key ist deaktiviert — wieder aktivieren oder neuen Schlüssel in den Einstellungen eingeben', 'status.auth.accountDisabled': 'Ihr Konto wurde deaktiviert — wenden Sie sich an Ihren Administrator', 'status.auth.accountDeleted': 'Ihr Konto wurde gelöscht — wenden Sie sich an Ihren Administrator', 'status.auth.scopeRequired': 'Dieser API key hat keinen bridge-Bereich — Schlüssel mit bridge-Bereich erstellen und in den Einstellungen eingeben', 'status.deviceConflict': 'Eine andere App ist bereits mit derselben Geräte-ID verbunden — beenden Sie die andere laufende OpenMake Companion- oder CLI-Instanz',
    'confirm.title': 'Befehl bestätigen', 'confirm.message': 'Der Agent möchte auf diesem PC einen Befehl ausführen.', 'confirm.detail': 'Ordner: {0}\n\n{1}', 'confirm.allow': 'Erlauben', 'confirm.allowAll': 'Für diese Aufgabe alle erlauben', 'confirm.deny': 'Ablehnen',
    'notice.approval.title': 'Genehmigung erforderlich', 'notice.approval.body': 'Eine Aufgabe wartet auf Genehmigung: {0}',
    'notice.question.title': 'Antwort erforderlich', 'notice.question.body': 'Eine Aufgabe wartet auf Ihre Antwort', 'notice.question.bodyAbout': 'Eine Aufgabe wartet auf Ihre Antwort: {0}', 'notice.question.modelSwitch': 'Das zugewiesene Modell ist gerade nicht nutzbar',
    'settings.title': 'OpenMake Companion – Einstellungen', 'settings.server': 'Serveradresse', 'settings.serverHelp': 'Geben Sie die Adresse ein, mit der Sie OpenMake im Browser öffnen (z. B. https://chat.firma.de oder http://server:3010). Leer lassen, um die Standardadresse zu verwenden.', 'settings.serverInsecure': 'Diese Verbindung ist nicht verschlüsselt (http). API-Key und Aufgabeninhalte werden unverschlüsselt übertragen – nur in einem vertrauenswürdigen Netzwerk wie dem Firmennetz verwenden.', 'settings.serverInvalid': 'Die Serveradresse ist ungültig. Geben Sie eine Adresse ein, die mit http:// oder https:// beginnt.', 'settings.apiKey': 'API key (bridge-Bereich)', 'settings.browser': 'Dem Agenten die Browsernutzung erlauben (eigenes Chrome-Profil)', 'settings.save': 'Speichern', 'settings.saved': 'Gespeichert', 'settings.noEncryption': 'Auf diesem PC ist keine Verschlüsselung für Zugangsdaten verfügbar – der API key wurde nicht gespeichert',
  },
};
export const DEFAULT_LOCALE = 'ko';

/** 서버가 인증 사유로 닫은 연결의 상태 코드(코어 AUTH_CLOSE_REASONS) → 문구 키. */
export const AUTH_STATUS_KEYS = {
  api_key_revoked: 'status.auth.apiKeyRevoked', api_key_invalid: 'status.auth.apiKeyInvalid', api_key_expired: 'status.auth.apiKeyExpired',
  api_key_inactive: 'status.auth.apiKeyInactive', account_disabled: 'status.auth.accountDisabled', account_deleted: 'status.auth.accountDeleted',
  bridge_scope_required: 'status.auth.scopeRequired',
};

/** 같은 기기 id 로 다른 앱이 이미 연결돼 있어 서버가 거절한 연결의 상태 코드(코어 DEVICE_CONFLICT_REASON)의 문구 키. 인증 닫힘이 아니다. */
export const DEVICE_CONFLICT_STATUS_KEY = 'status.deviceConflict';

/** 인증 사유로 닫힘을 뜻하는 상태 코드인가 — 설정 저장 때 key 가 그대로여도 다시 연결하는 근거. */
export function isAuthClosed(code) {
  return Object.prototype.hasOwnProperty.call(AUTH_STATUS_KEYS, code);
}

/** OS 언어(예: 'ko-KR', 'zh-CN') → 지원 언어. 모르면 기본 언어. */
export function pickLocale(osLocale) {
  const base = String(osLocale || '').toLowerCase().split(/[-_]/)[0];
  return Object.prototype.hasOwnProperty.call(MESSAGES, base) ? base : DEFAULT_LOCALE;
}

/** 문구 조회 — {0}·{1} 자리에 인자를 넣는다. 없는 키는 키 그대로(누락이 화면에서 드러나게). */
export function translate(locale, key, ...args) {
  const text = (MESSAGES[locale] ?? MESSAGES[DEFAULT_LOCALE])[key] ?? key;
  return text.replace(/\{(\d+)\}/g, (_m, i) => String(args[Number(i)] ?? ''));
}

/**
 * 승인 대기 알림(코어 BridgeNotice) → 알림 제목·본문. 서버가 질문 정보(question: model_switch·ask, 2026-12-20)를 실으면 질문이고,
 * 싣지 않는 구 서버라도 ask_human 은 질문으로 본다. 질문은 웹·iOS 푸시처럼 "답을 기다린다"는 글로 — 역할 모델 전환은 그 뜻을,
 * 질문 앞부분(서버가 가리고 자른 글)이 있으면 그 글을 싣는다. 나머지는 도구 실행 승인(도구 이름, 종전 글 그대로).
 */
export function approvalNoticeText(locale, n) {
  const t = (key, ...args) => translate(locale, key, ...args);
  const kind = n.question ?? (n.toolName === 'ask_human' ? 'ask' : undefined);
  if (!kind) return { title: t('notice.approval.title'), body: t('notice.approval.body', n.toolName) };
  if (kind === 'model_switch') return { title: t('notice.question.title'), body: t('notice.question.bodyAbout', t('notice.question.modelSwitch')) };
  if (n.questionExcerpt) return { title: t('notice.question.title'), body: t('notice.question.bodyAbout', n.questionExcerpt) };
  return { title: t('notice.question.title'), body: t('notice.question.body') };
}
