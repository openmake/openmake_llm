/**
 * 한국어·영어가 아닌 말의 문서 파일 제작 요청(file-request-other-languages) — 첨부가 있고 부탁이 그것을 가리킬 때만 넘긴다.
 *
 * 표본(fixtures/other-language-file-sentences.json)은 규칙을 모르는 쪽이 따로 쓴 글이다. 웹의 다섯 언어 가운데 셋(ja·zh·de)에 스페인어를 더했다.
 * 알아보지 못한 요청은 종전처럼 채팅 모델이 답한다 — 놓치는 것보다 잘못 넘기는 것을 더 막는다.
 */
import { hasTaskDelegateIntent, isFileDeliverableRequest } from '@openmake/config';
import samples from './fixtures/other-language-file-sentences.json';

const attached = (text: string): boolean => isFileDeliverableRequest(text, { hasAttachment: true });

describe('따로 쓴 표본', () => {
    it.each(samples.handedOver)('넘긴다 — %j', (text) => {
        expect(attached(text)).toBe(true);
        expect(hasTaskDelegateIntent(text)).toBe(true); // 확정한 턴에 위임 도구가 빠지면 맡기지 못한다
        expect(isFileDeliverableRequest(text, { hasAttachment: false })).toBe(false);
    });
    it.each(samples.staysInChat)('넘기지 않는다 — %j', (text) => {
        expect(attached(text)).toBe(false);
    });
});

/** 언어마다 — 부탁, 그 뒤에 붙어도 되는 조건, 부탁을 거두거나 다른 것을 달라는 말 */
const CASES = [
    { lang: 'ja', order: '添付の表をExcelファイルにしてください。', conditions: ['タイトルは太字で。', '読めない行があれば教えてください。', '文字コードはUTF-8で。', '電話番号の列はいらない。'],
        undone: ['やっぱり後でお願いします。', 'まだ作らなくて大丈夫です。', 'って上司に言われたんだけど、どう返事すればいい？', 'その前に合計だけ教えて。', 'この文、失礼じゃないかな？', '取引先から来た依頼です。'] },
    { lang: 'zh', order: '请把附件里的表格做成Excel文件。', conditions: ['标题加粗。', '如果有看不清的地方，请告诉我。', '电话不用放。', '最后一行加合计。'],
        undone: ['算了，先不用做了。', '等我补齐资料再说。', '这句话的语气会不会太生硬？', '老板发来的，我该怎么回？', '先帮我检查一下有没有错。', '用Python写个脚本就行。'] },
    { lang: 'zh-Hant', order: '請把附件的表格整理成Excel檔案。', conditions: ['標題用粗體。', '如果有看不清楚的地方，請告訴我。'], undone: ['算了，先不用做了。', '這句話會不會太沒禮貌？', '客戶寄來的，我該怎麼回？'] },
    { lang: 'de', order: 'Bitte erstelle aus der angehängten Tabelle eine Excel-Datei.', conditions: ['Die Überschrift bitte fett.', 'Sag mir Bescheid, wenn eine Zeile unleserlich ist.', 'Die Rechtschreibung nicht korrigieren.', 'Fehlende Antworten leer lassen.'],
        undone: ['Oder warte, doch nicht.', 'Klingt das zu unhöflich?', 'Das schrieb mir mein Chef.', 'Erklär mir zuerst die dritte Spalte.', 'Ein Python-Skript wäre mir lieber.'] },
    { lang: 'es', order: 'Convierte la tabla adjunta en un archivo de Excel.', conditions: ['El título en negrita.', 'Si no se lee alguna fila, dímelo.', 'Deja en blanco lo que no se entienda.'],
        undone: ['Mejor no, déjalo para mañana.', '¿Suena demasiado brusco?', 'Eso me escribió mi jefe.', 'Primero dime cuánto suma.', 'O un script de Python, como veas.'] },
] as const;

describe.each(CASES)('$lang', ({ order, conditions, undone }) => {
    it('부탁과 그 조건은 넘긴다', () => {
        expect(attached(order)).toBe(true);
        for (const line of conditions) expect([line, attached(`${order}\n${line}`)]).toEqual([line, true]);
        expect(attached(`${order}\n- 1\n- 2\n\n${conditions.join('\n')}`)).toBe(true);
    });
    it('부탁을 거두거나, 다른 것을 달라거나, 남의 말이면 넘기지 않는다', () => {
        for (const line of undone) expect([line, attached(`${order}\n${line}`)]).toEqual([line, false]);
    });
    it('첨부가 없으면 확정하지 않고 도구만 보인다. 따옴표에 넣은 부탁은 부탁이 아니다', () => {
        expect(isFileDeliverableRequest(order, {})).toBe(false);
        expect(hasTaskDelegateIntent(order)).toBe(true);
        expect([attached(`“${order}”`), attached(`「${order}」`), attached(`> ${order}`)]).toEqual([false, false, false]);
    });
});

