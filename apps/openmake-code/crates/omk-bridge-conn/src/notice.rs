//! `bridge_notice` 검증 — TS `parseNotice`·`stripControl`. 화이트리스트 종류·taskId 형식·표시 텍스트 정리만 하고
//! 아무 동작도 일으키지 않는다(서버 발 텍스트는 표시 전용).

use std::sync::LazyLock;

use serde_json::{Map, Value};

use crate::constants::{
    NOTICE_KINDS, NOTICE_QUESTION_EXCERPT_MAX, NOTICE_QUESTION_FALLBACK, NOTICE_QUESTION_KINDS,
    NOTICE_TOOL_NAME_MAX, TASK_ID_RE_FLAGS, TASK_ID_RE_SOURCE,
};
use crate::js_string;

/// 상수 표의 글자를 그대로 컴파일한다 — 표(fixture)와 판정이 같은 문자열을 쓴다.
#[allow(clippy::expect_used)]
static TASK_ID_RE: LazyLock<regress::Regex> = LazyLock::new(|| {
    regress::Regex::with_flags(TASK_ID_RE_SOURCE, TASK_ID_RE_FLAGS)
        .expect("TASK_ID_RE_SOURCE 는 고정 정규식이다")
});

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Notice {
    pub notice: &'static str,
    pub task_id: String,
    pub tool_name: String,
    /// 질문 종류(`NOTICE_QUESTION_KINDS` 중 하나) — 있으면 사람의 답을 기다리는 질문이다. 없으면 도구 실행 승인이거나 구 서버.
    pub question: Option<&'static str>,
    /// 질문 앞부분 — `question` 이 있을 때만.
    pub question_excerpt: Option<String>,
}

impl Notice {
    /// TS `parseNotice` 결과와 같은 꼴 — 질문 정보는 값이 있을 때만 키가 있다.
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("notice".into(), self.notice.into());
        m.insert("taskId".into(), self.task_id.clone().into());
        m.insert("toolName".into(), self.tool_name.clone().into());
        if let Some(q) = self.question {
            m.insert("question".into(), q.into());
        }
        if let Some(e) = &self.question_excerpt {
            m.insert("questionExcerpt".into(), e.clone().into());
        }
        Value::Object(m)
    }
}

/// 제어 문자(U+0000~001F, U+007F) 제거. U+0080~009F 는 남긴다(TS 그대로).
fn strip_control(s: &str) -> String {
    s.chars()
        .filter(|&c| c >= '\u{20}' && c != '\u{7F}')
        .collect()
}

pub fn task_id_ok(s: &str) -> bool {
    TASK_ID_RE.find(s).is_some()
}

/// 서버 발 표시 글 — 제어 문자 제거 → JS `trim` → UTF-16 상한에서 자른다(TS `displayText`).
fn display_text(raw: &str, max: usize) -> String {
    let stripped = strip_control(raw);
    js_string::slice_utf16(js_string::trim(&stripped), max).to_owned()
}

/// 서버 프레임(JSON 객체)에서 알림을 읽는다. 부적합하면 `None`.
/// 질문 정보(`question`·`questionExcerpt`)는 선택이다 — 글이 아니거나 비면 없는 것으로 보고, 모르는 종류는
/// `NOTICE_QUESTION_FALLBACK` 으로 읽는다. 질문 앞부분은 `question` 이 있을 때만 남긴다.
pub fn parse_notice(frame: &Value) -> Option<Notice> {
    let kind = frame.get("notice").and_then(Value::as_str)?;
    let notice = NOTICE_KINDS.iter().copied().find(|k| *k == kind)?;
    let task_id = frame.get("taskId").and_then(Value::as_str)?;
    if !task_id_ok(task_id) {
        return None;
    }
    let raw = frame.get("toolName").and_then(Value::as_str)?;
    let tool_name = display_text(raw, NOTICE_TOOL_NAME_MAX);
    if tool_name.is_empty() {
        return None;
    }
    let mut n = Notice {
        notice,
        task_id: task_id.to_owned(),
        tool_name,
        question: None,
        question_excerpt: None,
    };
    let q = frame
        .get("question")
        .and_then(Value::as_str)
        .map(|raw| js_string::trim(&strip_control(raw)).to_owned())
        .unwrap_or_default();
    if q.is_empty() {
        return Some(n);
    }
    n.question = Some(
        NOTICE_QUESTION_KINDS
            .iter()
            .copied()
            .find(|k| *k == q)
            .unwrap_or(NOTICE_QUESTION_FALLBACK),
    );
    n.question_excerpt = frame
        .get("questionExcerpt")
        .and_then(Value::as_str)
        .map(|raw| display_text(raw, NOTICE_QUESTION_EXCERPT_MAX))
        .filter(|e| !e.is_empty());
    Some(n)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use serde_json::json;

    use super::parse_notice;

    /// 100 단위 경계가 대리 쌍 한가운데 — TS 는 반쪽을 남기고 Rust 는 그 글자를 뺀다(D-49-4, fixture 밖).
    #[test]
    fn tool_name_cut_inside_surrogate_pair_drops_the_char() {
        let name = format!("x{}", "\u{1F600}".repeat(50));
        let n = parse_notice(&json!({
            "notice": "approval_pending", "taskId": "task-aaaaaaaa-0001", "toolName": name
        }))
        .unwrap();
        assert_eq!(n.tool_name, format!("x{}", "\u{1F600}".repeat(49)));
    }

    /// 질문 앞부분 200 단위 경계도 같다 — TS 는 반쪽을 남기고 Rust 는 그 글자를 뺀다(fixture 밖, CONN.md).
    #[test]
    fn excerpt_cut_inside_surrogate_pair_drops_the_char() {
        let text = format!("x{}", "\u{1F600}".repeat(100));
        let n = parse_notice(&json!({
            "notice": "approval_pending", "taskId": "task-aaaaaaaa-0001", "toolName": "ask_human",
            "question": "ask", "questionExcerpt": text
        }))
        .unwrap();
        assert_eq!(n.question, Some("ask"));
        assert_eq!(
            n.question_excerpt.as_deref(),
            Some(format!("x{}", "\u{1F600}".repeat(99)).as_str())
        );
    }
}
