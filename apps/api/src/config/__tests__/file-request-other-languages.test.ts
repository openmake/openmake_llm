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
