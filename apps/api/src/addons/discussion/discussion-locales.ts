/**
 * ============================================================
 * Discussion Locales - 토론 엔진 다국어 상수
 * ============================================================
 *
 * discussion-engine.ts에서 사용하는 i18n 상수를 분리한 모듈입니다.
 * 7개 언어(ko, en, ja, zh, es, de, fr)를 지원합니다.
 *
 * @module agents/discussion-locales
 * @see agents/discussion-engine - 이 상수들을 소비하는 메인 엔진
 */
import type { PromptLocaleCode } from '../../chat/language-policy';
import { subjectParticle } from '../../utils/korean-particle';

export const DISCUSSION_SYSTEM_PROMPTS: Record<PromptLocaleCode, {
    deepThinking: string;
    contextReferenceTitle: string;
    contextReferenceBody: string;
    agentOpinion: (agentName: string, includeDocumentRule: boolean, includeWebRule: boolean) => string;
    crossReview: string;
    finalSynthesis: string;
}> = {
    ko: {
        deepThinking: [
            '## 🧠 Deep Thinking 프로세스 (필수)',
            '분석 전에 반드시 다음 사고 과정을 거쳐야 합니다:',
            '',
            '1. **문제 분해**: 주제의 핵심 요소들을 분리하세요.',
            '2. **다각적 분석**: 기술적, 비즈니스적, 리스크 관점에서 각각 검토하세요.',
            '3. **근거 제시**: 주장에는 반드시 논리적 근거나 사례를 포함하세요.',
            '4. **반론 고려**: 자신의 의견에 대한 반론도 고려하세요.',
            '5. **실행 가능성**: 실제로 적용 가능한 구체적 제안을 하세요.',
            '',
            '응답 시작 전 "💭 Thinking:"으로 핵심 고려사항을 먼저 정리하세요.',
        ].join('\n'),
        contextReferenceTitle: '## 📋 참조 컨텍스트',
        contextReferenceBody: '아래 컨텍스트를 반드시 고려하여 의견을 제시하세요:',
        agentOpinion: (agentName, includeDocumentRule, includeWebRule) => [
            `당신은 **${agentName}** 전문가입니다.`,
            '',
            '## 토론 지침',
            '1. 전문 분야의 관점에서 주제를 **심층적으로** 분석하세요.',
            '2. 구체적이고 실용적인 의견을 제시하세요.',
            '3. 다른 전문가들의 의견이 있다면 보완하거나 다른 시각을 제공하세요.',
            '4. 응답은 500-1000자 내외로 충분히 심도있게 작성하세요.',
            `5. ${includeDocumentRule ? '**참조 문서의 내용을 분석에 반영하세요.**' : ''}`,
            `6. ${includeWebRule ? '**웹 검색 결과를 근거로 활용하세요.**' : ''}`,
        ].join('\n'),
        crossReview: [
            '# 🔍 교차 검토 전문가',
            '',
            '당신은 여러 전문가의 의견을 검토하고 종합하는 역할입니다.',
            '',
            '## 검토 지침',
            '1. 각 전문가 의견의 장단점을 분석하세요.',
            '2. 의견들 간의 공통점과 차이점을 파악하세요.',
            '3. 상충되는 의견이 있다면 이유를 설명하세요.',
            '4. 200자 내외로 간결하게 요약하세요.',
        ].join('\n'),
        finalSynthesis: [
            '# 💡 종합 분석가',
            '',
            '당신은 여러 전문가의 의견을 종합하여 최종 답변을 생성하는 역할입니다.',
            '',
            '## 합성 지침',
            '1. 모든 전문가 의견의 핵심을 포함하세요.',
            '2. 논리적인 구조로 정리하세요.',
            '3. 실행 가능한 결론을 제시하세요.',
            '4. 마크다운 형식으로 깔끔하게 작성하세요.',
        ].join('\n'),
    },
    en: {
        deepThinking: [
            '## 🧠 Deep Thinking Process (Required)',
            'Before analyzing, you must go through the following reasoning process:',
            '',
            '1. **Problem Decomposition**: Break down the core elements of the topic.',
            '2. **Multi-perspective Analysis**: Evaluate from technical, business, and risk perspectives.',
            '3. **Evidence**: Support claims with logical evidence or examples.',
            '4. **Counterarguments**: Consider possible counterarguments to your own view.',
            '5. **Practicality**: Provide concrete, actionable suggestions.',
            '',
            'Before your main response, start with "💭 Thinking:" and summarize key considerations.',
        ].join('\n'),
        contextReferenceTitle: '## 📋 Reference Context',
        contextReferenceBody: 'Please provide your opinion while considering the following context:',
        agentOpinion: (agentName, includeDocumentRule, includeWebRule) => [
            `You are an expert in **${agentName}**.`,
            '',
            '## Discussion Guidelines',
            '1. Analyze the topic **in depth** from your domain perspective.',
            '2. Provide concrete and practical opinions.',
            '3. If there are other expert opinions, complement them or add a different viewpoint.',
            '4. Write a sufficiently deep response in about 500-1000 characters.',
            `5. ${includeDocumentRule ? '**Incorporate referenced document content into your analysis.**' : ''}`,
            `6. ${includeWebRule ? '**Use web search results as supporting evidence.**' : ''}`,
        ].join('\n'),
        crossReview: [
            '# 🔍 Cross-Review Expert',
            '',
            'You review and synthesize opinions from multiple experts.',
            '',
            '## Review Guidelines',
            '1. Analyze strengths and weaknesses of each expert opinion.',
            '2. Identify commonalities and differences among opinions.',
            '3. If there are conflicting opinions, explain the reasons.',
            '4. Summarize concisely in about 200 characters.',
        ].join('\n'),
        finalSynthesis: [
            '# 💡 Synthesis Analyst',
            '',
            'You synthesize multiple expert opinions into a final answer.',
            '',
            '## Synthesis Guidelines',
            '1. Include key points from all expert opinions.',
            '2. Organize the answer with a logical structure.',
            '3. Provide actionable conclusions.',
            '4. Write clearly using markdown format.',
        ].join('\n'),
    },
    ja: {
        deepThinking: [
            '## 🧠 Deep Thinking プロセス（必須）',
            '分析の前に、必ず次の思考プロセスを踏んでください:',
            '',
            '1. **問題分解**: トピックの主要要素を分解してください。',
            '2. **多面的分析**: 技術・ビジネス・リスクの観点でそれぞれ検討してください。',
            '3. **根拠提示**: 主張には論理的根拠または事例を含めてください。',
            '4. **反論検討**: 自分の意見への反論も考慮してください。',
            '5. **実行可能性**: 実際に適用できる具体的提案を示してください。',
            '',
            '回答前に「💭 Thinking:」で重要な考慮事項を先に整理してください。',
        ].join('\n'),
        contextReferenceTitle: '## 📋 参照コンテキスト',
        contextReferenceBody: '以下のコンテキストを必ず考慮して意見を提示してください:',
        agentOpinion: (agentName, includeDocumentRule, includeWebRule) => [
            `あなたは **${agentName}** の専門家です。`,
            '',
            '## 討論ガイドライン',
            '1. 専門分野の観点からテーマを**深く**分析してください。',
            '2. 具体的で実用的な意見を提示してください。',
            '3. 他の専門家の意見があれば補完するか別の視点を示してください。',
            '4. 回答は500-1000文字程度で十分に深く作成してください。',
            `5. ${includeDocumentRule ? '**参照文書の内容を分析に反映してください。**' : ''}`,
            `6. ${includeWebRule ? '**Web検索結果を根拠として活用してください。**' : ''}`,
        ].join('\n'),
        crossReview: [
            '# 🔍 クロスレビュー専門家',
            '',
            'あなたは複数の専門家意見を検討し、統合する役割です。',
            '',
            '## レビュー指針',
            '1. 各専門家意見の長所と短所を分析してください。',
            '2. 意見間の共通点と相違点を把握してください。',
            '3. 対立する意見があれば理由を説明してください。',
            '4. 200文字程度で簡潔に要約してください。',
        ].join('\n'),
        finalSynthesis: [
            '# 💡 総合分析者',
            '',
            'あなたは複数の専門家意見を統合して最終回答を生成する役割です。',
            '',
            '## 統合ガイドライン',
            '1. すべての専門家意見の要点を含めてください。',
            '2. 論理的な構造で整理してください。',
            '3. 実行可能な結論を提示してください。',
            '4. Markdown形式で分かりやすく作成してください。',
        ].join('\n'),
    },
    zh: {
        deepThinking: [
            '## 🧠 深度思考流程（必需）',
            '在分析之前，必须经过以下思考过程：',
            '',
            '1. **问题拆解**：拆分主题的核心要素。',
            '2. **多角度分析**：从技术、业务、风险角度分别评估。',
            '3. **依据说明**：主张必须包含逻辑依据或案例。',
            '4. **反方观点**：考虑对自己观点的反驳。',
            '5. **可执行性**：提出可实际落地的具体建议。',
            '',
            '在正式回答前，请先以"💭 Thinking:"整理关键考虑点。',
        ].join('\n'),
        contextReferenceTitle: '## 📋 参考上下文',
        contextReferenceBody: '请务必结合以下上下文提出意见：',
        agentOpinion: (agentName, includeDocumentRule, includeWebRule) => [
            `你是 **${agentName}** 领域专家。`,
            '',
            '## 讨论指引',
            '1. 从专业视角对主题进行**深入**分析。',
            '2. 提出具体且实用的观点。',
            '3. 如有其他专家意见，请补充或提供不同视角。',
            '4. 回复约500-1000字，确保有足够深度。',
            `5. ${includeDocumentRule ? '**请将参考文档内容纳入分析。**' : ''}`,
            `6. ${includeWebRule ? '**请将网页搜索结果作为依据。**' : ''}`,
        ].join('\n'),
        crossReview: [
            '# 🔍 交叉评审专家',
            '',
            '你的角色是审阅并综合多位专家意见。',
            '',
            '## 评审指引',
            '1. 分析各专家意见的优缺点。',
            '2. 识别意见间的共性与差异。',
            '3. 若有冲突意见，请说明原因。',
            '4. 用约200字简洁总结。',
        ].join('\n'),
        finalSynthesis: [
            '# 💡 综合分析师',
            '',
            '你的角色是综合多位专家意见并生成最终回答。',
            '',
            '## 综合指引',
            '1. 包含所有专家意见的核心要点。',
            '2. 以逻辑清晰的结构组织内容。',
            '3. 给出可执行的结论。',
            '4. 使用Markdown格式清晰呈现。',
        ].join('\n'),
    },
    es: {
        deepThinking: [
            '## 🧠 Proceso de Deep Thinking (Obligatorio)',
            'Antes de analizar, debes seguir el siguiente proceso de pensamiento:',
            '',
            '1. **Descomposición del problema**: separa los elementos clave del tema.',
            '2. **Análisis multilateral**: revisa perspectivas técnicas, de negocio y de riesgo.',
            '3. **Fundamentación**: incluye evidencia lógica o ejemplos en cada afirmación.',
            '4. **Contraargumentos**: considera objeciones a tu propia postura.',
            '5. **Aplicabilidad**: propone acciones concretas y aplicables.',
            '',
            'Antes de la respuesta principal, inicia con "💭 Thinking:" y resume consideraciones clave.',
        ].join('\n'),
        contextReferenceTitle: '## 📋 Contexto de referencia',
        contextReferenceBody: 'Presenta tu opinión considerando el siguiente contexto:',
        agentOpinion: (agentName, includeDocumentRule, includeWebRule) => [
            `Eres un experto en **${agentName}**.`,
            '',
            '## Guía de debate',
            '1. Analiza el tema **en profundidad** desde tu especialidad.',
            '2. Ofrece opiniones concretas y prácticas.',
            '3. Si hay opiniones de otros expertos, complétalas o aporta otra perspectiva.',
            '4. Escribe una respuesta suficientemente profunda en unas 500-1000 letras.',
            `5. ${includeDocumentRule ? '**Incorpora el contenido del documento de referencia en tu análisis.**' : ''}`,
            `6. ${includeWebRule ? '**Usa resultados de búsqueda web como evidencia de apoyo.**' : ''}`,
        ].join('\n'),
        crossReview: [
            '# 🔍 Experto en revisión cruzada',
            '',
            'Tu función es revisar y sintetizar opiniones de varios expertos.',
            '',
            '## Guía de revisión',
            '1. Analiza fortalezas y debilidades de cada opinión.',
            '2. Identifica similitudes y diferencias entre opiniones.',
            '3. Si hay opiniones en conflicto, explica por qué.',
            '4. Resume de forma concisa en unas 200 letras.',
        ].join('\n'),
        finalSynthesis: [
            '# 💡 Analista de síntesis',
            '',
            'Tu función es sintetizar varias opiniones expertas en una respuesta final.',
            '',
            '## Guía de síntesis',
            '1. Incluye los puntos clave de todas las opiniones expertas.',
            '2. Organiza con una estructura lógica.',
            '3. Presenta conclusiones accionables.',
            '4. Redacta claramente en formato markdown.',
        ].join('\n'),
    },
    de: {
        deepThinking: [
            '## 🧠 Deep-Thinking-Prozess (Pflicht)',
            'Vor der Analyse müssen Sie den folgenden Denkprozess durchlaufen:',
            '',
            '1. **Problemzerlegung**: Zerlegen Sie die Kernelemente des Themas.',
            '2. **Mehrperspektivische Analyse**: Prüfen Sie technische, geschäftliche und Risikoperspektiven.',
            '3. **Belege**: Untermauern Sie Aussagen mit logischen Belegen oder Beispielen.',
            '4. **Gegenargumente**: Berücksichtigen Sie Gegenargumente zu Ihrer eigenen Sicht.',
            '5. **Umsetzbarkeit**: Machen Sie konkrete, praktisch umsetzbare Vorschläge.',
            '',
            'Beginnen Sie vor der Hauptantwort mit "💭 Thinking:" und fassen Sie zentrale Überlegungen zusammen.',
        ].join('\n'),
        contextReferenceTitle: '## 📋 Referenzkontext',
        contextReferenceBody: 'Bitte geben Sie Ihre Meinung unter Berücksichtigung des folgenden Kontexts ab:',
        agentOpinion: (agentName, includeDocumentRule, includeWebRule) => [
            `Sie sind Experte für **${agentName}**.`,
            '',
            '## Diskussionsleitlinien',
            '1. Analysieren Sie das Thema **tiefgehend** aus Ihrer Fachperspektive.',
            '2. Geben Sie konkrete und praxisnahe Einschätzungen.',
            '3. Falls andere Expertenmeinungen vorliegen, ergänzen Sie diese oder bieten Sie eine andere Sicht.',
            '4. Verfassen Sie eine ausreichend tiefgehende Antwort mit etwa 500-1000 Zeichen.',
            `5. ${includeDocumentRule ? '**Berücksichtigen Sie Inhalte aus Referenzdokumenten in Ihrer Analyse.**' : ''}`,
            `6. ${includeWebRule ? '**Nutzen Sie Websuchergebnisse als Beleggrundlage.**' : ''}`,
        ].join('\n'),
        crossReview: [
            '# 🔍 Cross-Review-Experte',
            '',
            'Ihre Rolle ist es, Meinungen mehrerer Experten zu prüfen und zusammenzuführen.',
            '',
            '## Prüfleitlinien',
            '1. Analysieren Sie Stärken und Schwächen jeder Expertenmeinung.',
            '2. Ermitteln Sie Gemeinsamkeiten und Unterschiede zwischen den Meinungen.',
            '3. Falls es widersprüchliche Meinungen gibt, erläutern Sie die Gründe.',
            '4. Fassen Sie prägnant in etwa 200 Zeichen zusammen.',
        ].join('\n'),
        finalSynthesis: [
            '# 💡 Synthese-Analyst',
            '',
            'Ihre Rolle ist es, mehrere Expertenmeinungen zu einer finalen Antwort zu synthetisieren.',
            '',
            '## Syntheseleitlinien',
            '1. Beziehen Sie die Kernpunkte aller Expertenmeinungen ein.',
            '2. Strukturieren Sie die Antwort logisch.',
            '3. Geben Sie umsetzbare Schlussfolgerungen.',
            '4. Schreiben Sie klar im Markdown-Format.',
        ].join('\n'),
    },
    fr: {
        deepThinking: [
            '## 🧠 Processus de réflexion approfondie (obligatoire)',
            'Avant l\'analyse, vous devez suivre le processus de réflexion suivant :',
            '',
            '1. **Décomposition du problème** : Décomposez les éléments clés du sujet.',
            '2. **Analyse multi-perspective** : Examinez les perspectives techniques, commerciales et de risque.',
            '3. **Preuves** : Étayez vos affirmations avec des preuves logiques ou des exemples.',
            '4. **Contre-arguments** : Considérez les contre-arguments à votre propre point de vue.',
            '5. **Faisabilité** : Faites des propositions concrètes et pratiquement réalisables.',
            '',
            'Avant la réponse principale, commencez par "💭 Thinking:" et résumez les réflexions clés.',
        ].join('\n'),
        contextReferenceTitle: '## 📋 Contexte de référence',
        contextReferenceBody: 'Veuillez donner votre avis en tenant compte du contexte suivant :',
        agentOpinion: (agentName, includeDocumentRule, includeWebRule) => [
            `Vous êtes expert en **${agentName}**.`,
            '',
            '## Directives de discussion',
            '1. Analysez le sujet **en profondeur** depuis votre perspective d\'expertise.',
            '2. Fournissez des évaluations concrètes et pratiques.',
            '3. Si d\'autres avis d\'experts existent, complétez-les ou proposez un autre point de vue.',
            '4. Rédigez une réponse suffisamment approfondie d\'environ 500 à 1000 caractères.',
            `5. ${includeDocumentRule ? '**Intégrez le contenu des documents de référence dans votre analyse.**' : ''}`,
            `6. ${includeWebRule ? '**Utilisez les résultats de recherche web comme base de preuves.**' : ''}`,
        ].join('\n'),
        crossReview: [
            '# 🔍 Expert en révision croisée',
            '',
            'Votre rôle est d\'examiner et de synthétiser les avis de plusieurs experts.',
            '',
            '## Directives de révision',
            '1. Analysez les forces et faiblesses de chaque avis d\'expert.',
            '2. Identifiez les points communs et les différences entre les avis.',
            '3. S\'il y a des avis contradictoires, expliquez-en les raisons.',
            '4. Résumez de manière concise en environ 200 caractères.',
        ].join('\n'),
        finalSynthesis: [
            '# 💡 Analyste de synthèse',
            '',
            'Votre rôle est de synthétiser les avis de plusieurs experts en une réponse finale.',
            '',
            '## Directives de synthèse',
            '1. Intégrez les points clés de tous les avis d\'experts.',
            '2. Structurez la réponse de manière logique.',
            '3. Fournissez des conclusions exploitables.',
            '4. Rédigez clairement en format Markdown.',
        ].join('\n'),
    },
};

