/**
 * 채팅 답변에 쓰는 설치 문구 — 검토 카드가 뜨는 링크와 함께 나간다.
 * @module install/answer-locales
 */

export interface InstallAnswerText {
    /** 설치·업데이트·이미 최신·판은 같은데 내용이 다름 — `{name}` */
    install: string;
    update: string;
    current: string;
    differs: string;
    /** 카드로 가는 링크 이름 */
    open: string;
    openCurrent: string;
    /** 후보 목록 앞 문장 — `{name}` */
    choices: string;
    choose: string;
    more: string;
    skill: string;
    agent: string;
    mcp: string;
    nothingSelectable: string;
    /** 원본을 읽지 못함(없거나 비공개) · 조회 한도 — `{name}` */
    unreadable: string;
    limited: string;
    openPage: string;
}

export const INSTALL_ANSWER_TEXT: Readonly<Record<string, InstallAnswerText>> = {
    ko: {
        install: '**{name}** 설치를 준비했습니다 — {parts}. 내용을 확인하고 설치를 누르면 설치됩니다.',
        update: '**{name}** 업데이트를 준비했습니다 — {parts}. 바뀌는 내용을 확인하고 누르면 적용됩니다.',
        current: '**{name}** 은(는) 이미 최신입니다 — {parts}.',
        differs: '**{name}** 의 원본은 그대로지만 설치된 내용이 원본과 다릅니다 — {parts}. 적용하면 원본 내용으로 바뀝니다.',
        open: '설치 확인', openCurrent: '설치된 내용 보기',
        choices: '**{name}** 에는 설치할 수 있는 것이 여러 개 있습니다. 번호나 이름으로 골라 주세요.',
        choose: '골라서 설치', more: '외 {n}개',
        skill: '스킬 {n}개', agent: '에이전트 {n}개', mcp: 'MCP 서버 {n}개', nothingSelectable: '지금 설치할 수 있는 항목이 없습니다',
        unreadable: '**{name}** 을(를) 찾지 못했거나 볼 권한이 없습니다. 주소를 확인해 주세요 — 비공개라면 설치 화면에서 접근 토큰을 넣으면 이어서 할 수 있습니다.',
        limited: '지금은 GitHub 조회 한도를 넘어 **{name}** 을(를) 읽지 못합니다. 잠시 뒤 다시 시도하거나 설치 화면에서 접근 토큰을 넣어 주세요.',
        openPage: '설치 화면 열기',
    },
    en: {
        install: '**{name}** is ready to install — {parts}. Review it and press install to finish.',
        update: 'An update for **{name}** is ready — {parts}. Review the changes and apply.',
        current: '**{name}** is already up to date — {parts}.',
        differs: 'The source of **{name}** is unchanged, but what is installed differs from it — {parts}. Applying replaces it with the source.',
        open: 'Review and install', openCurrent: 'View what is installed',
        choices: '**{name}** contains several things you can install. Pick one by number or name.',
        choose: 'Choose and install', more: '{n} more',
        skill: '{n} skill(s)', agent: '{n} agent(s)', mcp: '{n} MCP server(s)', nothingSelectable: 'nothing here can be installed right now',
        unreadable: '**{name}** was not found, or you do not have access to it. Check the address — if it is private, enter an access token on the install page to continue.',
        limited: 'The GitHub request limit has been reached, so **{name}** cannot be read right now. Try again later, or enter an access token on the install page.',
        openPage: 'Open the install page',
    },
    ja: {
        install: '**{name}** のインストールを準備しました — {parts}。内容を確認してインストールを押してください。',
        update: '**{name}** の更新を準備しました — {parts}。変更内容を確認して適用してください。',
        current: '**{name}** はすでに最新です — {parts}。',
        differs: '**{name}** の提供元は変わっていませんが、インストール内容が異なります — {parts}。適用すると提供元の内容に置き換わります。',
        open: 'インストールの確認', openCurrent: 'インストール内容を見る',
        choices: '**{name}** にはインストールできるものが複数あります。番号か名前で選んでください。',
        choose: '選んでインストール', more: 'ほか {n} 件',
        skill: 'スキル {n} 件', agent: 'エージェント {n} 件', mcp: 'MCP サーバー {n} 件', nothingSelectable: '今インストールできる項目はありません',
        unreadable: '**{name}** が見つからないか、アクセス権がありません。アドレスを確認してください。非公開の場合は、インストール画面でアクセストークンを入力すると続けられます。',
        limited: 'GitHub の取得上限に達したため、今は **{name}** を読み込めません。しばらくしてから再試行するか、インストール画面でアクセストークンを入力してください。',
        openPage: 'インストール画面を開く',
    },
    zh: {
        install: '已准备好安装 **{name}** — {parts}。请确认内容后点击安装。',
        update: '已准备好更新 **{name}** — {parts}。请确认变更后应用。',
        current: '**{name}** 已是最新版本 — {parts}。',
        differs: '**{name}** 的来源没有变化，但已安装的内容与来源不同 — {parts}。应用后会替换为来源内容。',
        open: '确认安装', openCurrent: '查看已安装内容',
        choices: '**{name}** 中有多个可安装的项目，请用编号或名称选择。',
        choose: '选择并安装', more: '另有 {n} 个',
        skill: '{n} 个技能', agent: '{n} 个智能体', mcp: '{n} 个 MCP 服务器', nothingSelectable: '目前没有可安装的项目',
        unreadable: '找不到 **{name}**，或没有访问权限。请检查地址；如果来源是私有的，在安装页面输入访问令牌即可继续。',
        limited: '已达到 GitHub 查询上限，暂时无法读取 **{name}**。请稍后再试，或在安装页面输入访问令牌。',
        openPage: '打开安装页面',
    },
    de: {
        install: '**{name}** ist zur Installation bereit — {parts}. Bitte prüfen und auf Installieren klicken.',
        update: 'Ein Update für **{name}** ist bereit — {parts}. Bitte Änderungen prüfen und anwenden.',
        current: '**{name}** ist bereits aktuell — {parts}.',
        differs: 'Die Quelle von **{name}** ist unverändert, aber der installierte Inhalt weicht davon ab — {parts}. Beim Anwenden wird er durch die Quelle ersetzt.',
        open: 'Prüfen und installieren', openCurrent: 'Installierte Inhalte ansehen',
        choices: '**{name}** enthält mehrere installierbare Einträge. Wähle per Nummer oder Name.',
        choose: 'Auswählen und installieren', more: '{n} weitere',
        skill: '{n} Skill(s)', agent: '{n} Agent(en)', mcp: '{n} MCP-Server', nothingSelectable: 'derzeit nichts installierbar',
        unreadable: '**{name}** wurde nicht gefunden oder ist nicht zugänglich. Bitte die Adresse prüfen – ist die Quelle privat, geht es mit einem Zugriffstoken auf der Installationsseite weiter.',
        limited: 'Das GitHub-Abfragelimit ist erreicht, **{name}** kann gerade nicht gelesen werden. Bitte später erneut versuchen oder auf der Installationsseite ein Zugriffstoken eingeben.',
        openPage: 'Installationsseite öffnen',
    },
};
