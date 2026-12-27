/**
 * 문서 파일 제작 요청 — 한국어·영어가 아닌 말(일본어·중국어·독일어·스페인어).
 *
 * 한국어·영어의 판정(file-deliverable-request)처럼 꼼꼼하지 않다. 그래서 **첨부가 있고 부탁이 그 첨부를 가리킬 때만** 확정하고,
 * 알아보지 못하면 종전처럼 채팅 모델이 답한다. 부탁 문장은 정한 모양만 받는다 — 결과의 형식(엑셀·워드·pdf·csv·pptx)과 만들라는 동사,
 * 그리고 그것이 시키는 말임이 드러나야 한다. 방법·코드를 묻거나 남의 말을 옮긴 문장은 뺀다. ppt·PowerPoint 는 채팅 발표자료와 겹쳐
 * "파일" 이라는 말이 붙어야 받는다(한국어와 같다).
 *
 * @module file-request-other-languages
 */

/** 문장 하나의 길이 상한 — 이보다 길면 부탁이 아니라 붙여 넣은 글이다. 뒤따르는 말도 이만큼만 본다 */
const SENTENCE_MAX_CHARS = 300;
/** 부탁 앞에 올 수 있는 배경 문장의 수 */
const MAX_BACKGROUND_SENTENCES = 6;

interface OtherLanguage {
  /** 문서 파일을 만들라는 문장의 모양 — 하나라도 맞으면 된다 */
  orders: readonly RegExp[];
  /** 부탁 문장에 있으면 방법·코드·남의 말 이야기다 */
  notOrder: RegExp;
  /** 첨부를 가리키는 말 */
  points: RegExp;
  /** 만든 파일이 비어 있거나 열리지 않거나 멈춘다는 말 — 앞에서 첨부를 가리키거나 바꾸라고 했으면 고장 난 것은 첨부다 */
  fails?: RegExp;
  /** 앞뒤의 말이 부탁을 거두거나, 다른 것을 달라거나, 남의 말이라고 한다 */
  withdraws: RegExp;
  /**
   * withdraws 에 걸려도 파일의 조건인 말("읽지 못한 곳이 있으면 알려 줘"). 파일에 넣을 것·쓸 곳·"될까요?"·붙인 자료의 이름은 거두는 말과 낱말이
   * 겹치므로(요약·고객·나중에) **문장 전체**가 그 모양일 때만 받는다(*_NOTES) — 낱말만 보면 "고객이 보낸 글"·"요약이 낫겠다" 까지 넘어간다.
   */
  condition: RegExp;
}

/** 로마자 낱말 하나 — 독일어·스페인어는 악센트 글자까지 낱말로 보고, 일본어·중국어는 앞뒤에 붙은 한자·가나를 띄어 쓴 것으로 본다 */
const latin = (words: string): string => `(?<![\\p{L}\\d_-])(?:${words})(?![\\p{L}\\d_])`;
const ascii = (words: string): string => `(?<![a-z0-9_-])(?:${words})(?![a-z0-9_])`;

// ── 일본어 ──────────────────────────────────────────────────────