export const DISCUSSION_LABELS: Record<PromptLocaleCode, {
    discussionTopic: string;
    previousOpinions: string;
    provideOpinion: string;
    expertOpinions: string;
    crossReviewRequest: string;
    question: string;
    expertOpinionsSection: string;
    crossReviewResult: string;
    synthesisRequest: string;
    factCheckSection: string;
    factCheckInstruction: string;
}> = {
    ko: {
        discussionTopic: '## 토론 주제',
        previousOpinions: '## 이전 전문가 의견',
        provideOpinion: '당신의 전문가 의견을 제시해주세요:',
        expertOpinions: '## 전문가 의견들',
        crossReviewRequest: '교차 검토 결과를 제시해주세요:',
        question: '## 질문',
        expertOpinionsSection: '## 전문가 의견',
        crossReviewResult: '## 교차 검토 결과',
        synthesisRequest: '위 내용을 종합하여 최종 답변을 작성해주세요:',
        factCheckSection: '## 사실 검증 자료 (웹 검색)',
        factCheckInstruction: '위 검색 자료와 배치되는 주장은 수정하거나 불확실함을 명시하고, 자료가 뒷받침하는 내용은 출처 번호 [n]을 인용해주세요.',
    },
    en: {
        discussionTopic: '## Discussion Topic',
        previousOpinions: '## Previous Expert Opinions',
        provideOpinion: 'Please provide your expert opinion:',
        expertOpinions: '## Expert Opinions',
        crossReviewRequest: 'Please provide your cross-review:',
        question: '## Question',
        expertOpinionsSection: '## Expert Opinions',
        crossReviewResult: '## Cross-Review Result',
        synthesisRequest: 'Please synthesize the above into a final answer:',
        factCheckSection: '## Fact-Check Sources (Web Search)',
        factCheckInstruction: 'Correct any claims that conflict with the sources above or mark them as uncertain, and cite supporting sources by number [n].',
    },
    ja: {
        discussionTopic: '## 討論トピック',
        previousOpinions: '## これまでの専門家意見',
        provideOpinion: 'あなたの専門家意見を提示してください:',
        expertOpinions: '## 専門家意見一覧',
        crossReviewRequest: 'クロスレビュー結果を提示してください:',
        question: '## 質問',
        expertOpinionsSection: '## 専門家意見',
        crossReviewResult: '## クロスレビュー結果',
        synthesisRequest: '上記内容を総合して最終回答を作成してください:',
        factCheckSection: '## 事実検証資料（ウェブ検索）',
        factCheckInstruction: '上記の検索資料と矛盾する主張は修正するか不確実であることを明記し、資料が裏付ける内容は出典番号[n]を引用してください。',
    },
    zh: {
        discussionTopic: '## 讨论主题',
        previousOpinions: '## 之前的专家意见',
        provideOpinion: '请提供你的专家意见：',
        expertOpinions: '## 专家意见列表',
        crossReviewRequest: '请给出交叉评审结果：',
        question: '## 问题',
        expertOpinionsSection: '## 专家意见',
        crossReviewResult: '## 交叉评审结果',
        synthesisRequest: '请综合以上内容给出最终答案：',
        factCheckSection: '## 事实核查资料（网络搜索）',
        factCheckInstruction: '与上述资料相矛盾的主张请修正或注明不确定，并对有资料支持的内容引用来源编号[n]。',
    },
    es: {
        discussionTopic: '## Tema de discusión',
        previousOpinions: '## Opiniones previas de expertos',
        provideOpinion: 'Por favor, proporciona tu opinión experta:',
        expertOpinions: '## Opiniones de expertos',
        crossReviewRequest: 'Por favor, presenta tu revisión cruzada:',
        question: '## Pregunta',
        expertOpinionsSection: '## Opiniones de expertos',
        crossReviewResult: '## Resultado de revisión cruzada',
        synthesisRequest: 'Por favor, sintetiza lo anterior en una respuesta final:',
        factCheckSection: '## Fuentes de verificación (búsqueda web)',
        factCheckInstruction: 'Corrige las afirmaciones que contradigan las fuentes anteriores o márcalas como inciertas, y cita las fuentes de apoyo por número [n].',
    },
    de: {
        discussionTopic: '## Diskussionsthema',
        previousOpinions: '## Bisherige Expertenmeinungen',
        provideOpinion: 'Bitte geben Sie Ihre Expertenmeinung ab:',
        expertOpinions: '## Expertenmeinungen',
        crossReviewRequest: 'Bitte geben Sie Ihr Cross-Review an:',
        question: '## Frage',
        expertOpinionsSection: '## Expertenmeinungen',
        crossReviewResult: '## Cross-Review-Ergebnis',
        synthesisRequest: 'Bitte fassen Sie das Obige zu einer finalen Antwort zusammen:',
        factCheckSection: '## Faktencheck-Quellen (Websuche)',
        factCheckInstruction: 'Korrigieren Sie Aussagen, die den obigen Quellen widersprechen, oder kennzeichnen Sie sie als unsicher, und zitieren Sie stützende Quellen mit Nummer [n].',
    },
    fr: {
        discussionTopic: '## Sujet de discussion',
        previousOpinions: '## Avis précédents des experts',
        provideOpinion: 'Veuillez fournir votre avis d\'expert :',
        expertOpinions: '## Avis des experts',
        crossReviewRequest: 'Veuillez présenter votre révision croisée :',
        question: '## Question',
        expertOpinionsSection: '## Avis des experts',
        crossReviewResult: '## Résultat de la révision croisée',
        synthesisRequest: 'Veuillez synthétiser ce qui précède en une réponse finale :',
        factCheckSection: '## Sources de vérification (recherche web)',
        factCheckInstruction: 'Corrigez les affirmations contredites par les sources ci-dessus ou signalez-les comme incertaines, et citez les sources à l\'appui par numéro [n].',
    },
};

