# 31. UI/UX 문제

2026-12-23 · 디자인 2차 1~7단계를 적용한 소스 기준 · [기능 설계 문제](32-feature-gaps.md) · [화면과 사용 흐름](09-ui-ux.md)

**이미 있는 기능**을 보여 주고 쓰게 하는 방식의 문제만 모았다. 새 동작이나 정책을 정해야 하는 문제는 [32](32-feature-gaps.md)에 있다.

예시 데이터를 넣은 1440×900 화면을 마우스와 키보드로 직접 써 보고 확인했다. 코드로만 확인한 항목은 따로 적었다. 아직 고친 것은 없다. 제안은 사용자가 정하기 전의 후보다.

항목마다 다른 ADE의 방식을 함께 적었다. 조사 방법과 한계는 [다른 제품을 확인한 범위](#compare)에 있다.

| 번호 | 문제 | 정도 | 상태 |
|---|---|---|---|
| [U1](#u1) | 실패한 응답이 두 답변으로 나뉘고 오류가 두 번 나온다 | 높음 | 결정 대기 |
| [U2](#u2) | 보내지 못한 이유가 3.2초 뒤 사라진다 | 높음 | 보류 |
| [U3](#u3) | 확인할 대화가 화면 전체를 흐리는 창으로 열린다 | 보통 | 결정 대기 |
| [U4](#u4) | 같은 승인 요청이 한 화면에 두 번 나온다 | 보통 | 결정 대기 |
| [U5](#u5) | 명령 팔레트에 있는 기능이 빠져 있고 이름이 모호하다 | 보통 | 결정 대기 |
| [U6](#u6) | 보관 바로 아래에 영구 삭제가 있다 | 보통 | 결정 대기 |
| [U7](#u7) | 보관한 뒤 아무 안내가 없다 | 보통 | 보류 |
| [U8](#u8) | 대기 메시지를 고칠 때 큰 창이 뜬다 | 보통 | 보류 |
| [U9](#u9) | 에이전트가 없을 때 설정으로 가는 길이 없다 | 보통 | 보류 |
| [U10](#u10) | 사용 한도 안내에 초기화 시각이 없다 | 낮음 | 결정 대기 |
| [U11](#u11) | 대화를 옮긴 뒤 포커스가 입력창에 없다 | 보통 | 보류 |
| [U12](#u12) | Ctrl+1~9가 단축키 이름과 다르게 동작한다 | 보통 | 보류 |
| [U13](#u13) | 상태 변화가 화면 읽기 프로그램에 전달되지 않는다 | 확인 필요 | 확인 필요 |

**보류**는 2026-12-23에 사용자가 넘어가기로 한 '키보드와 안내' 묶음이다. 그중 U2, U7, U8, U9는 키보드와 관계가 없어 다시 넣을지 확인이 필요하다.

<a id="u1"></a>
## U1. 실패한 응답이 두 답변으로 나뉜다

![응답 실패 화면](ux/issue-failure.png)

- **지금** — "응답을 받지 못했어요"가 한 답변으로 나오고, 오류가 또 다른 답변으로 나온다. 오류 원문은 본문과 '실행 오류'에 같은 문장으로 두 번 나온다.
- **원인** — [실행이 끝날 때](../prototype/codex.js) 진행 중이던 답변의 글을 바꾸고, [실패 이벤트](../prototype/runs.js)가 메시지를 하나 더 만든다. 자세한 진단이 없으면 [오류 상자](../prototype/workspace.js)가 본문을 그대로 다시 쓴다.
- **제안** — 한 답변에 실패 이유를 한 번만 보여 준다. 자세한 내용이 따로 있을 때만 펼침을 둔다.
- **함께 볼 것** — 다시 시도 버튼은 새 기능이다. [F2](32-feature-gaps.md#f2)에서 정한다.

**다른 제품**

| 제품 | 방식 | 근거 |
|---|---|---|
| Claude Code | 오류를 대화 안에 보여 준다. 일시 오류는 최대 10번까지 자동으로 다시 시도한 뒤에 오류를 보여 준다. | [문서](https://code.claude.com/docs/en/errors) |
| Antigravity | 오류 카드에 다시 시도 버튼을 둔다. | [변경 기록](https://antigravity.google/docs/changelog) |
| Orca | 답변과 구분되는 알림 한 줄에 자세히 보기를 둔다. 사용 한도는 입력창 옆 카드로 옮긴다. | [소스](https://github.com/stablyai/orca/blob/main/src/renderer/src/components/native-chat/messages/notices/NativeChatNoticeRow.tsx) |
| Paseo | 답변과 구분되는 색을 넣은 줄로 보여 준다. | [소스](https://github.com/getpaseo/paseo/blob/main/packages/app/src/components/message.tsx) |
| T3 Code | 닫을 수 있는 배너로 보여 준다. 대화에도 함께 남는지는 확인하지 못했다. | [소스](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/chat/ThreadErrorBanner.tsx) |

확인하지 못함: Codex

**비교하면** — 실패를 답변과 다른 모양으로 구분하는 제품이 많다. 실패를 일반 답변 두 개로 나누는 방식은 찾지 못했다.

<a id="u2"></a>
## U2. 보내지 못한 이유가 사라진다

- **지금** — 같은 폴더가 사용 중이거나 동시 실행 6개가 찼을 때 등, 보내기가 거절된 이유를 잠깐 뜨는 안내로만 알린다. 어느 대화가 막고 있는지도 나오지 않는다.
- **제안** — 거절 이유는 입력창 위에 남기고 다시 보내면 지운다. 막고 있는 대화의 이름을 넣는다. 성공 안내는 지금처럼 둔다.
- **함께 볼 것** — [F1](32-feature-gaps.md#f1)에서 첫 메시지도 대기열에 넣기로 하면 이 안내의 대부분이 필요 없어진다. F1을 먼저 정한다.

**다른 제품**

| 제품 | 방식 | 근거 |
|---|---|---|
| Orca | 이유를 입력창 옆에 남기고 닫을 수 있게 한다. 보내지 못한 메시지에는 그 아래에 이유와 다시 시도를 붙인다. | [입력창](https://github.com/stablyai/orca/blob/main/src/renderer/src/components/native-chat/composer/controls/NativeChatComposerNotices.tsx) · [메시지](https://github.com/stablyai/orca/blob/main/src/renderer/src/components/native-chat/messages/rows/NativeChatUserMessageRow.tsx) |
| Paseo | 입력창에 오류를 남긴다. 붙여넣기 실패는 잠깐 뜨는 안내로 알린다. | [소스](https://github.com/getpaseo/paseo/blob/main/packages/app/src/composer/index.tsx) |
| T3 Code | 이미지를 기다리는 전송은 취소 버튼이 있는 배너로 보여 준다. 너무 긴 메시지는 잠깐 뜨는 안내로 알린다. | [소스](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/chat/ComposerHeldSendBanner.tsx) |

확인하지 못함: Claude Code, Codex, Antigravity

**비교하면** — 전송 실패의 이유는 입력창 근처에 남긴다. 제안과 같은 방향이다.

<a id="u3"></a>
## U3. 확인할 대화가 창으로 열린다

![확인할 대화 창](ux/issue-inbox.png)

- **지금** — 한 건만 있어도 화면 전체를 흐리고 가운데에 창을 띄운다. 창에는 대화 이름만 있고 무엇을 묻는지는 없다. 결국 대화를 열어야 답할 수 있다.
- **제안** — 뒤를 흐리지 않는 목록으로 바꾸고 요청 내용을 한 줄 보여 준다. 고르면 그 대화로 간다. 목록에서 바로 승인하게 할지는 정하지 않았다.

**다른 제품**

| 제품 | 방식 | 근거 |
|---|---|---|
| Claude Code | 프로젝트의 Overview 패널에 답이 필요한 대화를 묶어 보여 준다. | [문서](https://code.claude.com/docs/en/claude-projects) |
| Codex | 사이드바의 종 버튼으로 활동 목록을 연다. 확인이 필요한 다음 대화로 가는 단축키도 있다. | [알림](https://learn.chatgpt.com/docs/notifications) · [단축키](https://learn.chatgpt.com/docs/reference/commands) |
| Antigravity | 사이드바를 상태별로 묶을 수 있다. 대화에 마우스를 올리면 상태를 보여 준다. | [변경 기록](https://antigravity.google/docs/changelog) |
| Orca | 사이드바에서 여는 활동 목록이 있다. 봇의 질문은 작은 창에서 바로 답한다. 이 기능은 실험 단계다. 에이전트 항목은 대화를 연다. | [문서](https://orca.dev/docs/activity) |
| Paseo | 사이드바를 상태별로 묶을 수 있고 입력이 필요한 상태를 따로 표시한다. | [소스](https://github.com/getpaseo/paseo/blob/main/packages/app/src/i18n/resources/en.ts) |
| T3 Code | 입력이 필요한 대화를 목록 위로 올린다. 별도 목록은 찾지 못했다. | [문서](https://github.com/pingdotgg/t3code/blob/main/docs/user/thread-sidebar.md) |

**비교하면** — 모두 사이드바나 패널에서 보여 준다. 화면 전체를 흐리는 창은 찾지 못했다. 목록에서 바로 답하는 방식도 Orca의 봇에서만 찾았으므로, 고르면 대화로 가는 것만으로 충분해 보인다.

<a id="u4"></a>
## U4. 승인 요청이 두 번 나온다

- **지금** — 승인을 기다리는 대화를 열면 대화의 승인 카드와 오른쪽 작업 패널의 '확인 필요'가 같은 요청을 동시에 보여 준다.
- **제안** — 지금 보고 있는 대화의 요청은 패널에서 뺀다. 워커처럼 화면에 없는 요청만 패널에 남긴다.

**다른 제품**

| 제품 | 방식 | 근거 |
|---|---|---|
| Claude Code | 대화 안의 카드로 묻는다. | [문서](https://code.claude.com/docs/en/desktop) |
| Antigravity | 대화 안의 카드로 묻는다. | [문서](https://antigravity.google/docs/permissions) |
| Orca | 입력창 자리에 카드를 띄운다. 워커의 요청은 워커를 부른 대화에도 나온다. | [소스](https://github.com/stablyai/orca/blob/main/src/renderer/src/components/native-chat/prompts/NativeChatApprovalCard.tsx) |
| Paseo | 대화 흐름 안의 카드로 묻는다. | [소스](https://github.com/getpaseo/paseo/blob/main/packages/app/src/agent-stream/view.tsx) |
| T3 Code | 입력창 자리에서 묻는다. 하위 에이전트의 요청은 부모 대화에서 답할 수 있다. | [소스](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/chat/ChildThreadApprovals.tsx) |

확인하지 못함: Codex

**비교하면** — 지금 보는 대화의 요청은 한 곳에서 묻고, 하위 에이전트의 요청만 다른 대화에도 보여 준다. 제안과 같은 방향이다.

<a id="u5"></a>
## U5. 명령 팔레트에서 찾을 수 없는 기능

- **지금** — [명령 목록](../prototype/app.js)은 화면 이동이 대부분이다. 앱에 있는 응답 중단, 보관, 모델 변경, 계획 먼저, 제목 수정은 찾을 수 없다.
- **이름** — '작업', '파일', '대화', 'Git'만 보고는 무엇이 열리는지 알기 어렵다. '워커 대화'와 '워커 흐름'도 구분하기 어렵다.
- **제안** — 보관, 모델 변경, 계획 먼저부터 넣고 지금 쓸 수 없는 명령은 숨긴다. 이름은 '작업 패널 열기'처럼 동작으로 쓴다.

**다른 제품**

| 제품 | 방식 | 근거 |
|---|---|---|
| Codex | Ctrl+K로 명령 메뉴를 연다. 어떤 명령이 있는지는 문서에 없다. 보관, 이름 변경, 모델, 계획은 / 명령으로 있다. | [단축키](https://learn.chatgpt.com/docs/reference/commands) · [/ 명령](https://learn.chatgpt.com/docs/reference/slash-commands) |
| Antigravity | 대화, 파일, 명령, 프로젝트로 나누고 명령 옆에 단축키를 보여 준다. 열린 대화를 고정하거나 이름을 바꿀 수 있다. | [단축키](https://antigravity.google/docs/cheatsheet) · [변경 기록](https://antigravity.google/docs/changelog) |
| Orca | 워크트리 만들기, 화면 나누기처럼 동작으로 이름을 쓴다. 보관, 이름 변경, 모델은 빠른 작업 목록에서 찾지 못했다. | [소스](https://github.com/stablyai/orca/blob/main/src/renderer/src/components/cmd-j/quick-actions.ts) |
| Paseo | 보관, 이름 변경, 모델 바꾸기, 계획 모드 켜고 끄기가 있다. | [소스](https://github.com/getpaseo/paseo/blob/main/packages/app/src/command-center/agent-control-contributions.ts) |
| T3 Code | 대화 보관 등이 있다. 이름 변경은 팔레트 안에 편집 칸이 없어 일부러 뺐다. | [소스](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/CommandPaletteThreadActions.tsx) |

확인하지 못함: Claude Code

**비교하면** — 보관은 두 곳, 모델과 계획은 Paseo에서 확인했다. 응답 중단이 팔레트에 있는 제품은 찾지 못했으므로 우선순위를 낮춘다. 이름은 Orca, Paseo, T3 Code 모두 동작으로 쓴다.

<a id="u6"></a>
## U6. 보관과 영구 삭제가 붙어 있다

![대화 메뉴](ux/issue-session-menu.png)

- **지금** — 대화 메뉴에서 '영구 삭제…'가 '보관' 바로 아래에 있다. 구분선도 색 구분도 없다. 누르면 확인 창이 한 번 더 나오므로 바로 지워지지는 않는다.
- **제안** — 영구 삭제를 맨 아래로 옮기고 구분선이나 위험 색으로 구분한다.

**다른 제품**

| 제품 | 방식 | 근거 |
|---|---|---|
| Claude Code | 메뉴에 보관이 있다. 워크트리에 미커밋 변경이 있으면 묻는 경우가 있다. 메뉴 순서는 찾지 못했다. | [문서](https://code.claude.com/docs/en/desktop) |
| Antigravity | 보관과 삭제를 맨 아래에 함께 두고 그 위에 구분선을 넣는다. | [변경 기록](https://antigravity.google/docs/changelog) |
| Orca | 워크트리 삭제를 위험 색으로 보여 준다. 맨 아래는 아니며 뒤에 구분선이 있다. | [소스](https://github.com/stablyai/orca/blob/main/src/renderer/src/components/sidebar/workspace-actions/context-menu/WorktreeContextMenuPopup.tsx) |
| Paseo | 보관이 마지막이고 메뉴에 삭제가 없다. 보관 전에 잃을 수 있는 변경과 멈출 에이전트를 알린다. | [소스](https://github.com/getpaseo/paseo/blob/main/packages/app/src/components/sidebar/sidebar-workspace-menu.tsx) |
| T3 Code | 마지막 묶음에 보관과 삭제를 차례로 두고 삭제만 위험 색으로 보여 준다. | [소스](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/threadActionMenu.logic.ts) |

확인하지 못함: Codex

**비교하면** — 보관과 삭제가 붙어 있는 것은 드물지 않다. 다른 점은 구분선이나 위험 색이 있다는 것이다. 그래서 떼어 놓기보다 구분해 보이게 하는 것이 핵심이다.

<a id="u7"></a>
## U7. 보관한 뒤 안내가 없다

- **지금** — 보관하면 목록에서 사라질 뿐 안내가 없다. 되돌리려면 대화 보관함에서 '프로젝트로 복원'을 찾아야 한다. 코드로 확인했다.
- **제안** — 보관했다는 안내에 '실행 취소'를 붙인다. 이미 있는 복원 기능을 부른다.

**다른 제품**

| 제품 | 방식 | 근거 |
|---|---|---|
| Claude Code | 보관한 대화 목록에서 보관을 해제한다. 보관 직후의 안내는 찾지 못했다. | [문서](https://code.claude.com/docs/en/desktop) |
| Codex | 설정의 보관한 대화에서 복원한다. 보관 직후의 안내는 찾지 못했다. | [문서](https://learn.chatgpt.com/docs/projects) |
| Paseo | 6초 동안 실행 취소를 보여 준다. 이미 멈춘 실행은 되살리지 못한다고 알린다. | [소스](https://github.com/getpaseo/paseo/blob/main/packages/app/src/workspace/archive-undo/internal/undo-window.tsx) |
| T3 Code | 5초 안에 실행 취소할 수 있다. Ctrl+Z로도 된다. | [문서](https://github.com/pingdotgg/t3code/blob/main/docs/user/keybindings.md) |

확인하지 못함: Antigravity, Orca

**비교하면** — 실행 취소를 주는 곳은 Paseo와 T3 Code다. 지금 안내 시간인 3.2초보다 길다.

<a id="u8"></a>
## U8. 대기 메시지 수정 창

- **지금** — 한 줄을 고치는데 화면 전체를 흐리는 창이 뜬다. 포커스는 글 상자가 아니라 닫기 버튼에 있다.
- **제안** — 대기 줄에서 바로 고치거나 입력창으로 옮긴다. 옮길 때는 쓰고 있던 초안을 지킨다. 창을 유지하더라도 포커스는 글 상자에 둔다.

**다른 제품**

| 제품 | 방식 | 근거 |
|---|---|---|
| Codex | 입력창 위의 대기 메시지를 고치고, 순서를 바꾸고, 지울 수 있다. 어디서 고치는지는 문서에 없다. | [문서](https://learn.chatgpt.com/docs/prompting) |
| Antigravity | 대기 메시지를 고칠 수 있다. 어디서 고치는지는 문서에 없다. | [문서](https://antigravity.google/docs/settings) |
| Orca | 대기 카드에서 바로 고친다. 이미지와 파일 참조도 함께 고친다. | [문서](https://orca.dev/docs/agents/native-chat) |
| Paseo | 대기열에서 빼서 입력창으로 옮긴다. 이미 보내는 중이면 그렇게 알린다. | [소스](https://github.com/getpaseo/paseo/blob/main/packages/app/src/composer/queue/actions.ts) |
| T3 Code | 첨부와 함께 입력창으로 옮긴다. 쓰고 있던 초안은 그대로 둔다. | [문서](https://github.com/pingdotgg/t3code/blob/main/docs/user/composer.md) |

확인하지 못함: Claude Code

**비교하면** — 방식은 두 가지다. 카드에서 바로 고치거나 입력창으로 옮긴다. 큰 창을 띄우는 곳은 찾지 못했다.

<a id="u9"></a>
## U9. 에이전트가 없는 첫 화면

- **지금** — 새 대화에 "사용할 수 있는 에이전트가 없어요"만 나온다. 설정의 에이전트 화면에도 '설치 안 됨'만 있고 설치 안내와 다시 확인이 없다.
- **제안** — 안내 옆에 에이전트 설정을 여는 버튼을 둔다. 설정에는 공식 설치 문서 링크와 다시 확인을 둔다. 앱이 직접 설치하지는 않는다.

**다른 제품**

| 제품 | 방식 | 근거 |
|---|---|---|
| Claude Code | 데스크톱 앱에 포함되어 있어 따로 설치하지 않는다. | [문서](https://code.claude.com/docs/en/desktop-quickstart) |
| Codex | 앱에서 로그인하고 시작한다. | [문서](https://learn.chatgpt.com/docs/quickstart) |
| Orca | 설정에서 실행 파일 위치를 넣는다. Antigravity 대화에서는 설치와 다시 확인 버튼을 준다. | [지원 목록](https://orca.dev/docs/agents/supported) · [대화](https://orca.dev/docs/agents/native-chat) |
| Paseo | 설정에 설치 안 됨과 함께 설치 안내를 여는 버튼을 둔다. | [문서](https://paseo.sh/docs/providers) |
| T3 Code | 첫 화면에서 공식 설치 프로그램을 실행해 주고 어떤 명령인지 보여 준다. 이미 설치되어 있으면 건너뛴다. | [문서](https://github.com/pingdotgg/t3code/blob/main/docs/user/welcome-page.md) |

**비교하면** — 여러 에이전트를 연결하는 세 제품은 모두 설치로 가는 길을 준다. 제안은 Paseo와 같은 방식이다. Antigravity는 자체 에이전트를 쓰므로 비교하지 않았다.

<a id="u10"></a>
## U10. 한도 안내에 초기화 시각이 없다

- **지금** — 한도에 도달하면 다른 에이전트로 이어서 할 수 있다. 언제 풀리는지는 아래쪽 사용량 표시를 따로 봐야 한다.
- **제안** — 시각을 알면 같은 메시지에 넣는다. 시각을 받지 못하면 넣지 않는다.

**다른 제품**

| 제품 | 방식 | 근거 |
|---|---|---|
| Claude Code | "You've hit your session limit · resets 3:45pm"처럼 같은 문장에 시각을 넣는다. | [문서](https://code.claude.com/docs/en/errors) |
| Codex | 사용량 화면에서 확인하게 한다. | [문서](https://learn.chatgpt.com/docs/pricing) |
| Antigravity | 5시간 한도의 초기화 안내가 있다. 실제 문구는 찾지 못했다. | [변경 기록](https://antigravity.google/docs/changelog) |
| Orca | 언제부터 이어 갈 수 있는지 알린다. 모르면 시각을 모른다고 쓴다. | [소스](https://github.com/stablyai/orca/blob/main/src/renderer/src/components/native-chat/usage/native-chat-usage-limit-row-words.ts) |
| T3 Code | 초기화 시각을 보여 준다. 모르면 직접 다시 시도하라고 쓴다. | [소스](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/chat/UsageLimitRecoveryBanner.tsx) |

확인하지 못함: Paseo

**비교하면** — 시각을 함께 보여 주는 곳이 많다. Orca와 T3 Code는 시각을 모를 때도 그 사실을 알린다.

<a id="u11"></a>
## U11. 대화를 옮긴 뒤의 포커스

- **지금** — 목록에서 클릭하면 목록 버튼에, 검색·Ctrl+Shift+U·Alt+←/→로 옮기면 아무 데도 포커스가 없다. 바로 입력한 글자가 초안에 들어가지 않는다. 승인을 처리한 뒤에도 입력창으로 돌아오지 않는다.
- **제안** — 대화를 열거나 승인을 처리하면 입력창으로 옮긴다. 목록을 방향키로 훑는 동안에는 옮기지 않는다.
- **결정** — 승인 버튼을 미리 선택하거나 Enter로 승인하는 방식은 넣지 않는다. 버튼의 키 표시와 새 선택 테두리도 넣지 않는다(2026-12-23 사용자 결정).

**다른 제품**

| 제품 | 방식 | 근거 |
|---|---|---|
| Codex | 승인 요청이 열려 있으면 Enter로 승인한다. 대화를 옮긴 뒤의 포커스는 찾지 못했다. | [단축키](https://learn.chatgpt.com/docs/reference/commands) |
| Antigravity | 승인은 Alt+Enter, 거절은 Alt+Shift+Backspace를 쓴다. 대화를 옮긴 뒤의 포커스는 찾지 못했다. | [단축키](https://antigravity.google/docs/cheatsheet) |
| Orca | 열려 있는 대화 탭을 다시 누르면 입력창으로 옮긴다. 승인 카드가 뜨면 기본 답을 미리 선택한다. | [입력창](https://github.com/stablyai/orca/blob/main/src/renderer/src/components/native-chat/composer/focus/native-chat-composer-focus-intent.ts) · [승인](https://github.com/stablyai/orca/blob/main/src/renderer/src/components/native-chat/prompts/use-native-chat-prompt-card-focus.ts) |
| Paseo | 웹과 데스크톱에서 대화를 열면 입력창으로 옮긴다. | [소스](https://github.com/getpaseo/paseo/blob/main/packages/app/src/panels/agent-panel.tsx) |
| T3 Code | 대화를 열면 입력창으로 옮긴다. 목록에서 이름을 고치는 중이면 옮기지 않는다. | [소스](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/chat/useFocusComposerOnThreadOpen.ts) |

확인하지 못함: Claude Code

**비교하면** — 대화를 열 때 입력창으로 옮기는 제안은 Paseo, T3 Code와 같다. 승인 방식은 제품마다 다르며 위의 결정을 그대로 둔다.

<a id="u12"></a>
## U12. Ctrl+1~9의 이름과 동작

- **지금** — 단축키 설정에는 '대화 1~9 바로 열기'라고 나오지만 현재 대화의 메인과 워커만 바꾼다. 워커가 없는 대화에서는 아무 일도 하지 않는다.
- **제안** — 목록 순서대로 대화를 열게 바꾼다. 바꾸지 않으면 이름을 실제 동작에 맞춘다.

**다른 제품**

| 제품 | 방식 | 근거 |
|---|---|---|
| Codex | 대화 1~9를 연다. 최근 대화 1~6은 Ctrl+Alt를 쓴다. | [단축키](https://learn.chatgpt.com/docs/reference/commands) |
| Antigravity | 사이드바의 대화를 연다. Ctrl을 누르고 있으면 번호를 보여 준다. | [변경 기록](https://antigravity.google/docs/changelog) |
| Orca | 작업 공간을 연다. | [소스](https://github.com/stablyai/orca/blob/main/src/shared/keybindings/definitions-core-1.ts) |
| Paseo | 작업 공간을 연다. 누르고 있으면 번호를 보여 준다. | [소스](https://github.com/getpaseo/paseo/blob/main/packages/app/src/core-actions/internal/bindings.ts) |
| T3 Code | 목록 순서대로 대화를 연다. 누르고 있으면 번호를 보여 준다. | [문서](https://github.com/pingdotgg/t3code/blob/main/docs/user/keybindings.md) |

확인하지 못함: Claude Code

**비교하면** — 다섯 제품 모두 목록에 있는 대화나 작업 공간을 연다. 이름만 고치기보다 목록 순서대로 대화를 열게 바꾸는 쪽을 권한다.

<a id="u13"></a>
## U13. 화면 읽기 프로그램

- **지금** — 새 답변이 끝나거나 승인 요청이 도착한 것을 알리는 영역을 대화 화면에서 찾지 못했다. 잠깐 뜨는 안내와 일부 도구 화면에는 있다.
- **작은 버튼** — 탭 닫기는 22×22, 상태 표시줄 버튼은 높이 20px이다.
- **확인 필요** — 실제 화면 읽기 프로그램으로는 써 보지 않았다.

**다른 제품**

| 제품 | 방식 | 근거 |
|---|---|---|
| Antigravity | 진행 상황, 새 답변, 취소와 실패, 대기 메시지를 읽어 준다. 설정에 화면 읽기 모드가 있다. | [변경 기록](https://antigravity.google/docs/changelog) |
| Orca | 진행 상황과 입력 대기를 읽어 준다. 보내지 못한 메시지는 바로 알린다. | [소스](https://github.com/stablyai/orca/blob/main/src/renderer/src/components/native-chat/messages/rows/NativeChatUserMessageRow.tsx) |
| T3 Code | 열린 대화의 진행 상황을 읽어 준다. 다른 대화의 승인 요청, 질문, 완료도 제목과 함께 알린다. | [열린 대화](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/chat/ThreadActivityAnnouncer.tsx) · [다른 대화](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/backgroundThreadAnnouncement.ts) |

확인하지 못함: Claude Code, Codex, Paseo

**비교하면** — 알릴 내용은 T3 Code를 기준으로 삼을 만하다.

## 유지할 것

- 목록에서 승인 대기, 실패, 실행 중을 구분하고 확인할 대화의 수를 보여 준다.
- 실행 중 전송 방식을 글자로 보여 주고, 대기 메시지의 순서 변경과 초안 복귀를 지원한다.
- 변경 검토에서 여러 의견을 모아 한 번에 보낸다.

## 확인하지 못한 것

Mac, 터치, 실제 에이전트 연결 상태의 오류 문구, 연결한 컴퓨터가 끊긴 흐름은 확인하지 않았다. 정도는 흐름이 끊기는 정도로 판단했으며 사용자 관찰 결과가 아니다.

<a id="compare"></a>
## 다른 제품을 확인한 범위

여섯 제품은 Claude Code 데스크톱, Codex, Antigravity, Orca, Paseo, T3 Code다. 2026-12-23에 공식 문서, 변경 기록, 공개 소스로만 비교했고 직접 실행하지 않았다.

- 근거가 **소스**인 내용은 개발 중인 main 브랜치에서 읽었다. 아직 배포되지 않았을 수 있다.
- **확인하지 못함**은 읽은 자료에 없다는 뜻이다. 기능이 없다는 뜻이 아니다. 소스가 공개되지 않은 Claude Code, Codex, Antigravity에서는 특히 그렇다.
- Orca, Paseo, T3 Code의 소스는 관련 파일만 찾아 읽었다.