it('첨부를 가리키지 않거나, 형식이 만들 것이 아니라 읽을 것이면 넘기지 않는다', () => {
    for (const text of [
        'Excelファイルを作ってください。', '帮我做一个Excel文件。', 'Erstelle eine Excel-Datei mit den Planeten.', 'Crea un archivo de Excel con los planetas.',
        'このPDFを要約してください。', 'このPDFに書いてある内容をまとめて。', '请总结一下这个PDF文件。', '这个Excel文件怎么打不开？', 'Fasse dieses PDF zusammen.', 'Resume este PDF.', 'Übersetze die angehängte Word-Datei ins Englische.',
        'この写真をPDFにする方法を教えて。', '这张图片怎么转换成Word文档？', 'Wie wandle ich dieses Foto in eine Excel-Datei um?', '¿Cómo convierto esta foto en un archivo de Excel?',
    ]) expect([text, attached(text)]).toEqual([text, false]);
});

/** 거두는 말과 낱말이 겹치지만(요약·고객·나중에) 문장 전체가 파일에 넣을 것·쓸 곳·붙인 자료의 이름이다 */
const FILE_NOTES = [
    {
        lang: 'de', order: 'Bitte erstelle aus dem Anhang eine Excel-Datei.',
        notes: [
            'Eine Zusammenfassung am Ende wäre gut.', 'Am Ende bitte eine kurze Zusammenfassung.', 'Später brauche ich sie für die Steuer.',
            'Das ist für meinen Chef.', 'Wäre das möglich?', 'Hier ist die Liste meiner Kunden.',
        ],
        undone: [
            'Lieber eine Zusammenfassung am Ende.', 'Stattdessen eine Zusammenfassung oben.', 'Eine Zusammenfassung hier im Chat wäre gut.',
            'Eine Zusammenfassung reicht.', 'Eine kurze Zusammenfassung wäre mir lieber.', 'Nur eine Zusammenfassung.', 'Das ist von meinem Chef.',
            'Das ist die Mail von meinem Kunden.', 'Ich brauche sie für eine Antwort.', 'Ich brauche es für eine E-Mail an den Chef.',
            'Ich brauche sie später.', 'Das mache ich später.', 'Ist das unhöflich?', 'Ist das okay formuliert?',
            'Ist das möglich, oder klingt das komisch?', 'Wäre das höflich?', 'Hier ist die Mail meiner Kunden.',
            'Das ist die Nachricht der Kunden.', 'Hier ist die Liste, die mir mein Chef schrieb.', 'Das ist für meinen Chef, wie antworte ich ihm?',
            'Oder nein, eine Zusammenfassung oben im Chat.', 'Später.', 'Warte, das ist für den Kunden.', 'Eine Zusammenfassung auf Deutsch.',
            'Das ist die Hausaufgabe der Kollegen.',
        ],
    },
    {
        lang: 'es', order: 'Convierte la tabla adjunta en un archivo de Excel.',
        notes: [
            'Incluye un resumen al final.', 'Lo necesito para un cliente.', 'Es para mi jefa.', 'Ordénala primero por fecha.', '¿Es posible?',
        ],
        undone: [
            'Mejor un resumen al final.', 'Incluye un resumen aquí.', 'Dame un resumen.', 'Solo un resumen.', 'Es para responder a mi jefe.',
            'Lo necesito para responder un correo.', 'Lo quiero para mañana, mejor no lo hagas.', 'Es de un cliente.',
            'Es lo que me pidió un cliente.', 'Ordénala primero.', 'Primero ordénala por fecha y dime el total.', '¿Es posible que suene mal?',
            '¿Es correcto?', '¿Es posible hacerlo a mano?', 'Es para mi jefe, ¿qué le digo?', 'Un cliente me escribió esto.',
            'Pon un resumen en el chat.',
        ],
    },
    {
        lang: 'zh', order: '请把附件做成Excel文件。',
        notes: [
            '最后加上总结。', '老板明天要用。', '给客户看的。', '可以吗？', '这是客户名单。',
        ],
        undone: [
            '总结一下就好。', '最后总结一下。', '最后告诉我总结。', '加上总结就行，不用文件。', '老板要的是这个意思吗？', '老板要看，怎么回？', '老板说明天要用。', '客户发来的。', '这是客户发来的名单。', '这是客户的邮件。', '这是客户说的。',
            '这样可以吗？', '这句话可以吗？', '可以吗，会不会太生硬？', '给客户看的话，语气合适吗？', '给老板看的邮件。', '这是老师的作业。', '这是同事的意见。', '最后加上总结发给我看看就行，不用做文件。', '好吗老师？',
        ],
    },
] as const;
describe.each(FILE_NOTES)('부탁의 앞뒤에 오는 파일 이야기 — $lang', ({ order, notes, undone }) => {
    it('파일에 넣을 것·쓸 곳·될지 묻는 말·붙인 자료의 이름은 부탁을 거두지 않는다', () => {
        for (const line of notes) expect([line, attached(`${order} ${line}`), attached(`${line} ${order}`)]).toEqual([line, true, true]);
    });
    it('낱말이 같아도 다른 것을 달라거나 남의 말이면 앞뒤 어디에 있어도 넘기지 않는다', () => {
        for (const line of undone) expect([line, attached(`${order} ${line}`), attached(`${line} ${order}`), attached(line)]).toEqual([line, false, false, false]);
    });
});
it('파일이 깨진다는 스페인어 고장 신고는 만들라는 말이 아니다', () => {
    const REPORTS = [
        'Genera el archivo Excel dañado, adjunto la foto.', 'Crea el archivo de Excel dañado al exportar esta tabla.', 'Crea el fichero de Word y luego se cierra, mira esta captura.',
        'Genera el Excel dañado, adjunto la foto.', 'Crea el PDF cortado con esta tabla.', 'Genera el archivo Excel y se cuelga, mira esta captura.', 'Crea el PDF y después se me bloquea, adjunto captura.',
        'Genera el archivo Excel y se cierra al abrirlo, mira esta captura.', 'Genera el archivo Excel y falla, adjunto captura.', 'Crea el PDF pero sale en blanco, mira esta foto.',
    ];
    expect(REPORTS.filter(attached)).toEqual([]);
    // 깨진 것이 만들 파일이 아니라 첨부의 내용이면 그대로 부탁이다
    const ORDERS = [
        'Convierte esta foto de los productos dañados en un archivo de Excel.', 'Crea el archivo Excel con los productos dañados de esta foto.', 'Convierte el pdf dañado adjunto en un archivo de Word.',
        'Genera el archivo Excel ordenado por fecha con esta tabla.', 'Crea el fichero de Word con este texto y luego ordénalo por fecha.',
        'Convierte esta foto en un archivo de Excel con la hora en que abre y se cierra cada tienda.',
    ];
    expect(ORDERS.filter((text) => !attached(text))).toEqual([]);
});
it('만든 파일이 비어 있거나 열리지 않거나 멈춘다는 고장 신고는 만들라는 말이 아니다(스페인어·독일어·중국어·일본어)', () => {
    const REPORTS = [
        'Genera el archivo Excel y se queda en blanco, adjunto la captura.', 'Genera el archivo Excel, pero se queda en blanco, adjunto la captura.', 'Crea un archivo de Excel y sale vacía la hoja, adjunto la captura.',
        'Genera el archivo Excel y no abre, adjunto la captura.', 'Genera el archivo Excel y no se abre, adjunto la captura.', 'Crea el PDF y se congela, mira esta captura.', 'Crea el PDF y se queda colgado al 50%, mira esta captura.', 'Genera el archivo Excel y no termina nunca, adjunto la captura.',
        'Erstellt eine Excel-Datei und bleibt leer, Screenshot anbei.', 'Erstellt eine Excel-Datei, aber sie ist leer, siehe Anhang.', 'Erstellt eine Excel-Datei, die sich nicht öffnen lässt, Screenshot anbei.', 'Erstellt eine beschädigte Excel-Datei, Foto anbei.',
        'Erstelle ich eine Excel-Datei, bleibt sie leer, Screenshot anbei.', 'Generiert eine PDF und friert ein, Screenshot im Anhang.', 'Erstelle eine Excel-Datei und dann stürzt es ab, siehe Anhang.', 'Generiert eine PDF und öffnet nicht, Screenshot im Anhang.',
        '生成Excel文件，但是是空白的，见附件。', '把附件生成Excel文件，打开是空白的。', '用附件生成Excel文件，一直卡住。', '把附件轉成Excel檔案，結果是空白。', '生成Excel文件后打不开，请看附件截图。',
        'エクセルファイルを作成しても開けません。添付の画像です。', '添付をエクセルに変換して、空白になります。',
    ];
    expect(REPORTS.filter(attached)).toEqual([]);
    // 같은 낱말이라도 파일에 넣을 내용이면 그대로 부탁이다
    const ORDERS = [
        'Convierte esta foto en un archivo de Excel y si queda en blanco alguna celda, márcala.', 'Convierte esta foto en un archivo de Excel con una columna en blanco.', 'Convierte esta foto en un archivo de Excel, está cortada por abajo.', 'Genera el archivo Excel con esta lista de los productos que no abren.',
        'Erstelle aus dem Anhang eine Excel-Datei mit einer leeren Spalte.', 'Erstelle aus dem Anhang eine Excel-Datei und lass leer, was unlesbar ist.', 'Wandle diese beschädigte PDF in eine Excel-Datei um.', 'Erstelle aus dieser Liste eine Excel-Datei, die erste Spalte ist leer.',
        '把附件做成Excel文件，看不清的地方留空白。', '把附件做成Excel文件，空白的单元格填0。', '把这张照片转换成Excel文件，去掉空的行。', '添付をエクセルにして、読めないところは空白にしてください。',
    ];
    expect(ORDERS.filter((text) => !attached(text))).toEqual([]);
});
it('고장 난 것이 붙인 원본이거나 바꿔 달라는 부탁이면 고장 신고가 아니다', () => {
    const ORDERS = [
        'Convierte este PDF a Word, no abre en mi móvil.', 'Convierte el pdf adjunto en un Excel bloqueado con contraseña.', 'Crea un archivo de Excel con este PDF, no abre en mi móvil.', 'Convierte esta foto en un PDF cortado a tamaño A5.', 'Crea el PDF bloqueado con contraseña con esta tabla.',
        'Wandle dieses PDF in eine Word-Datei um, es öffnet sich nicht.', 'Wandle die angehängte PDF in eine Word-Datei um, sie ist beschädigt.', 'Erstelle aus der angehängten PDF eine Word-Datei, sie ist beschädigt.',
        '把这个PDF转成Word，打不开了。', '把附件转成Excel文件，损坏了。', '用这个PDF生成Word文件，打不开了。',
        // 첨부를 앞 문장에서 말한 것
        'Te adjunto un PDF. Haz un archivo de Word, no abre en mi móvil.', 'Anbei ein PDF. Erstelle eine Word-Datei, es öffnet sich nicht.', '附件是PDF。帮我做成Word文件，打不开。',
    ];
    expect(ORDERS.filter((text) => !attached(text))).toEqual([]);
    // 앞 문장이 붙였다는 것이 화면 캡처면 고장 신고다
    expect(['Adjunto la captura. Genera el archivo Excel y no abre.', 'Anbei ein Screenshot. Erstellt eine Excel-Datei und bleibt leer.', '附上截图。生成Excel文件，但是打不开。'].filter(attached)).toEqual([]);
});
it('만들 파일을 "el archivo Excel" 로 불러도 넘긴다', () => {
    expect(['Genera el archivo Excel con los datos adjuntos.', 'Crea el fichero de Word con este texto.', '¿Por qué genera el archivo Excel con datos de esta tabla?'].map(attached)).toEqual([true, true, false]);
});