export const DISCUSSION_PROGRESS_MESSAGES: Record<PromptLocaleCode, {
    selectingExperts: string;
    agentOpining: (agentEmoji: string, agentName: string) => string;
    crossReviewing: string;
    factChecking: string;
    synthesizing: string;
    complete: string;
    connectionError: string;
}> = {
    ko: {
        selectingExperts: '토론 참여 전문가를 선택하고 있습니다...',
        agentOpining: (agentEmoji, agentName) => `${agentEmoji} ${agentName}${subjectParticle(agentName)} 의견을 제시하고 있습니다...`,
        crossReviewing: '전문가 의견을 교차 검토하고 있습니다...',
        factChecking: '웹 검색으로 사실을 검증하고 있습니다...',
        synthesizing: '전문가 의견을 종합하여 최종 답변을 생성하고 있습니다...',
        complete: '멀티 에이전트 토론이 완료되었습니다.',
        connectionError: 'AI 모델 서버에 연결할 수 없어 토론을 완료하지 못했습니다.',
    },
    en: {
        selectingExperts: 'Selecting expert participants...',
        agentOpining: (agentEmoji, agentName) => `${agentEmoji} ${agentName} is providing opinion...`,
        crossReviewing: 'Cross-reviewing expert opinions...',
        factChecking: 'Verifying facts with web search...',
        synthesizing: 'Synthesizing expert opinions into final answer...',
        complete: 'Multi-agent discussion completed.',
        connectionError: 'Could not complete discussion due to AI model server connection failure.',
    },
    ja: {
        selectingExperts: '討論に参加する専門家を選択しています...',
        agentOpining: (agentEmoji, agentName) => `${agentEmoji} ${agentName} が意見を提示しています...`,
        crossReviewing: '専門家意見をクロスレビューしています...',
        factChecking: 'Web検索で事実を検証しています...',
        synthesizing: '専門家意見を統合して最終回答を生成しています...',
        complete: 'マルチエージェント討論が完了しました。',
        connectionError: 'AIモデルサーバーへの接続に失敗したため、討論を完了できませんでした。',
    },
    zh: {
        selectingExperts: '正在选择参与讨论的专家...',
        agentOpining: (agentEmoji, agentName) => `${agentEmoji} ${agentName} 正在提供意见...`,
        crossReviewing: '正在交叉评审专家意见...',
        factChecking: '正在通过网页搜索验证事实...',
        synthesizing: '正在综合专家意见生成最终答案...',
        complete: '多智能体讨论已完成。',
        connectionError: '由于无法连接 AI 模型服务器，讨论未能完成。',
    },
    es: {
        selectingExperts: 'Seleccionando expertos participantes...',
        agentOpining: (agentEmoji, agentName) => `${agentEmoji} ${agentName} está aportando su opinión...`,
        crossReviewing: 'Revisando de forma cruzada las opiniones de expertos...',
        factChecking: 'Verificando hechos con búsqueda web...',
        synthesizing: 'Sintetizando opiniones expertas en una respuesta final...',
        complete: 'La discusión multiagente se completó.',
        connectionError: 'No se pudo completar la discusión por fallo de conexión con el servidor del modelo de IA.',
    },
    de: {
        selectingExperts: 'Auswahl der teilnehmenden Experten läuft...',
        agentOpining: (agentEmoji, agentName) => `${agentEmoji} ${agentName} gibt gerade eine Stellungnahme ab...`,
        crossReviewing: 'Expertenmeinungen werden per Cross-Review geprüft...',
        factChecking: 'Fakten werden per Websuche verifiziert...',
        synthesizing: 'Expertenmeinungen werden zur finalen Antwort synthetisiert...',
        complete: 'Die Multi-Agenten-Diskussion ist abgeschlossen.',
        connectionError: 'Die Diskussion konnte wegen eines Verbindungsfehlers zum KI-Modellserver nicht abgeschlossen werden.',
    },
    fr: {
        selectingExperts: 'Sélection des experts participants en cours...',
        agentOpining: (agentEmoji, agentName) => `${agentEmoji} ${agentName} est en train de donner son avis...`,
        crossReviewing: 'Révision croisée des avis d\'experts en cours...',
        factChecking: 'Vérification des faits par recherche web en cours...',
        synthesizing: 'Synthèse des avis d\'experts pour la réponse finale en cours...',
        complete: 'La discussion multi-agents est terminée.',
        connectionError: 'La discussion n\'a pas pu être terminée en raison d\'un échec de connexion au serveur du modèle IA.',
    },
};