const JA_FILE = "(?:\\s*(?:の|形式の?)?\\s*(?:ファイル|文書|ドキュメント|シート|表|一覧|データ|形式))";
// "このPDF"·"送ったPDF" 처럼 이미 있는 파일을 가리키는 말은 만들 파일이 아니다
const JA_FORMAT = `(?<!(?:[こそあ]の|添付(?:の|した|された)?|(?:送っ|送付し|アップ(?:ロード)?し|届い|もらっ|いただい|頂い|受け取っ|撮っ|貼っ)た)\\s?)(?:(?:エクセル|スプレッドシート|ワード(?!プレス)|${ascii("excel|word|xlsx|csv|pdf|pptx|docx?")})${JA_FILE}{0,2}|(?:パワーポイント|パワポ|${ascii("power\\s?point|ppt")})(?:\\s*(?:の|形式の?)?\\s*(?:ファイル|データ)))(?:\\s*[(（][^()（）]{0,20}[)）])?`;
const JA_ASK = "(?:(?:ください|下さい)(?:ませ|ませんか)?|ちょうだい|頂戴|(?:ほしい|欲しい)(?:です|の(?:です)?(?:が|けど)?)?|くれ(?:る|ます|ません|ない)?か?な?|(?:もらえ|貰え|いただけ|頂け)(?:る|ます|ません|ない|たら)[^。]{0,12}|(?:もらいたい|いただきたい|頂きたい)(?:です)?|お願い(?:します|いたします|致します|できますか|したいです)?|(?:もらっ|いただい|頂い)ても?(?:いい|よろしい)です?(?:か|でしょうか)|[ねよ])?";
const JA_END = "[。．.!！?？〜~…\\s]*$";
const JA_MAKE = "(?:作成し|作っ|制作し|生成し|出力し|用意し)て";
const JA_TURN = "(?:作成し|作っ|制作し|生成し|出力し|変換し|変え|作り直し|作成し直し|まとめ(?:直し)?|整理し|保存し|書き出し|書き起こし|起こし|打ち込ん|打ち直し|入力し|仕上げ|移し|転記し|落とし込ん)[てで]";
/** 형식을 결과로 받는 조사와 동사 — "ワードで直して" 는 워드에서 고치라는 말이라 "に直して" 만 받는다 */
const JA_INTO = `(?:(?:に|へ|として|で)(?:して|[^、。を]{0,12}?${JA_TURN})|(?:に|へ)直して)`;
const JAPANESE: OtherLanguage = {
  orders: [
    new RegExp(`${JA_FORMAT}\\s*${JA_INTO}(?:おいて)?${JA_ASK}${JA_END}`, "iu"),
    new RegExp(`${JA_FORMAT}\\s*(?:を|が)?(?:新しく|新規で|一つ|1つ|ひとつ)?\\s*${JA_MAKE}${JA_ASK}${JA_END}`, "iu"),
    // "エクセルにして、合計行もつけてください" — 조건이 한 문장으로 이어진다
    new RegExp(`${JA_FORMAT}\\s*(?:${JA_INTO}|を${JA_MAKE})[、,][^。]{1,80}(?:ください|下さい|ほしい(?:です)?|お願いします|もらえますか|いただけますか)${JA_END}`, "iu"),
    // "PDFのまとめをお願いします" 는 그 PDF 를 요약해 달라는 말이다
    new RegExp(`${JA_FORMAT}\\s*(?:(?:への?|に|での?)\\s*まとめ|(?:への?|に|での?)?\\s*(?:変換|作成|出力|保存|生成|制作|化)|[のを]\\s*(?:作成|出力|生成|制作))\\s*(?:を|で)?\\s*(?:お願い(?:します|いたします|致します|できますか|できますでしょうか|したいです)?|希望(?:です|します)?|頼(?:む|みます|めますか))${JA_END}`, "iu"),
    new RegExp(`${JA_FORMAT}\\s*(?:で|にて)\\s*(?:お願い(?:します|いたします|致します)|ください|下さい|ちょうだい|欲しい(?:です)?|ほしい(?:です)?)${JA_END}`, "iu"),
  ],
  notOrder: /方法|やり方|仕方|手順|どうやって|どうすれば|どうしたら|なぜ|どうして|(?<!文字|バー|QR)コード|スクリプト|関数|マクロ|プログラム|教えて|説明|(?:要約|翻訳)(?!して[、,]?[^。]{0,20}(?:エクセル|ワード|excel|word|xlsx|csv|pdf|pptx|docx))|(?<!翻)訳して|という|チャット(?:で|に|上)|って(?:言|書|頼|メール|送)|と(?:言|頼|書|依頼|いう|指示)|たら(?:エラー|失敗|文字化け)|エラー|文字化け|ないで|ボタン|アプリ|画面/i,
  points: /添付|アップ(?:ロード)?|こ(?:の|ちらの?|れ(?:を|ら|で)?)|写真|画像|スキャン|スクショ|手書き|撮っ|送っ|載せ|変換|(?:表|名簿|リスト|一覧|メモ|ノート|原稿|記録|議事録|内容|結果|データ|領収書|レシート)を|^[^。]{2,40}(?:です|でした)[。\s]*$/,
  withdraws: /やっぱ|(?:ちょっと)?待って|間違え|違う(?:写真|ファイル|画像)|まだ(?:作|いい|大丈夫|しな)|(?:作ら|し)なくて|(?:もう|ファイルは|作成は|それは|^)\s*(?:不要|いらない|要らない|必要(?:は|も)?(?:ない|ありません))|(?:後|あと)で|また(?:今度|後|あと|連絡)|今度(?:また|で)|(?:今|今日)は(?:いい|まだ|結構)|キャンセル|代わりに|の?前に|教えて|説明して|翻訳|訳して|英語(?:に|で)|返信|返事|返答|メール|どう(?:思|答|返|すれ|やっ|書)|何て|なんて|って(?:言|書|頼|来|送)|と(?:言わ|頼ま|依頼さ|書かれ|送られ|指示さ|言って)|(?:お客|顧客|上司|部長|課長|先生|社長|取引先|クライアント)|自然な|不自然|失礼|この(?:文|表現|メッセージ)|(?<!文字|バー|QR)コード|スクリプト|関数|マクロ|プログラム|(?:です|ます|でしょう|ません)か[。\s]*$|(?:かな|の)?[?？]\s*$|(?:宿題|課題)(?:です|の(?:文|問)|なん|が出)|^[^。]{0,24}(?:様|御中|各位|殿)[\s、,]*$|ご提出/,
  condition: /(?:ば|たら|場合は?|ときは?)[、,]?[^。]{0,40}(?:教えて|知らせて|連絡)/,
};

// ── 중국어(간체·번체) ───────────────────────────────────────────

