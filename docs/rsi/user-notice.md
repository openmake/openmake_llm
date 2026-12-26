# 사용자 고지

자기개선(RSI)을 켜기 전에 사용자에게 알리는 글이다. 켜는 순서는 [운영 안내](runbook.md)에 있다.

**앱이 이 글을 줄여 보여 준다.** `RSI_NOTICE_ENABLED` 를 켜면 로그인한 사용자에게 한 번 뜨고, 설정 → 일반에서 다시 볼 수 있다. 꺼져 있을 때도 설정에서 읽을 수는 있지만 보았다고 적을 수는 없다. 신호는 고지를 본 사용자의 것만 모은다. 로그인하지 않은 방문자에게는 뜨지 않고, 방문자의 신호는 모으지 않는다.

- 화면의 글은 `apps/web/messages/*.json` 의 `rsiNotice` 에 있다. 보관 기간은 서버의 값으로 채워진다.
- 모으는 것·쓰는 곳·보관·끄는 법의 뜻이 달라지게 고치면 이 글과 다섯 언어의 화면 글을 함께 고치고, `RSI_NOTICE_VERSION` 을 서버(`apps/api/src/config/rsi.ts`)와 화면(`apps/web/lib/rsi-admin.ts`)에서 함께 올린다. 모두에게 다시 뜨고, 다시 볼 때까지 모으지 않는다. 오탈자를 고칠 때는 올리지 않는다.

아래 글은 메일이나 게시판으로 따로 알릴 때 쓴다.

보내기 전에 이 서버에 맞게 고친다.

- **보관 기간**: 글에는 기본값 90일로 적었다. `RSI_EVIDENCE_RETENTION_DAYS` 를 바꿨으면 그 값으로 고친다.
- **모델**: `agent`·`judge` 역할의 모델이 외부 서비스면 그 이름을 적는다. 서버 안에서 돌면 그렇게 적는다.
- **메뉴 이름**: 설정 화면의 지금 이름과 같은지 본다.
- 법률 검토를 거친 글이 아니다. 개인정보 처리방침을 고쳐야 하는지는 따로 확인한다.

## 한국어

> **지난 실패에서 배우는 기능을 켭니다**
>
> [날짜]부터 채팅과 에이전트 작업에서 자주 되풀이되는 실패를 찾아, 같은 실패를 줄이는 지침을 만듭니다. 지침은 평가를 거치고 관리자가 승인한 뒤에만 적용됩니다.
>
> **모으는 것**
>
> - 채팅 답변과 작업이 성공했는지, 실패·취소·거절·시간 초과로 끝났는지, 그 까닭을 나타내는 코드와 작업 결과를 검토한 판정
> - 실패한 도구의 이름, 오류의 종류, 도구를 막은 규칙의 종류, 실패한 횟수와 도구를 쓴 횟수
> - 답변에 누른 "도움이 됐어요"·"아쉬워요"·다시 생성
> - 언제, 어떤 모델과 에이전트에서 났는지, 작업을 어디에서 돌렸고 직접 시켰는지 예약이었는지, 그때 적용한 지침의 번호, 어느 채팅이나 작업의 것인지 가리키는 번호
> - 코딩 도구를 이 서버에 연결해 쓰면 그 도구의 이름과 버전, 실행한 프로그램의 이름, 종료 코드, 걸린 시간, 모델과 도구를 부른 횟수, 저장소와 파일을 알아볼 수 없게 바꾼 값
>
> **모으지 않는 것**
>
> - 대화, 코드, 파일, 오류 메시지의 내용. 다만 답변에 반응하면 그 질문과 답의 사본을 에이전트 개선용으로 따로 저장할 수 있습니다.
> - 명령에 적은 값, 저장소와 파일의 이름
>
> **쓰는 곳**
>
> 모은 신호를 간추려 [AI 모델 이름 또는 "이 서버의 AI 모델"]에 보내 지침을 씁니다. 누구의 신호인지는 보내지 않습니다. 만들어진 지침은 다른 사용자에게도 적용될 수 있습니다.
>
> **보관 기간**
>
> 90일 뒤에 지웁니다. 승인된 지침의 근거로 쓰인 신호만 그 지침을 쓰는 동안 더 남습니다. 질문과 답의 사본도 같은 기간 뒤에 지우고, 수집을 끄면 바로 지웁니다.
>
> 수집을 끄거나 계정을 지우면 신호는 근거로 쓰인 것까지 바로 지웁니다. 그 신호로 만든 글은 이렇게 됩니다.
>
> - 내 신호만으로 만든 글: 승인되지 않은 것은 한 시간 안에 지웁니다. 승인된 지침은 한 시간 안에 적용에서 빠집니다. 승인된 글과 승인 기록은 남지만 누구의 신호였는지는 남지 않습니다.
> - 다른 사용자의 신호도 근거가 된 글: 남고, 계속 적용될 수 있습니다.
>
> **끄는 법**
>
> 설정 → 일반 → "개선용 신호 수집" 을 끕니다. 지금 바로 끌 수 있습니다. 끄면 이미 모은 신호와, 답변에 반응해 저장된 질문과 답의 사본을 지우고, 다시 켜도 꺼 둔 동안의 것은 모으지 않습니다. 꺼도 다른 기능은 그대로 쓸 수 있습니다. 시험 중인 지침은 더 적용되지 않고, 시험이 끝난 지침은 계속 적용됩니다.
>
> **미리 받기**
>
> 설정 → 일반 → "개선 지침 미리 받기" 를 켜면 아직 시험 중인 지침을 먼저 받습니다. 답변이 달라지거나 나빠질 수 있습니다. 언제든 끌 수 있습니다.
>
> 켜지 않아도 시험의 마지막 단계에서는 모든 사용자에게 적용됩니다. 시험 중인 지침을 전혀 받지 않으려면 "개선용 신호 수집" 을 끄세요.