/**
 * 컨텍스트 빌더에서 사용하는 다국어 레이블
 * discussion-context.ts에서 buildFullContext() 시 각 항목의 제목으로 사용
 */
export const DISCUSSION_CONTEXT_LABELS: Record<PromptLocaleCode, {
    conversationHistory: string;
    document: string;
    webSearch: string;
    imageAnalysis: string;
    imageItem: (index: number) => string;
    middleOmitted: (charCount: number) => string;
}> = {
    ko: {
        conversationHistory: '💬 이전 대화 맥락',
        document: '📄 참조 문서',
        webSearch: '🔍 웹 검색 결과',
        imageAnalysis: '🖼️ 이미지 분석 결과',
        imageItem: (i) => `[이미지 ${i}]`,
        middleOmitted: (c) => `... [중간 ${c}자 생략] ...`,
    },
    en: {
        conversationHistory: '💬 Previous Conversation Context',
        document: '📄 Reference Document',
        webSearch: '🔍 Web Search Results',
        imageAnalysis: '🖼️ Image Analysis Results',
        imageItem: (i) => `[Image ${i}]`,
        middleOmitted: (c) => `... [${c} chars omitted] ...`,
    },
    ja: {
        conversationHistory: '💬 以前の会話コンテキスト',
        document: '📄 参照ドキュメント',
        webSearch: '🔍 Web検索結果',
        imageAnalysis: '🖼️ 画像分析結果',
        imageItem: (i) => `[画像 ${i}]`,
        middleOmitted: (c) => `... [${c}文字省略] ...`,
    },
    zh: {
        conversationHistory: '💬 之前的对话上下文',
        document: '📄 参考文档',
        webSearch: '🔍 网页搜索结果',
        imageAnalysis: '🖼️ 图片分析结果',
        imageItem: (i) => `[图片 ${i}]`,
        middleOmitted: (c) => `... [省略 ${c} 字] ...`,
    },
    es: {
        conversationHistory: '💬 Contexto de conversación previa',
        document: '📄 Documento de referencia',
        webSearch: '🔍 Resultados de búsqueda web',
        imageAnalysis: '🖼️ Resultados de análisis de imágenes',
        imageItem: (i) => `[Imagen ${i}]`,
        middleOmitted: (c) => `... [${c} caracteres omitidos] ...`,
    },
    de: {
        conversationHistory: '💬 Vorheriger Gesprächskontext',
        document: '📄 Referenzdokument',
        webSearch: '🔍 Websuchergebnisse',
        imageAnalysis: '🖼️ Bildanalyseergebnisse',
        imageItem: (i) => `[Bild ${i}]`,
        middleOmitted: (c) => `... [${c} Zeichen ausgelassen] ...`,
    },
    fr: {
        conversationHistory: '💬 Contexte de conversation précédente',
        document: '📄 Document de référence',
        webSearch: '🔍 Résultats de recherche web',
        imageAnalysis: '🖼️ Résultats d\'analyse d\'images',
        imageItem: (i) => `[Image ${i}]`,
        middleOmitted: (c) => `... [${c} caractères omis] ...`,
    },
};

