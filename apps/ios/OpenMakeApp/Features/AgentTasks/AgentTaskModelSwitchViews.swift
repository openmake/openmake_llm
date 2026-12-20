import OpenMakeKit
import SwiftUI

/// 역할 모델 전환 질문의 내용 — 역할·지금 모델·사유·바꿀 모델. 웹 `components/approvals/model-switch-choices.tsx` 의 목록과 같은 줄·글자.
/// 큰 접근성 글자에서는 이름 칸이 값 칸을 밀어내지 않게 이름 아래에 값을 둔다.
struct AgentTaskModelSwitchSummary: View {
    let question: AgentTaskModelSwitchQuestion
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private struct Row: Identifiable {
        let label: String
        let value: String
        /// 모델 이름 — 고정폭 글꼴(웹은 font-mono)
        let isModel: Bool
        var id: String { label }
    }

    private var rows: [Row] {
        [
            Row(label: AgentTaskModelSwitchText.roleLabel, value: AgentTaskModelSwitchText.roleName(question.role), isModel: false),
            Row(label: AgentTaskModelSwitchText.currentModelLabel, value: question.fromModel, isModel: true),
            Row(label: AgentTaskModelSwitchText.reasonLabel, value: AgentTaskModelSwitchText.reasonText(question.reason), isModel: false),
            Row(label: AgentTaskModelSwitchText.targetModelLabel, value: question.toModel, isModel: true),
        ]
    }

    var body: some View {
        Group {
            if dynamicTypeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(rows) { row in
                        VStack(alignment: .leading, spacing: 2) {
                            label(row.label)
                            value(row.value, isModel: row.isModel)
                        }
                    }
                }
            } else {
                Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 4) {
                    ForEach(rows) { row in
                        GridRow(alignment: .firstTextBaseline) {
                            label(row.label)
                            value(row.value, isModel: row.isModel)
                        }
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(10)
        .background(Instrument.bg, in: RoundedRectangle(cornerRadius: 10))
    }

    private func label(_ text: String) -> some View {
        Text(text)
            .font(.caption)
            .foregroundStyle(Instrument.muted)
            .fixedSize()
    }

    private func value(_ text: String, isModel: Bool) -> some View {
        Text(text)
            .font(isModel ? Instrument.mono(size: 12) : .caption)
            .foregroundStyle(Instrument.fg)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)
    }
}

/// 선택지가 정해진 질문의 답 버튼 — 누르면 그 선택지를 곧바로 답으로 보낸다(호출부). 한 줄에 들어가면 한 줄, 아니면 세로로
/// 쌓는다(글자를 자르지 않는다 — 승인 카드 버튼 줄과 같은 방식). '작업 중단'은 거절과 같은 결과라 파괴 표시를 단다.
/// 승인·거절로 답하는 질문도 이 버튼 줄을 쓴다(그때는 '거절'이 파괴 표시).
struct AgentTaskAnswerChoiceButtons: View {
    let choices: [AgentTaskAnswerChoice]
    var destructiveChoiceID: String = AgentTaskModelSwitchChoice.abort.rawValue
    let onChoose: (AgentTaskAnswerChoice) -> Void

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                ForEach(choices) { choice in
                    button(choice, fullWidth: false)
                }
            }
            VStack(alignment: .leading, spacing: 8) {
                ForEach(choices) { choice in
                    button(choice, fullWidth: true)
                }
            }
        }
    }

    private func button(_ choice: AgentTaskAnswerChoice, fullWidth: Bool) -> some View {
        Button(role: choice.id == destructiveChoiceID ? .destructive : nil) {
            onChoose(choice)
        } label: {
            Text(choice.label)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: fullWidth ? .infinity : nil, alignment: .leading)
        }
        .buttonStyle(.bordered)
        // 큰 글자에서 여러 줄이 되면 캡슐 모양이 크게 부푼다 — 모서리만 둥근 사각형으로
        .buttonBorderShape(.roundedRectangle)
    }
}
