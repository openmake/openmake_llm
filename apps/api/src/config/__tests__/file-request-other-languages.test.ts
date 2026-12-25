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
    it('한 문장이 아주 길면 부탁의 규칙을 돌리지 않는다 — 문장 길이의 상한을 빼면 여기서 몇 초가 걸린다', () => {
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