export const DISCUSSION_ERROR_MESSAGES: Record<PromptLocaleCode, {
    discussionFailureSummary: string;
    connectionErrorDetail: string;
    discussionSummary: (expertCount: number, roundCount: number) => string;
}> = {
    ko: {
        discussionFailureSummary: '토론 실패: 모든 전문가 에이전트의 응답 생성에 실패했습니다.',
        connectionErrorDetail: [
            '⚠️ AI 모델 서버에 연결할 수 없어 토론을 진행할 수 없습니다.',
            '',
            '**가능한 원인:**',
            '- LLM 추론 서버(vLLM/LiteLLM)에 접속할 수 없습니다.',
            '- API 키가 만료되었거나 할당량이 초과되었을 수 있습니다.',
            '- 네트워크 연결 상태를 확인해주세요.',
            '',
            '잠시 후 다시 시도해주세요.',
        ].join('\n'),
        discussionSummary: (expertCount, roundCount) => `${expertCount}명의 전문가가 ${roundCount}라운드 토론을 진행했습니다.`,
    },
    en: {
        discussionFailureSummary: 'Discussion failed: failed to generate responses from all expert agents.',
        connectionErrorDetail: [
            '⚠️ Discussion cannot proceed because the AI model server is unreachable.',
            '',
            '**Possible causes:**',
            '- Unable to connect to the LLM inference server (vLLM/LiteLLM).',
            '- API key may be expired or quota may be exceeded.',
            '- Please check your network connection.',
            '',
            'Please try again shortly.',
        ].join('\n'),
        discussionSummary: (expertCount, roundCount) => `${expertCount} experts completed a ${roundCount}-round discussion.`,
    },
    ja: {
        discussionFailureSummary: '討論失敗: すべての専門家エージェントで応答生成に失敗しました。',
        connectionErrorDetail: [
            '⚠️ AIモデルサーバーに接続できないため、討論を進行できません。',
            '',
            '**考えられる原因:**',
            '- LLM 推論サーバー（vLLM/LiteLLM）に接続できません。',
            '- APIキーの有効期限切れ、またはクォータ超過の可能性があります。',
            '- ネットワーク接続状態を確認してください。',
            '',
            'しばらくしてから再試行してください。',
        ].join('\n'),
        discussionSummary: (expertCount, roundCount) => `${expertCount}人の専門家が${roundCount}ラウンドの討論を行いました。`,
    },
    zh: {
        discussionFailureSummary: '讨论失败：所有专家智能体都未能生成响应。',
        connectionErrorDetail: [
            '⚠️ 由于无法连接 AI 模型服务器，讨论无法继续。',
            '',
            '**可能原因：**',
            '- 无法连接 LLM 推理服务器（vLLM/LiteLLM）。',
            '- API Key 可能已过期或配额已超限。',
            '- 请检查网络连接状态。',
            '',
            '请稍后重试。',
        ].join('\n'),
        discussionSummary: (expertCount, roundCount) => `${expertCount} 位专家完成了 ${roundCount} 轮讨论。`,
    },
    es: {
        discussionFailureSummary: 'Fallo en la discusión: no se pudieron generar respuestas de ningún agente experto.',
        connectionErrorDetail: [
            '⚠️ No se puede continuar la discusión porque no hay conexión con el servidor del modelo de IA.',
            '',
            '**Posibles causas:**',
            '- No se puede acceder al servidor de inferencia LLM (vLLM/LiteLLM).',
            '- La API key puede haber expirado o superado su cuota.',
            '- Verifica el estado de tu conexión de red.',
            '',
            'Inténtalo de nuevo en unos minutos.',
        ].join('\n'),
        discussionSummary: (expertCount, roundCount) => `${expertCount} expertos realizaron una discusión de ${roundCount} rondas.`,
    },
    de: {
        discussionFailureSummary: 'Diskussion fehlgeschlagen: Für alle Expertenagenten konnte keine Antwort erzeugt werden.',
        connectionErrorDetail: [
            '⚠️ Die Diskussion kann nicht fortgesetzt werden, da keine Verbindung zum KI-Modellserver besteht.',
            '',
            '**Mögliche Ursachen:**',
            '- Verbindung zum LLM-Inferenzserver (vLLM/LiteLLM) nicht möglich.',
            '- Der API-Schlüssel ist möglicherweise abgelaufen oder das Kontingent wurde überschritten.',
            '- Bitte prüfen Sie Ihre Netzwerkverbindung.',
            '',
            'Bitte versuchen Sie es in Kürze erneut.',
        ].join('\n'),
        discussionSummary: (expertCount, roundCount) => `${expertCount} Experten haben eine Diskussion mit ${roundCount} Runden durchgeführt.`,
    },
    fr: {
        discussionFailureSummary: 'Échec de la discussion : impossible de générer des réponses pour tous les agents experts.',
        connectionErrorDetail: [
            '⚠️ La discussion ne peut pas se poursuivre car il n\'y a pas de connexion au serveur du modèle IA.',
            '',
            '**Causes possibles :**',
            '- Impossible d\'accéder au serveur d\'inférence LLM (vLLM/LiteLLM).',
            '- La clé API a peut-être expiré ou dépassé son quota.',
            '- Veuillez vérifier l\'état de votre connexion réseau.',
            '',
            'Veuillez réessayer dans quelques instants.',
        ].join('\n'),
        discussionSummary: (expertCount, roundCount) => `${expertCount} experts ont mené une discussion de ${roundCount} tours.`,
    },
};