/** 붙인 파일에 대해 글을 달라는 말 — 형식의 이름이 나와도 만들 파일이 아니라 이미 있는 파일이다 */
const ABOUT_THE_FILE = [
    'dame un ejemplo de este pdf', 'necesito ayuda con este excel', 'da un vistazo a este pdf', 'haz una crítica de este pdf', 'Prepara una lista de errores de este excel.', '¿Puedes hacer un análisis de mi pdf?',
    'Gib mir eine Zusammenfassung zu diesem PDF', 'Schreibe einen Kommentar zu dieser PDF', 'Mach mir einen Vorschlag zu dieser Word-Datei', 'Erstelle eine Liste aus der Excel-Datei.', 'Ich brauche Feedback zu dem PDF.',
    '请给我一个例子关于这个PDF。', '请给我一个关于这个PDF的总结。', '帮我做一份根据这份Excel的分析。', 'このPDFの一覧を作ってください。', '添付のエクセルの一覧を作ってください。',
    // 형식 이름에 다른 말이 붙거나(Excel-Formel), 이미 보낸 파일이거나, 채팅에 적어 달라는 말
    'Erstelle mir eine Excel-Tabelle hier im Chat aus diesen Daten.',
    'Bring mir Excel anhand dieser Datei bei.',
    'Gib mir Word-Tipps für dieses Dokument.',
    'Schreib mir eine Excel-Formel für diese Tabelle.',
    'Erstelle mir ein Excel-Makro für diese Tabelle.',
    'Gib mir PDF-Seite 3 dieses Dokuments als Text.',
    'Mach mir eine kurze PDF-Zusammenfassung von diesem Dokument.',
    'Schreib mir, was in PDF Seite 3 dieser Datei steht.',
    'Gib mir eine Word-Datei-Beschreibung von diesem Anhang.',
    'Erstelle eine Excel-Auswertung hier im Chat aus dieser Tabelle.',
    'Gib mir eine PDF-Inhaltsangabe von diesem Anhang.',
    'Dame un listado de PDF parecidos a este.',
    'Hazme un informe de Excel sobre esta tabla aquí en el chat.',
    'Pásame a texto lo que pone en esta foto de un Excel.',
    '送ったPDFのまとめをお願いします。',
    'アップロードしたPDFのまとめをお願いします。',
    '添付PDFのまとめをお願いします。',
    'この写真のPDFのまとめをお願いします。',
    '送ったエクセルのデータの出力をお願いします。',
    'この文章をワードで直してください。',
    '附件是合同，请帮我写一份PDF内容的摘要。',
    '请帮我做一份PDF内容的总结，就是附件。',
    '附件请做一个PDF内容分析。',
    '请根据附件写一份Word文档修改意见。',
    '请帮我写一个Excel公式处理这张表。',
    '这个附件请做一个PDF要点说明。',
    '请写一份Excel使用心得，参考这个附件。',
];
it.each(ABOUT_THE_FILE)('붙인 파일에 대한 글을 달라는 말은 채팅에 남는다 — %s', (text) => {
    expect(attached(text)).toBe(false);
});
it.each([
    'この資料を要約してPDFにしてください。',
    '添付の文章を英語に翻訳してWordファイルにしてください。',
    'このPDFを要約して、Wordファイルにまとめてください。',
    'この文章をワードに直してください。',
    '添付ファイルからpptxファイルを作成お願いします。',
    '把这篇文章翻译成英文，做成Word文档。',
    '帮我总结这个PDF，然后生成一个Word文件。',
    '请根据附件生成一份Word会议纪要。',
    'Übersetze diesen Text ins Englische und erstelle daraus eine Word-Datei.',
    'Bitte ordne diese Tabelle und exportiere sie als Excel-Datei.',
    'Fasse diese Notizen in einer Word-Datei zusammen.',
    'Resume este documento y guárdalo como PDF.',
    'Traduce este texto al inglés y crea un archivo de Word.',
    'Ordena esta tabla y expórtala como archivo de Excel.',
    'Resume este PDF y haz un documento de Word con el resumen.',
])('먼저 요약·번역·정리하고 파일로 달라는 말은 넘긴다 — %s', (text) => {
    expect(attached(text)).toBe(true);
    expect(hasTaskDelegateIntent(text)).toBe(true);
});
it('같은 동사라도 그 형식의 파일을 달라면 넘긴다', () => {
    for (const text of [
        'Hazme un archivo de Excel con esta tabla.', 'Pasa este texto a un documento de Word.', 'Prepárame una presentación pptx con este artículo.', 'Convierte esta foto en un pdf.',
        'Mach mir aus diesem Foto eine Excel-Datei.', 'Wandle dieses Bild zu einer PDF um.', 'Schreib diese Notizen in eine Word-Datei.', '请把这份PDF做成一个Excel表格。', 'このPDFをエクセルにしてください。',
    ]) expect([text, attached(text)]).toEqual([text, true]);
});