const ZH_FILE = "(?:\\s*(?:格式的?|的)?\\s*(?:文件|文档|文檔|文稿|档案|檔案|檔|工作表|工作簿|活頁簿|表格|表|版本|版|格式))";
const ZH_FORMAT = `(?:(?:电子表格|電子表格|試算表|${ascii("excel|word|xlsx?|csv|pdf|pptx|docx?")})${ZH_FILE}{0,2}|${ascii("ppt|power\\s?point")}(?:\\s*格式的?)?\\s*(?:文件|文档|文檔|檔案|檔)|[\\u4e00-\\u9fff]{1,6}\\s*[（(]\\s*(?:xlsx?|csv|pdf|docx?|pptx)\\s*[)）])`;
// 되풀이는 둘까지이고 "能…的" 은 的 로 끝나야 한다 — 상한 없이 겹치면 같은 글자가 이어진 글에서 끝나지 않는다
const ZH_COUNT = "(?:(?:(?:一|1)?\\s?[个個份张張]|新的|标准|標準|(?:能|可以?|方便|标准|標準)[\\u4e00-\\u9fff]{0,4}的)\\s?){0,2}";
const ZH_TAIL = "\\s*(?:出来|出來)?\\s*(?:给我|給我|发给我|發給我|吧|呗|就行|就好|即可|好吗|好嗎|可以吗|可以嗎|行吗|行嗎|吗|嗎|呢)?\\s*(?:$|[，,。.！!？?；;：:(（~～])";
const ZH_ASK = "^(?=.*(?:请|請|帮|幫|麻烦|麻煩|给我|給我|劳烦|勞煩|辛苦|拜托|拜託|我(?:想|要|需要)|需要|(?:能|可)(?:不能|否|不可以|以)|(?:^|[，,。\\s])(?:把|将|將|用|根据|根據|按照?|照着|依照)))";
const ZH_PERSON = "(?:老板|老闆|老师|老師|客户|客戶|同事|经理|經理|领导|主管)";
const ZH_NOTES = [
  "(?:请|請|并|並|再)?在?(?:最后|最後|末尾|结尾|結尾|开头|開頭|文末)(?:请|請|再|也)?(?:加上?|附上?|添加|写上?|寫上?)(?:(?:一|1)?[个個份段])?(?:简短的?|簡短的?)?(?:总结|總結)",
  `${ZH_PERSON}(?:今天|明天|后天|後天|下午|下周|下週)?(?:要用|要看|急用|急需)`,
  `(?:[这這]?是|要)?(?:给|給)${ZH_PERSON}(?:看|用)的?`,
  "(?:可以|行|好)(?:吗|嗎)",
  "[这這]是(?:我们?|我們|公司)?的?(?:客户|客戶|同事)的?(?:名单|名單|列表|清单|清單|资料表?|資料表?|通讯录|通訊錄)",
].join("|");
const ZH_THEN = "(?:[，,]|但是?|可是?|不过|不過|然后|然後|却|卻)\\s*(?:打开|打開|文件|檔案|但是?|可是?|却|卻|就|都|一直|后|後|里面|裡面|全){0,3}\\s*(?:是|为|為|变成|變成)?";
const ZH_BROKEN = "(?:空白的?|空的|[损損][坏壞]的?了?|[坏壞]了|打不[开開]了?|卡住了?|卡死了?|死机了?|[当當][机機]了?|[闪閃]退了?|崩[溃潰]了?|[没沒]反[应應])\\s*(?=$|[，,。.！!；;])";
/** "空白的单元格填0" 처럼 뒤가 이어지면 파일에 넣을 내용이다 */
const ZH_FAILS = `${ZH_THEN}${ZH_BROKEN}`;
/** 결과가 그렇다거나, 만드는 도중에 멈추거나 빈 것이 나왔다 — 첨부를 가리켜도 만든 파일 이야기다 */
const ZH_RESULT_FAILS = `(?:结果|結果)\\s*(?:都|全|却|卻)?\\s*(?:是|为|為|变成|變成)?${ZH_BROKEN}|(?:生成|导出|導出|匯出|输出|輸出)[^，,。]{0,40}${ZH_THEN}(?!打不|[损損]|[坏壞])${ZH_BROKEN}`;
const CHINESE: OtherLanguage = {
  orders: [
    new RegExp(`${ZH_ASK}.*?(?:做|整理|转|轉|转换|轉換|转化|改|生成|制作|製作|导出|導出|匯出|输出|輸出|保存|存|另存|汇总|彙整|彙總|合并|合併|排版?|录入|錄入|录|抄|填|放|写|寫|弄|变|變|搞|打|誊|謄|登记|登記)\\s*(?:成|为|為|到|进|進)\\s*${ZH_COUNT}${ZH_FORMAT}(?:里|裡|中)?${ZH_TAIL}`, "iu"),
    new RegExp(`${ZH_ASK}.*?(?:做|生成|制作|製作|创建|創建|新建|建|出|写|寫|整理|导出|導出|匯出|输出|輸出|给我|給我|要)\\s*(?:出)?\\s*(?:(?:一|1)?\\s*[个個份张張]\\s*[^，。,！？!?这這那]{0,14}?)?${ZH_FORMAT}${ZH_TAIL}`, "iu"),
    // "生成一份Word会议纪要" — 형식이 문서를 꾸민다. 문서의 이름으로 끝나야 하고, 그 파일의 내용이나 쓰는 법을 달라는 말은 아니다
    new RegExp(`${ZH_ASK}.*?(?:做|生成|制作|製作|写|寫|整理|出)\\s*(?:出|成)?\\s*(?:一|1)?\\s*[个個份张張]\\s*${ZH_FORMAT}(?![\\u4e00-\\u9fff]{0,6}(?:内容|內容|要点|要點|摘要|意见|意見|公式|[说說]明|心得|使用|技巧|分析报|分析報|[处處]理))[\\u4e00-\\u9fff]{0,6}(?:表|[单單]|[单單][据據]|[报報]告|[纪紀]要|[简簡][历歷]|合同|合約|文件|文[档檔]|手[册冊]|台[账賬]|日程|[记記][录錄]|模板|[证證]明|通知|目[录錄]|稿|函|[书書])${ZH_TAIL}`, "iu"),
    new RegExp(`^(?:生成|制作|製作|做成?|整理成|转成|轉成|导出(?:为|成)?|匯出(?:為|成)?)\\s*${ZH_COUNT}${ZH_FORMAT}${ZH_TAIL}`, "iu"),
  ],
  notOrder: new RegExp(`怎么|怎麼|如何|怎样|怎樣|方法|步骤|步驟|教我|教程|为什么|為什麼|为何|為何|代码|代碼|程式|脚本|腳本|函数|函數|宏|巨集|程序|接口|按钮|按鈕|用户|用戶|的时候|的時候|报错|報錯|乱码|亂碼|这句|這句|是不是|不要做|别做|系[统統]自[动動]|不用(?:做|了|弄|转|轉|生成)|不需要(?:做|转|轉|生成|文件|檔案)|已经|已經|(?:老板|老闆|老师|老師|客户|客戶|同事|经理|經理|领导|主管)(?:说|說|让|讓|叫|要|发|發)|(?:翻译|翻譯)(?![^。]{0,14}[，,](?:并|並|然后|然後|再)?[^。，,]{0,8}(?:做|存|整理|导|導|匯|生成|转|轉|写|寫|放))|解释|解釋|(?:聊天|对话|對話)(?:里|裡|中|框)|${ZH_RESULT_FAILS}`),
  fails: new RegExp(ZH_FAILS),
  points: /附件|附上|附的|上传|上傳|[这這](?![句樣样么麼]|段话|段話|个说法|個說法)|转(?:换)?[成为到]|轉(?:換)?[成為到]|图片|圖片|图里|圖裡|照片|截图|截圖|扫描|掃描|手写|手寫|拍(?:的|了|好|下|照)|发的|發的/,
  withdraws: /算了|先不|等等|不对|不對|[发發弄搞]错|[发發弄搞]錯|[别別](?:直接)?(?:写|寫|做|生成|给|給)|题目|題目|(?:面试|面試|考试|考試)[题題]|(?:设计|設計)[^。]{0,6}方案|你的思路|不用(?:做|了|弄|转|轉|生成)|不需要|别做|不要(?:做|生成|转|轉)|等(?:我|会|會|一下|下次|之后|之後|齐|齊|到)|(?:以后|以後|之后|之後|回头|回頭|改天|晚点|晚點|稍后|稍後|下次)(?:再|会|會|跟)|取消|翻译|翻譯|回复|回覆|回信|答复|答覆|解释|解釋|总结|總結|告诉我|告訴我|教我|如何|怎么|怎麼|怎样|怎樣|哪(?:个|個|里|裡|种|種)|什么|什麼|代码|代碼|脚本|腳本|函数|函數|程序|程式|巨集|[吗嗎呢][。\s]*$|[？?]\s*$|[这這](?:句|段话|段話|样说|樣說|个说法|個說法)|(?:老板|老闆|老师|老師|客户|客戶|同事|经理|經理|领导|主管|对方|對方)|(?:之前|以前)先|先(?:帮|幫|告|看|说|說|检查|檢查)|邮件|郵件|作业|作業|语气|語氣|自然|^(?:尊敬的|亲爱的|親愛的)|敬上|此致|祝好/,
  condition: new RegExp(`(?:如果|若|要是|有|遇到)[^。]{0,40}(?:告诉我|告訴我|说明|說明|标|標|注明|註明)|^(?:${ZH_NOTES})[。.!！?？]*$`),
};