관리자는 "미리 받기" 를 켜지 않아도 시험 중인 지침을 가장 먼저 받는다. 관리자에게는 이 문장을 더해 보낸다.

> 관리자 계정에는 승인한 지침이 가장 먼저 적용됩니다. 답변이 나빠진 것 같으면 관리 화면의 "자기 개선" 에서 멈출 수 있습니다.

## English

> **We're turning on a feature that learns from past failures**
>
> From [date], this server looks for failures that keep happening in chats and agent tasks and writes guidance to reduce them. Guidance is applied only after it has been evaluated and approved by an administrator.
>
> **What is collected**
>
> - Whether a chat answer or task succeeded, failed, was cancelled, was denied or timed out, a code for the reason, and the verdict from checking a task's result
> - The names of tools that failed, the type of error, the type of rule that blocked a tool, and how many times tools failed and were used
> - "Helpful" and "Not helpful" ratings and regenerations of answers
> - When it happened, which model and agent were used, where a task ran and whether you started it or it was scheduled, the IDs of the guidance applied at the time, and an ID that points to the chat or task
> - If you connect a coding tool to this server: its name and version, the names of programs it ran, exit codes, time taken, how many times it called the model and tools, and repository and file identifiers that have been converted so they can't be read
>
> **What is not collected**
>
> - The content of conversations, code, files or error messages. However, when you react to an answer, a copy of that question and answer may be stored separately to improve the agent.
> - Values you typed into commands, and the names of repositories and files
>
> **How it is used**
>
> A summary of these signals is sent to [AI model name, or "the AI model on this server"] to write guidance. It does not say whose signals they are. The resulting guidance may also be applied to other users.
>
> **How long it is kept**
>
> Signals are deleted after 90 days. Only signals behind approved guidance are kept longer, for as long as that guidance is in use. Copies of a question and answer are deleted after the same period, or right away if you turn collection off.
>
> If you turn collection off or delete your account, all your signals are deleted right away, including signals behind approved guidance. What happens to text written from them:
>
> - Text based only on your signals: if it was not approved, it is deleted within an hour. Approved guidance stops being applied within an hour. Its text and approval record are kept, but not whose signals it came from.
> - Text that is also based on other users' signals: it is kept and may still be applied.
>
> **How to turn it off**
>
> Go to Settings → General and turn off "Improvement signals". You can do this now. Signals already collected are deleted, along with copies of questions and answers stored when you reacted, and if you turn it back on, signals from the time it was off are not collected. Everything else keeps working. Guidance that is still being tested stops applying to you. Guidance that has finished testing still applies.
>
> **Getting guidance early**
>
> If you turn on "Get new guidance early" in Settings → General, you receive guidance that is still being tested. Answers may change or get worse. You can turn it off at any time.
>
> Even if you leave it off, guidance in its final stage of testing is applied to all users. To receive no guidance that is still being tested, turn off "Improvement signals".

For administrators, add:

> Approved guidance is applied to administrator accounts first. If answers seem worse, you can stop it from "Self-improvement" in the admin console.