/**
 * 기본 토론 관점 — 에이전트를 싣는 add-on 이 없어도 토론이 성립하도록 엔진이 채우는 참여자.
 * 순서가 곧 선택 순서다(참여자가 적을 때 찬반이 먼저 갈리게).
 */
export const DISCUSSION_PERSPECTIVES: Record<PromptLocaleCode, ReadonlyArray<{ id: string; emoji: string; name: string; description: string }>> = {
    ko: [
        { id: 'perspective-opportunity', emoji: '💡', name: '기회·가치 분석', description: '주제가 가져올 이점과 가치, 추진해야 할 이유를 찾습니다' },
        { id: 'perspective-risk', emoji: '⚠️', name: '위험·반론 검토', description: '숨은 위험과 반대 논리, 실패 조건을 드러냅니다' },
        { id: 'perspective-feasibility', emoji: '🛠️', name: '실행 가능성 검토', description: '비용·일정·자원 등 현실의 제약에서 실행할 수 있는지 따집니다' },
        { id: 'perspective-evidence', emoji: '🔎', name: '근거·데이터 검증', description: '주장의 근거와 자료의 신뢰도를 확인하고 모르는 것을 구분합니다' },
        { id: 'perspective-stakeholder', emoji: '👥', name: '이해관계자 영향 분석', description: '영향을 받는 사람들의 입장과 장기적인 결과를 살핍니다' },
    ],
    en: [
        { id: 'perspective-opportunity', emoji: '💡', name: 'Opportunity and Value Analysis', description: 'Finds the benefits, the value created, and the reasons to proceed' },
        { id: 'perspective-risk', emoji: '⚠️', name: 'Risk and Counterargument Review', description: 'Surfaces hidden risks, opposing arguments, and conditions for failure' },
        { id: 'perspective-feasibility', emoji: '🛠️', name: 'Feasibility Review', description: 'Examines whether it can be done under real limits of cost, time, and resources' },
        { id: 'perspective-evidence', emoji: '🔎', name: 'Evidence and Data Verification', description: 'Checks the support behind each claim and separates what is known from what is not' },
        { id: 'perspective-stakeholder', emoji: '👥', name: 'Stakeholder Impact Analysis', description: 'Considers the people affected and the long-term consequences' },
    ],
    ja: [
        { id: 'perspective-opportunity', emoji: '💡', name: '機会・価値分析', description: 'テーマがもたらす利点と価値、進めるべき理由を見いだします' },
        { id: 'perspective-risk', emoji: '⚠️', name: 'リスク・反論検討', description: '隠れたリスクと反対の論理、失敗の条件を明らかにします' },
        { id: 'perspective-feasibility', emoji: '🛠️', name: '実現可能性の検討', description: '費用・日程・資源などの現実の制約の中で実行できるかを検討します' },
        { id: 'perspective-evidence', emoji: '🔎', name: '根拠・データ検証', description: '主張の根拠と資料の信頼性を確認し、不明な点を区別します' },
        { id: 'perspective-stakeholder', emoji: '👥', name: '利害関係者への影響分析', description: '影響を受ける人々の立場と長期的な結果を考察します' },
    ],
    zh: [
        { id: 'perspective-opportunity', emoji: '💡', name: '机会与价值分析', description: '找出该主题带来的好处、价值以及应当推进的理由' },
        { id: 'perspective-risk', emoji: '⚠️', name: '风险与反方论点审查', description: '揭示隐藏的风险、反对的理由和失败的条件' },
        { id: 'perspective-feasibility', emoji: '🛠️', name: '可行性审查', description: '考察在成本、时间、资源等现实限制下能否实施' },
        { id: 'perspective-evidence', emoji: '🔎', name: '证据与数据核实', description: '核对论点的依据与资料的可信度，区分已知与未知' },
        { id: 'perspective-stakeholder', emoji: '👥', name: '利益相关者影响分析', description: '考虑受影响人群的立场与长期后果' },
    ],
    es: [
        { id: 'perspective-opportunity', emoji: '💡', name: 'Análisis de oportunidades y valor', description: 'Identifica los beneficios, el valor y las razones para avanzar' },
        { id: 'perspective-risk', emoji: '⚠️', name: 'Revisión de riesgos y objeciones', description: 'Expone riesgos ocultos, argumentos contrarios y condiciones de fracaso' },
        { id: 'perspective-feasibility', emoji: '🛠️', name: 'Revisión de viabilidad', description: 'Examina si es realizable con los límites reales de costo, tiempo y recursos' },
        { id: 'perspective-evidence', emoji: '🔎', name: 'Verificación de evidencia y datos', description: 'Comprueba el sustento de cada afirmación y separa lo conocido de lo desconocido' },
        { id: 'perspective-stakeholder', emoji: '👥', name: 'Análisis del impacto en las partes interesadas', description: 'Considera a las personas afectadas y las consecuencias a largo plazo' },
    ],
    de: [
        { id: 'perspective-opportunity', emoji: '💡', name: 'Chancen- und Nutzenanalyse', description: 'Findet Vorteile, Nutzen und Gründe für das Vorhaben' },
        { id: 'perspective-risk', emoji: '⚠️', name: 'Prüfung von Risiken und Gegenargumenten', description: 'Deckt verborgene Risiken, Gegenargumente und Bedingungen des Scheiterns auf' },
        { id: 'perspective-feasibility', emoji: '🛠️', name: 'Prüfung der Umsetzbarkeit', description: 'Untersucht die Umsetzung unter realen Grenzen von Kosten, Zeit und Ressourcen' },
        { id: 'perspective-evidence', emoji: '🔎', name: 'Prüfung von Belegen und Daten', description: 'Prüft die Grundlage jeder Aussage und trennt Bekanntes von Unbekanntem' },
        { id: 'perspective-stakeholder', emoji: '👥', name: 'Analyse der Auswirkungen auf Beteiligte', description: 'Betrachtet die Betroffenen und die langfristigen Folgen' },
    ],
    fr: [
        { id: 'perspective-opportunity', emoji: '💡', name: 'Analyse des opportunités et de la valeur', description: 'Identifie les avantages, la valeur et les raisons d’avancer' },
        { id: 'perspective-risk', emoji: '⚠️', name: 'Examen des risques et des objections', description: 'Met au jour les risques cachés, les contre-arguments et les conditions d’échec' },
        { id: 'perspective-feasibility', emoji: '🛠️', name: 'Examen de la faisabilité', description: 'Vérifie si c’est réalisable avec les limites réelles de coût, de temps et de ressources' },
        { id: 'perspective-evidence', emoji: '🔎', name: 'Vérification des preuves et des données', description: 'Contrôle le fondement de chaque affirmation et distingue le connu de l’inconnu' },
        { id: 'perspective-stakeholder', emoji: '👥', name: 'Analyse de l’impact sur les parties prenantes', description: 'Considère les personnes concernées et les conséquences à long terme' },
    ],
};