// ── 독일어 ──────────────────────────────────────────────────────

const DE_FILE = "(?:[\\s-]*(?:dateien|datei|tabellen|tabelle|dokumente?|listen?|formats?|formate|sheets?|(?:arbeits)?(?:mappen?|blatt|blätter)|files?|vorlagen?|übersicht|version|fassung))";
/** 형식 뒤에 올 수 있는 말 — 다른 낱말이 붙거나 오면("Excel-Formel", "PDF Seite 3") 그 파일이 아니라 그것을 달라는 말이다 */
const DE_AFTER = "(?!-)(?=\\s*(?:[^\\p{L}\\d\\s]|$)|\\s+(?:aus|mit|von|vom|für|fürs|zu[mr]?|und|oder|bitte|um|an|auf|in[ms]?|nach|per|hier|dar?aus|dazu|davon|dafür|damit|wäre|werden|gern|gerne|haben|ohne|pro|je|anhand|basierend|samt|inklusive|inkl|sowie|mal|zusammen|ab|ein|(?:ab|aus|ein|er|um|über|an|zusammen)?(?:stellen|machen|wandeln|konvertieren|speichern|tragen|exportieren|legen|generieren|packen|bringen|fassen|schreiben|tippen|geben|bauen|setzen|führen)|verwandeln|überführen|übertragen)(?![\\p{L}\\d_]))";
const DE_FORMAT = `(?:${latin(`(?:excel|word|xlsx|csv|pdf|pptx|docx?)${DE_FILE}?`)}|${latin("(?:power\\s?point|ppt)[\\s-]*(?:dateien|datei|files?)")}|[\\p{L}-]+\\s*\\(\\s*\\.?(?:xlsx|csv|pdf|docx?|pptx)\\s*\\))${DE_AFTER}`;
const DE_VERB = "(?:erstell|mach|konvertier|exportier|übertrag|bring|pack|fass|generier|bau|leg|schreib|setz|tipp|trag|füg)(?:e|en\\s+sie|t)?|(?:wand|verwand)(?:le|el|eln\\s+sie)|speicher(?:e|n\\s+sie)?|gib|geben\\s+sie";
const DE_INFINITIVE = "erstellen|machen|umwandeln|verwandeln|konvertieren|speichern|übertragen|exportieren|anlegen|generieren|packen|bringen|zusammenfassen|eintragen|schreiben|abtippen|ausgeben|bauen|umsetzen|überführen";
/** 결과를 꾸미는 낱말 — 전치사나 "이·그·내" 가 오면 만들 파일이 아니라 이미 있는 파일 이야기다("eine Zusammenfassung zu diesem PDF") */
const DE_WORD = "(?!(?:zu[mr]?|vo[nm]|über|aus|mit|für|in[ms]?|an|am|auf|bei|nach|als|und|oder|dies\\p{L}*|jene\\p{L}*|d(?:er|ie|as|en|em|es)|(?:mein|dein|unser|ihr|sein)\\p{L}*)\\s)[\\p{L}\\d-]+\\s+";
const DE_ARTICLE = `(?<![\\p{L}\\d_-])(?:(?:in|als|per)\\s+(?:eine?[rmn]?\\s+)?(?:${DE_WORD}){0,2}?|(?:im|ins|zum|zur|in\\s+d(?:as|ie|en))\\s+(?=\\S{1,12}[\\s-]?format)|eine?n?\\s+(?:${DE_WORD}){0,3}?)`;
/** "zu einer PDF" 는 바꾸라는 동사일 때만 결과다 */
const DE_TURN_INTO = `(?<![\\p{L}\\d_-])zu\\s+(?:eine[rm]\\s+)?(?:${DE_WORD}){0,2}?`;
const DE_GREETING = "^(?:(?:hallo|hi|hey|guten\\s+(?:tag|morgen|abend)|moin)[^,!.\\n]{0,20}[,!.]\\s*)?";
/** 먼저 할 일을 한 문장에 이어 적은 말("Übersetze den Text und erstelle …") */
const DE_FIRST = "(?:(?:bitte\\s+)?(?:übersetze?|ordne|sortiere?|bereinige?|korrigiere?|prüfe?|kürze?|fasse?)\\s[^,.?!]{3,80}?\\s+und\\s+)?";
const DE_PLACE = "(?:am\\s+(?:ende|anfang|schluss)|oben|unten|auf\\s+der\\s+(?:ersten|letzten)\\s+seite)";
const DE_NOTES = [
  `(?:(?:und|bitte|auch|noch|mit|füge?|ergänze?|eine[rn]?|kurze[rn]?)\\s){0,5}zusammenfassung\\s${DE_PLACE}(?:\\s(?:bitte|hinzu|ein|an|wäre\\s(?:gut|schön|super|toll)))?`,
  `${DE_PLACE}\\s(?:(?:bitte|noch|auch)\\s){0,2}eine\\s(?:kurze\\s)?zusammenfassung`,
  "(?:(?:später\\s)?brauchen?\\s(?:ich|wir)|(?:ich|wir)\\sbrauchen?)\\s(?:sie|es|die\\sdatei)\\s(?:(?:später|morgen|heute)\\s)?für\\s(?:eine?n?|die|den|das|meine?n?|unsere?n?)\\s(?!(?:antwort|e-mail|mail|nachricht|hausaufgabe|zusammenfassung)(?!\\p{L}))[\\p{L}-]{2,30}",
  "(?:das|die|sie|es)\\sist\\sfür\\s(?:eine?n?|die|den|meine?n?|unsere?n?)\\s(?:kund(?:e|in|en)|chef(?:in)?|kolleg(?:e|in|en))",
  "(?:(?:wäre|ist)\\sdas\\s(?:möglich|machbar|okay|ok|in\\sordnung)|geht\\sdas)",
  "(?:hier|das|anbei|im\\sanhang)\\s(?:ist|sind)\\s(?:die|eine|meine|unsere)\\s(?:liste|tabelle|übersicht|adressen|daten)\\s(?:meiner|unserer|aller|der)\\s(?:kunden|kollegen)",
].join("|");
const DE_BAD = "(?:leer|beschädigt|kaputt|defekt|fehlerhaft|korrupt|unlesbar)";
/** 만들고 나서 비어 있거나 열리지 않거나 멈춘다는 말 — 고장 신고다(ES_FAILS 와 같다) */
const DE_FAILS = `(?:(?:,|(?<![\\p{L}\\d_-])(?:und|aber|doch|dann|danach))\\s+(?:(?:und|aber|doch|dann|danach)\\s+){0,2}(?:(?:sie|es|er|die\\s+datei|das\\s+programm)\\s+)?(?:(?:bleibt|ist|wird)\\s+(?:(?:sie|es|er|dann|immer|nur|ganz|komplett|völlig)\\s+){0,2}(?:${DE_BAD}|hängen|stehen)|hängt(?:\\s+(?:sie|es|er))?(?:\\s+sich)?(?:\\s+auf)?|stürzt(?:\\s+(?:sie|es|er))?\\s+ab|friert(?:\\s+(?:sie|es|er))?\\s+ein|schließt\\s+sich|(?:öffnet|lädt|startet|funktioniert|geht)(?:\\s+sich)?\\s+nicht|lässt\\s+sich\\s+nicht\\s+öffnen)|datei,\\s+die\\s+(?:${DE_BAD}\\s+ist|sich\\s+nicht\\s+öffnen\\s+lässt)|(?<![\\p{L}\\d_-])eine?n?\\s+(?:beschädigt|kaputt|defekt|fehlerhaft|korrupt)e[ns]?\\s+(?:excel|word|xlsx|csv|pdf|pptx|docx?))(?=\\s*(?:[^\\p{L}\\d\\s]|$))`;
const GERMAN: OtherLanguage = {
  orders: [
    new RegExp(`${DE_GREETING}${DE_FIRST}(?:bitte[,\\s]+)?(?:${DE_VERB})\\s[^.?!]{0,160}?${DE_ARTICLE}${DE_FORMAT}`, "iu"),
    new RegExp(`${DE_GREETING}(?:bitte[,\\s]+)?(?:(?:ver|um)?wand(?:le|el|eln\\s+sie)|konvertier(?:e|en\\s+sie)?)\\s[^.?!]{0,160}?${DE_TURN_INTO}${DE_FORMAT}`, "iu"),
    new RegExp(`${DE_GREETING}(?:kannst|könntest|würdest|können|könnten|würden)\\s+(?:du|sie)\\s[^.?!]{0,160}?${DE_ARTICLE}${DE_FORMAT}[^.?!]{0,60}?${latin(DE_INFINITIVE)}`, "iu"),
    new RegExp(`(?=.*${latin("bitte")})^[^.?!]{3,160}?${DE_ARTICLE}${DE_FORMAT}[^.?!]{0,40}?${latin(DE_INFINITIVE)}`, "iu"),
    new RegExp(`${DE_GREETING}(?:ich|wir)\\s+(?:brauchen?|benötigen?|hätten?\\s+gerne?|möchten?|bräuchten?)\\s[^.?!]{0,120}?${DE_ARTICLE}${DE_FORMAT}`, "iu"),
    // "Die Liste hier hätte ich gerne als xlsx", "Aus der Liste brauche ich eine CSV"
    new RegExp(`^[^.?!]{3,100}?\\s(?:hätte|brauche|bräuchte|benötige|möchte)\\s+ich\\s[^.?!]{0,60}?${DE_ARTICLE}${DE_FORMAT}`, "iu"),
  ],
  notOrder: new RegExp(`${latin("wie|warum|weshalb|wieso|code|skript|script|makro|funktion|formel|python|vba|anleitung|button|erklär\\p{L}*|übersetz\\p{L}*(?![^.?!]{3,80}\\sund\\s+(?:erstell|mach|speicher|exportier|schreib|pack|leg))|im\\s+chat|nicht\\s+(?:als|in|nötig|erstellen|machen|umwandeln|speichern)|gesagt|sagt|schreibt|schrieb|fehler\\p{L}*|damals|gestern")}`, "iu"),
  fails: new RegExp(DE_FAILS, "iu"),
  points: new RegExp(`${latin("angehängt\\p{L}*|anhang|anbei|beigefügt\\p{L}*|beiliegend\\p{L}*|hochgeladen\\p{L}*|dies(?:e|er|es|en|em)?|foto\\p{L}*|bild(?:er|ern)?|(?:ein|ge|ab)*scan\\p{L}*|screenshots?|hier|(?:um)?wand\\p{L}*|konvertier\\p{L}*|aus\\s+(?:der|dem|den|meine[nmr])|daraus|davon|hieraus|abfotografiert\\p{L}*|handschriftlich\\p{L}*")}`, "iu"),
  withdraws: new RegExp(`${latin("doch\\s+nicht|noch\\s+nicht|vergiss|stopp?|nee|moment\\s+mal|melde\\s+mich|später|erst(?:mal|\\s+(?:morgen|wenn|mal))|warte|abbrechen|stattdessen|lieber|nicht\\s+(?:nötig|erstellen|machen|umwandeln|mehr)|übersetz\\p{L}*|antworten?\\s+(?:soll|kann|auf)|(?:eine|als)\\s+antwort|erklär\\p{L}*|zusammenfassung|wie|warum|was\\s+(?:meinst|hältst|soll|ist)|kling\\p{L}*|formulier\\p{L}*|code|skript|script|makro|schrieb|schreibt|(?:mir|uns)\\s+geschrieben|sehr\\s+geehrte\\p{L}*|mit\\s+freundlichen|meinte|sagte|gesagt|chef(?:in)?|kund(?:e|in|en)|kolleg(?:e|in|en)|mail|e-mail|nachricht|hausaufgabe|bevor|sag\\s+mir|vorher|zuerst")}|\\?\\s*$`, "iu"),
  condition: new RegExp(`${latin("wenn|falls|sofern")}|^(?:${DE_NOTES})\\s*[.!?]*$`, "iu"),
};