it('PowerPoint·PPT 는 "파일" 이라는 말이 붙어야 넘긴다 — 채팅의 발표자료와 겹친다(한국어와 같다)', () => {
    expect(['この資料をパワポにして。', '请把附件做成PPT。', 'Mach aus dem angehängten Text ein PowerPoint.'].map(attached)).toEqual([false, false, false]);
    expect(['この資料をパワポのファイルにして。', '请把附件做成PPT文件。', 'Mach aus dem angehängten Text eine PowerPoint-Datei.', 'Convierte el texto adjunto en un archivo de PowerPoint.'].map(attached)).toEqual([true, true, true, true]);
});

it('부탁 문장에 라이브러리 이름이 있으면 코딩 이야기다', () => {
    for (const text of ['请用openpyxl把附件的表格做成Excel文件。', 'Erstelle mit pandas aus der angehängten Tabelle eine Excel-Datei.', 'Convierte con pandas la tabla adjunta en un archivo de Excel.']) expect([text, attached(text)]).toEqual([text, false]);
});

it('한글이 섞인 글은 한국어 판정이 본다', () => {
    expect(attached('請把附件的表格整理成Excel檔案。\n이 말 무슨 뜻이야?')).toBe(false);
});

describe('같은 말이 이어지거나 짝이 닫히지 않은 글에서도 오래 걸리지 않는다', () => {
    const LEADS = ['', '请把这个PDF生成', '帮我整理成一份', 'この資料を', 'Wandle das zu einer ', 'Hola a todos, conviérteme esto en un archivo ', '첨부한 자료로 '];
    const UNITS = ['能', '可以', '标准', '新的', '个', '请', '給我', 'を', 'エクセル', 'a ', 'eine ', 'zu ', 'un ', 'de ', ' ', '\n', '\t ', '"', '“', '「', '(', '1', '. ', '。', '면 ', '알려', '혼자', '이메일', '다시말', '지금 '];
    /** 짧은 글은 되풀이가 겹친 규칙을, 긴 글은 글 길이의 제곱으로 느려지는 규칙을 찾는다 */
    // 정규식은 처음 쓸 때 만들어진다 — 그 시간을 재지 않게 한 번씩 돌려 둔다
    beforeAll(() => LEADS.forEach((lead) => [attached(lead), hasTaskDelegateIntent(lead)]));
    it.each([['짧은 글', 30, 300], ['아주 긴 글', 40_000, 1500]])('%s', (_name, chars, limitMs) => {
        for (const lead of LEADS) for (const unit of UNITS) for (const tail of ['', 'X']) {
            const text = `${lead}${unit.repeat(Math.ceil(chars / unit.length))}${tail}`;
            const startedAt = performance.now();
            attached(text);
            hasTaskDelegateIntent(text);
            // 하나라도 느리면 바로 멈춘다 — 끝까지 돌면 실패를 알리는 데 몇 분이 걸린다
            if (performance.now() - startedAt > limitMs) throw new Error(`느리다: ${JSON.stringify([lead, unit, tail])}`);
        }
    });
    it('줄을 바꾸는 글자가 길게 이어진 글', () => {
        for (const mark of ['\r', '\u2028', '\u2029', '\r ', '\n']) {
            const text = `请把附件里的表格做成Excel文件。\n${mark.repeat(Math.ceil(60_000 / mark.length))}x`;
            const startedAt = performance.now();
            attached(text);
            expect([mark, performance.now() - startedAt < 1000]).toEqual([mark, true]);
        }
        expect(attached('\u3000> 请把附件里的表格做成Excel文件。')).toBe(false); // 전각 공백으로 들여 쓴 인용 줄
    });
    it('고장 신고가 수천 문장 이어진 글', () => {
        const startedAt = performance.now();
        expect(attached('Genera el archivo Excel y no abre. '.repeat(3000))).toBe(false);
        expect(performance.now() - startedAt).toBeLessThan(1500);
    });
    it('길이의 상한을 넘는 한 문장은 부탁의 규칙을 돌리지 않고 채팅에 둔다', () => {
        const startedAt = performance.now();
        attached('pdfの'.repeat(25_000));
        expect(performance.now() - startedAt).toBeLessThan(1500);
        expect(attached(`请把附件里的表格做成Excel文件${'，标题加粗'.repeat(60)}。`)).toBe(false);
    });
    it('문장 상한보다 짧은 줄이 많이 이어진 글', () => {
        for (const lead of ['hola,', '请给我', 'Kannst du mir', '生成']) {
            const text = `${lead}${' '.repeat(280)}x\n`.repeat(300);
            const startedAt = performance.now();
            attached(text);
            expect([lead, performance.now() - startedAt < 1000]).toEqual([lead, true]);
        }
    });
});