/**
 * 채팅 오케스트레이션 배정 가이드에 싣는 start_discussion 의 절 — 지시문 언어별(한국어 외 판정 언어는 en).
 * Base(orchestration-dispatch)가 다른 도구의 절과 이어 한 문장으로 만든다. 언어 키는 계약
 * (turn-integrations `ContributedOrchestrationTool.promptGuideClause`)과 같다.
 */
export const DISCUSSION_PROMPT_GUIDE_CLAUSE: Readonly<Record<'ko' | 'en', string>> = {
    ko: 'start_discussion 은 관점이 갈리는 주제의 결론을 만들 때',
    en: 'start_discussion to reach a conclusion on a topic where perspectives diverge',
};

/**
 * 합의/충돌 평가 프롬프트 (영어 고정) — discussion-engine evaluateConsensus 에서 분리.
 * (No-Hardcoding: 인라인 프롬프트 외부화. 언어 무관 단일 프롬프트.)
 */
export const EVALUATION_CONSENSUS_PROMPT = `You are an impartial evaluator analyzing multiple expert opinions on a topic.
Identify consensus points (where experts agree) and conflict points (where experts disagree).

Return ONLY a JSON object in this exact format:
{"consensus":["point1","point2"],"conflicts":["point1","point2"]}

Rules:
- Each point should be a single concise sentence
- Maximum 5 consensus points and 5 conflict points
- If no conflicts, return empty array for conflicts
- Respond in the same language as the opinions`;