// ── 스페인어 ────────────────────────────────────────────────────

/** 형식 바로 뒤에서 그 파일이 깨졌다고 하는 말 — "genera el Excel dañado" 는 만들라는 말이 아니라 고장 신고다. "bloqueado con contraseña"·"cortado a tamaño A5" 는 바라는 결과다 */
const ES_BROKEN = "(?:(?:dañad|estropead|averiad|equivocad|descuadrad|desconfigurad)[oa]|(?:cortad|truncad)[oa](?!\\s+(?:en|por|al?|para)\\s))";
const ES_BAD = "(?:tod[oa]\\s+)?(?:vací[oa]|mal|en\\s+blanco|dañad[oa]|corrupt[oa]|rot[oa]|congelad[oa]|colgad[oa]|bloquead[oa]|atascad[oa]|pillad[oa])";
/** 만들고 나서 꺼지거나 비어 있거나 열리지 않는다는 말 — 뒤에 다른 것이 이어지면("abre y se cierra cada tienda") 파일에 넣을 내용이다 */
const ES_FAILS = `(?:(?:,|(?<![\\p{L}\\d_-])(?:y|pero|luego|después|entonces))\\s+(?:se\\s+(?:me\\s+)?(?:cierra|cuelga|bloquea|congela|rompe|corrompe|daña|corta|detiene|para|apaga|reinicia|queda\\s+${ES_BAD})|no\\s+(?:abre|carga|funciona|responde|termina)|falla)|(?<![\\p{L}\\d_-])(?:y|pero|luego|después|entonces)\\s+(?:sale|aparece|está|queda)\\s+${ES_BAD})(?=\\s*(?:[^\\p{L}\\d\\s]|$)|\\s+(?:al|cuando|sol[oa]|siempre|nunca|en\\s+mi|(?:la|el)\\s+(?:app|aplicación|programa|hoja|archivo|fichero|documento))(?![\\p{L}\\d_]))`;
/** 형식 뒤에 올 수 있는 말 — "PDF parecidos a este" 처럼 다른 낱말이 오면 만들 파일이 아니다 */
const ES_AFTER = `(?!-)(?!\\s+${ES_BROKEN}(?![\\p{L}\\d_]))(?=\\s*(?:[^\\p{L}\\d\\s]|$)|\\s+(?:con|de|del|al?|para|y|e|o|por|en|usando|desde|que|donde|sin|según|sobre|basad[oa]|editable|nuev[oa]|limpi[oa]|list[oa]|gracias|y[ao]|\\p{L}{3,}(?:ndo|ad[oa]))(?![\\p{L}\\d_]))`;
const ES_FORMAT = `(?:${latin("excel|word|xlsx|csv|pdf|pptx|docx?")}|(?<=(?:archivo|fichero)\\s+(?:de\\s+)?)${latin("power\\s?point|ppt")})${ES_AFTER}`;
const ES_OBJECT = "(?:me|lo|la|los|las|melo|mela|melos|melas)?";
const ES_VERB = `(?:convi[eé]rt[ea]|cr[eé][ae]|haz|h[aá]ga|gen[eé]r[ae]|p[aá]s[ae]|transf[oó]rm[ae]|prep[aá]r[ae]|exp[oó]rt[ae]|gu[aá]rd[ae]|p[oó]n(?:ga)?|elab[oó]r[ae]|[aá]rm[ae]|red[aá]ct[ae]|m[oó]nt[ae]|d[aá]|organ[ií][zc][ae]|m[eé]t[ea]|v[uú][eé]lc[a]|j[uú]nt[ae]|re[uú]ne|transcr[ií]b[ea])${ES_OBJECT}`;
const ES_INFINITIVE = `(?:convertir|crear|hacer|generar|pasar|transformar|preparar|exportar|guardar|poner|elaborar|armar|redactar|montar|organizar|meter|volcar|juntar|transcribir)${ES_OBJECT}`;
const ES_SUBJUNCTIVE = "(?:conviertas|crees|hagas|generes|pases|transformes|prepares|exportes|guardes|pongas|elabores|armes|montes|organices|metas|vuelques|juntes|transcribas)";
/** 만들 파일을 부르는 말 — "un archivo de Excel" 은 결과지만 "un ejemplo de este pdf" 는 이미 있는 파일 이야기다 */
const ES_FILE = "(?:archivo|fichero|documento|hoja(?:\\s+de\\s+cálculo)?|tabla|planilla|lista(?:do)?|informe|reporte|libro|plantilla|versión|copia|presentación|formato)";
const ES_QUALITY = "(?:nuev[oa]|sol[oa]|únic[oa]|mism[oa]|buen|simple|sencill[oa]|editable|limpi[oa]|ordenad[oa])";
const ES_RESULT = `(?<![\\p{L}\\d_-])(?:(?:en|a|como)\\s+(?:un[ao]?\\s+|(?:el\\s+)?(?=formato))?|(?<!(?:^|\\s)(?:de|del|sobre|con|desde|en|para|según|por)\\s)un[ao]?\\s+)(?:${ES_QUALITY}\\s+)?(?:${ES_FILE}\\s+(?:${ES_QUALITY}\\s+)?(?:(?:de|en|tipo|formato)\\s+){0,2})?`;
const ES_GREETING = "^[¡¿\\s]*(?:(?:hola|buenas|buenos\\s+días|buenas\\s+tardes)[^,!.\\n]{0,20}[,!.]\\s*[¿¡]?\\s*)?(?:por\\s+favor[,\\s]+)?(?:(?:con|a\\s+partir\\s+de|de|desde)\\s[^.?!]{2,80}?,?\\s+[¿¡]?|[^.?!]{3,100}?así\\s+que\\s+)?";
/** 먼저 할 일을 한 문장에 이어 적은 말("Resume este documento y guárdalo …") */
const ES_FIRST = "(?:(?:res[uú]m[ea]|tradu(?:ce|zca)|ord[eé]n[ae]|corrige|limpia|revisa|une|junta|organiza)(?:me|lo|la)?\\s[^,.?!]{3,80}?\\s+y\\s+)?";
const ES_NOTES = [
  "(?:(?:y|por\\sfavor,?|también)\\s)?(?:incluye|añade|agrega|pon)(?:me|le)?\\s(?:también\\s)?un\\s(?:(?:breve|pequeño)\\s)?resumen\\s(?:breve\\s)?(?:al\\s(?:final|principio|inicio)|en\\s(?:otra|una|la\\s(?:primera|última))\\s(?:hoja|página))",
  "(?:l[oa]s?\\s(?:necesito|quiero)|es)\\spara\\s(?:una?|el|la|mi|nuestr[oa])\\s(?:cliente|jef[ea]|profesora?|compañer[ao])",
  "ord[eé]na(?:l[oa]s?)?\\sprimero\\spor\\s[^,.?!]{2,40}",
  "(?:es|sería)\\sposible",
].join("|");
const SPANISH: OtherLanguage = {
  orders: [
    new RegExp(`${ES_GREETING}${ES_FIRST}${ES_VERB}\\s[^.?!]{0,160}?${ES_RESULT}${ES_FORMAT}`, "iu"),
    new RegExp(`${ES_GREETING}(?:me\\s+)?(?:puedes|podrías|puede|podría|podéis|pueden)\\s+(?:por\\s+favor\\s+)?${ES_INFINITIVE}\\s[^.?!]{0,160}?${ES_RESULT}${ES_FORMAT}`, "iu"),
    new RegExp(`${ES_GREETING}(?:quiero|necesito|quisiera)\\s+que\\s+(?:me\\s+|lo\\s+|la\\s+|los\\s+|las\\s+)*${ES_SUBJUNCTIVE}\\s[^.?!]{0,160}?${ES_RESULT}${ES_FORMAT}`, "iu"),
    new RegExp(`${ES_GREETING}(?:necesito|quiero|quisiera|querría|me\\s+gustaría)\\s(?!que|saber|entender)[^.?!]{0,120}?${ES_RESULT}${ES_FORMAT}`, "iu"),
    new RegExp(`${ES_GREETING}(?:l[oa]s?\\s+(?:quiero|necesito|quisiera|querría)\\s[^.?!]{0,60}?${ES_RESULT}|(?:gen[eé]ra|cr[eé]a|haz|prep[aá]ra)(?:me)?\\s+el\\s+|(?:gen[eé]ra|cr[eé]a)(?:me)?\\s+el\\s+(?:archivo|fichero)\\s+(?:de\\s+)?)${ES_FORMAT}`, "iu"),
  ],
  notOrder: new RegExp(`${latin("cómo|por\\s+qué|ayuda|código|script|macro|función|fórmula|python|vba|pasos|botón|expl[ií]c\\p{L}*|(?:traduc|(?<!(?:con|de)\\s+el\\s+)resum)\\p{L}*(?![^.?!]{3,80}\\sy\\s+(?:gu[aá]rd|cr[eé]|haz|exp[oó]rt|p[aá]s|conv|gen|prep|p[oó]n))|(?:en|por)\\s+(?:el|este)\\s+chat|aquí\\s+mismo|no\\s+(?:me|lo|la|hagas|hace|es|puedo|se|sé|consigo)|dijo|dice|pidió|ayer|error(?:es)?")}`, "iu"),
  fails: new RegExp(ES_FAILS, "iu"),
  points: new RegExp(latin("adjunt\\p{L}*|est[aeo]s?|fotos?|fotografías?|imagen|imágenes|escane\\p{L}*|capturas?|sub[ií]\\p{L}*|aquí|a\\s+mano|manuscrit\\p{L}*|conv\\p{L}*|p[aá]s[ae]\\p{L}*"), "iu"),
  withdraws: new RegExp(`${latin("(?:todavía|aún)\\s+no|no\\s+(?:hace\\s+falta|lo\\s+hagas|la\\s+hagas|es\\s+necesario|hagas|lo\\s+conviertas|hace)|olvíd\\p{L}*|espera|perdón|me\\s+equivoqué|déjalo|mejor|más\\s+(?:tarde|adelante)|luego|cancela|en\\s+(?:vez|lugar)\\s+de|antes\\s+de|primero|traduc\\p{L}*|traduz\\p{L}*|respond\\p{L}*|respuesta|contest\\p{L}*|expl[ií]c\\p{L}*|resum\\p{L}*|dime|suena|código|script|macro|función|cliente|jef[ea]|profesora?|compañer[ao]|me\\s+(?:dijo|escribió|pidió|mandó|dijeron|pidieron)|correo|mensaje|estimad[oa]s?|atentamente|cómo|qué")}|\\?\\s*$`, "iu"),
  condition: new RegExp(`^${latin("si|cuando")}|^[¿¡]?(?:${ES_NOTES})\\s*[.!?]*$`, "iu"),
};

const LANGUAGES: readonly OtherLanguage[] = [JAPANESE, CHINESE, GERMAN, SPANISH];

/** 따옴표 속의 문장과 인용 줄 — 사용자가 부탁한 말이 아니다 */
const QUOTED_RE = /^[^\S\n\r\u2028\u2029]*>.*$|“[^“”\n]{6,}”|„[^„“”\n]{6,}[“”]|«[^«»\n]{6,}»|「[^「」\n]{6,}」|『[^『』\n]{6,}』|"[^"\n]{6,}"/gm;
const LIST_MARK_RE = /^(?:[-*•·・▪◦‣□☐✓]|\(?\d{1,2}[.)、．]|[①-⑳])\s*(?=\S)/;
/** 인사와 제목 줄 — 부탁 앞뒤 어디에 와도 된다 */
const NEUTRAL_RE = /^(?:#{1,6}\s.*|[[【<■●◆▶].{1,40}|(?:こんにちは|こんばんは|おはようございます|お疲れ(?:様|さま)です|お世話になっております|よろしくお願い(?:します|いたします|致します)|ありがとう(?:ございます)?|你好|您好|大家好|谢谢|謝謝|多谢|感谢|辛苦了|拜托了|hallo|hi|hey|guten\s+(?:tag|morgen|abend)|danke|vielen\s+dank|(?:viele|liebe|beste)\s+grüße|hola|buen[ao]s(?:\s+(?:días|tardes|noches))?|gracias|muchas\s+gracias|un\s+saludo)[^\n]{0,12})$/iu;

interface OtherSentence {
  text: string;
  listed: boolean;
}

function sentencesOf(text: string): OtherSentence[] {
  return text.replace(QUOTED_RE, " ").split("\n").flatMap((line) => {
    const trimmed = line.trim();
    const listed = LIST_MARK_RE.test(trimmed);
    return trimmed.replace(LIST_MARK_RE, "").split(/(?<=[.!?〜～])\s+|(?<=[。！？])/)
      // 이어진 공백은 한 칸으로 — **이 줄이 정규식의 상한을 지킨다**. 위 규칙들의 `\s*` 는 여러 번 겹쳐 있어, 긴 공백이 그대로 가면 급격히 느려진다
      .map((s) => s.trim().replace(/\s+/g, " ")).filter(Boolean).map((s) => ({ text: s, listed }));
  });
}

/** 화면을 찍은 것 — 앞 문장이 이것을 붙였다고 하면 고칠 원본이 아니라 고장의 증거다 */
const SCREENSHOT_RE = /captura|pantallazo|screenshot|截图|截圖|截屏/i;

/**
 * 고장 신고인가 — 만든 파일이 고장이라는 말이고, 그 앞에서 첨부를 가리키지 않았다.
 * "convierte este PDF a Word, no abre" 는 첨부가 열리지 않는다는 말이다. `pointedBefore` 는 앞 문장이 첨부를 말했는지다.
 */
function reportsFailure(lang: OtherLanguage, text: string, pointedBefore: () => boolean): boolean {
  const at = lang.fails?.exec(text)?.index;
  return at !== undefined && !lang.points.test(text.slice(0, at)) && !pointedBefore();
}

/** 부탁 문장인가. **문장 길이의 상한이 정규식의 상한을 지킨다** — 부탁의 규칙은 문장 안에서 여러 번 되짚으므로 이보다 긴 글에 돌리지 않는다 */
const orders = (lang: OtherLanguage, { text, listed }: OtherSentence, pointedBefore: () => boolean): boolean =>
  !listed && text.length <= SENTENCE_MAX_CHARS && !lang.notOrder.test(text) && !reportsFailure(lang, text, pointedBefore) && lang.orders.some((re) => re.test(text));

/** 첫 부탁 문장의 자리(없으면 -1) — 첨부를 말한 첫 문장은 한 번만 찾는다. 문장마다 앞을 다시 훑으면 문장이 많은 글에서 제곱으로 느려진다 */
function orderIndex(lang: OtherLanguage, sentences: readonly OtherSentence[]): number {
  let pointed: number | undefined;
  return sentences.findIndex((sentence, i) => orders(lang, sentence, () => {
    pointed ??= sentences.map((s) => s.text.slice(0, SENTENCE_MAX_CHARS)).findIndex((s) => lang.points.test(s) && !SCREENSHOT_RE.test(s));
    return pointed >= 0 && pointed < i;
  }));
}

/** 한글이 섞인 글은 한국어 판정이 본다 */
const HANGUL_RE = /[가-힣]/;

/** 문서 파일을 만들라는 문장이 있는가 — 위임 도구를 보일지 정하는 넓은 판정이 쓴다 */
export function mentionsFileOrderInOtherLanguage(text: string): boolean {
  if (HANGUL_RE.test(text)) return false;
  const sentences = sentencesOf(text);
  return LANGUAGES.some((lang) => orderIndex(lang, sentences) >= 0);
}

/**
 * 첨부로 문서 파일을 만들라는 요청인가 — 부탁이 있고, 그 부탁이나 앞의 말이 첨부를 가리키고, 앞뒤에 거두는 말·다른 부탁·남의 말이 없다.
 * `isAllowed` 는 부르는 쪽이 보는 부탁 문장의 잣대다(프로그램 언어·라이브러리 이름).
 */
export function isAttachedFileOrderInOtherLanguage(text: string, isAllowed: (sentence: string) => boolean): boolean {
  if (HANGUL_RE.test(text)) return false;
  const sentences = sentencesOf(text);
  return LANGUAGES.some((lang) => {
    const at = orderIndex(lang, sentences);
    if (at < 0 || !isAllowed(sentences[at].text)) return false;
    const holds = (s: OtherSentence): boolean => {
      const seen = s.text.slice(0, SENTENCE_MAX_CHARS);
      return s.listed || NEUTRAL_RE.test(seen) || !lang.withdraws.test(seen) || lang.condition.test(seen);
    };
    const lead = sentences.slice(0, at);
    return lead.filter((s) => !s.listed && !NEUTRAL_RE.test(s.text)).length <= MAX_BACKGROUND_SENTENCES
      && lead.every(holds) && sentences.slice(at + 1).every(holds)
      && sentences.slice(0, at + 1).some((s) => lang.points.test(s.text.slice(0, SENTENCE_MAX_CHARS)));
  });
}
