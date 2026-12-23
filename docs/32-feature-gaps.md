# 32. 기능 설계 문제

2026-12-23 · 디자인 2차 1~7단계를 적용한 소스 기준 · [요구사항](02-requirements.md)

화면을 다듬어서는 풀리지 않고 **동작이나 정책을 먼저 정해야 하는 문제**를 모았다. 화면 시안은 규칙을 정한 뒤에 만든다. 이미 합의한 요구사항이 있으면 함께 적었다. 아직 구현한 것은 없다.

항목마다 다른 ADE의 방식을 함께 적었다. 조사 방법과 한계는 [다른 제품을 확인한 범위](#compare)에 있다.

| 번호 | 문제 | 기존 결정 | 규모 |
|---|---|---|---|
| [F1](#f1) | 같은 저장소에서 두 번째 대화의 첫 메시지가 거절된다 | 대기열은 구현됨, 이 경로만 빠짐 | 작음 |
| [F2](#f2) | 실패한 요청을 다시 시도할 수 없다 | REQ-024 합의, 일부만 구현 | 보통 |
| [F3](#f3) | 대화별 작업 폴더가 없다 | REQ-018 제안 | 큼 |
| [F4](#f4) | 실제 대화에서 @ 참조가 동작하지 않는다 | REQ-060 합의, 미구현 | 보통~큼 |
| [F5](#f5) | 검토 뒤 커밋과 푸시로 이어지지 않는다 | 에이전트에 맡기기로 합의, 쓰기 UI는 미정 | 보통 |
| [F6](#f6) | 에이전트의 변경을 되돌릴 수 없다 | 제공하지 않기로 함 | 큼 |
| [F7](#f7) | 보낸 메시지를 고쳐 다시 보낼 수 없다 | 없음 | 작음 |
| [F8](#f8) | 승인을 매번 한 건씩만 할 수 있다 | 요청 하나에만 적용하기로 함 | 보통 |
| [F9](#f9) | 한도가 풀린 뒤 자동으로 이어 가지 않는다 | REQ-050은 인계만 다룸 | 보통 |
| [F10](#f10) | 대화 안에서 찾기와 외부 편집기로 열기가 없다 | REQ-058은 통합 검색만 다룸 | 작음 |

규모는 걸리는 코드 범위로 어림한 것이며 작업 시간이 아니다.

<a id="f1"></a>
## F1. 두 번째 대화의 첫 메시지

- **지금** — 이미 대기열에 있는 메시지는 다른 대화가 같은 폴더를 다 쓸 때까지 기다렸다가 실행된다. 동시 실행 6개가 찼을 때도 같다. 그런데 대기열이 빈 대화에서 보낸 첫 메시지는 [바로 실행하려다](../prototype/live-queue.js) 폴더가 사용 중이면 거절되고 초안에 남는다.
- **기존 결정** — [05](05-agent.md)는 리소스가 겹치면 끝난 뒤 다시 확인하도록 정했다. 첫 메시지만 이 규칙에서 빠져 있다.
- **제안** — 첫 메시지도 대기열에 넣는다. 새 정책이 아니라 기존 규칙을 맞추는 일이다.
- **정할 것** — 여러 레포를 쓰는 대화는 작업을 나누는 계획 단계가 폴더 확인보다 먼저 실행된다. 이때 언제 기다리게 할지 정한다. 앞 대화가 실패로 끝났을 때 실행할지도 정한다. REQ-024의 '독립적인 요청은 계속 진행'을 따르면 실행한다.

**다른 제품**

| 제품 | 방식 | 근거 |
|---|---|---|
| Claude Code | 대화를 동시에 실행할 수 있다. 워크트리는 기본으로 꺼져 있고 이때 프로젝트 폴더에서 바로 작업한다. 같은 폴더의 동시 실행을 막거나 경고한다는 내용은 찾지 못했다. | [문서](https://code.claude.com/docs/en/desktop) |
| Codex | 서로 방해하지 않으려면 워크트리를 쓰라고 안내한다. 같은 폴더에서 겹칠 때의 동작은 찾지 못했다. | [문서](https://learn.chatgpt.com/docs/environments/git-worktrees) |
| Antigravity | 로컬 모드를 고르면 여러 에이전트가 같은 폴더에서 함께 작업한다고 안내한다. | [문서](https://antigravity.google/docs/projects) |
| Orca | 작업마다 워크트리를 만들어 겹치지 않게 한다. | [문서](https://orca.dev/docs/model/worktrees) |
| Paseo | 같은 폴더에서 두 번째 에이전트를 열어 검토를 맡기는 방법을 안내한다. | [문서](https://paseo.sh/docs/workspaces) |
| T3 Code | 같은 폴더를 함께 쓸 수 있다. 한 대화가 실행 중이면 브랜치 바꾸기만 막는다. | [문서](https://github.com/pingdotgg/t3code/blob/main/docs/user/thread-sidebar.md) |

**비교하면** — 같은 폴더라는 이유로 전송을 거절하거나 기다리게 하는 제품은 찾지 못했다. 겹침은 워크트리로 피하거나 사용자가 감수한다. 첫 메시지를 대기열에 넣어도 Skiff는 여전히 한 번에 한 대화만 실행한다. 이 차이를 없애려면 F3이 필요하다.

<a id="f2"></a>
## F2. 실패한 요청 다시 시도

- **지금** — 실패하면 사용자가 메시지를 복사해 다시 보내야 한다. 자동 재시도는 워커의 공급자 프로세스가 시작되지 않았을 때만 동작한다. 기본 3회다.
- **기존 결정** — REQ-024는 작업별 자동 재시도를 기본 3회로 합의했다. 외부 명령의 성공 여부가 불확실한 작업은 자동으로 반복하지 않는다. 직접 다시 시도하는 버튼은 정하지 않았다.
- **정할 것**
  - 직접 다시 시도할 때 같은 메시지를 다시 보낼지, 이어서 하라고 보낼지. 앞 실행에서 이미 바뀐 파일과 끝난 명령이 있을 수 있다.
  - 첨부, 모델, 실행 모드를 처음 보낼 때의 값으로 할지 지금 값으로 할지.
  - 메인 대화에도 자동 재시도를 적용할지. 구독 한도를 쓰므로 기본값이 중요하다.

**다른 제품**

| 제품 | 방식 | 근거 |
|---|---|---|
| Claude Code | 일시 오류는 최대 10번까지 간격을 늘려 가며 자동으로 다시 시도한다. | [문서](https://code.claude.com/docs/en/errors) |
| Antigravity | 모델이 혼잡하거나 연결이 불안하면 자동으로 다시 시도하고 남은 시간을 보여 준다. 실패 카드의 다시 시도는 "Continue" 메시지를 추가하지 않고 작업을 이어 간다. | [문제 해결](https://antigravity.google/docs/troubleshooting) · [변경 기록](https://antigravity.google/docs/changelog) |
| Orca | 전달되지 않은 것이 확인된 메시지에만 다시 시도를 준다. 확인할 수 없으면 확인되지 않음으로 남긴다. 실행 중에 끼워 넣은 메시지는 다시 보내지 않는다. | [문서](https://orca.dev/docs/agents/native-chat) |
| T3 Code | 공급자가 지원하면 새 메시지 없이 이어 간다. | [문서](https://github.com/pingdotgg/t3code/blob/main/docs/user/composer.md) |

확인하지 못함: Codex, Paseo

**비교하면** — 전달되지 않은 메시지는 다시 보내고, 실행하다 멈춘 작업은 이어 간다. 두 경우를 나누는 방식을 권한다. 첨부와 모델을 어느 때의 값으로 쓰는지는 어느 문서에도 없었다.

<a id="f3"></a>
## F3. 대화별 작업 폴더

- **지금** — 워커는 별도 워크트리를 쓸 수 있지만 메인 대화는 프로젝트 폴더를 함께 쓴다. 그래서 같은 저장소에서는 한 번에 한 대화만 실행된다.
- **기존 결정** — [REQ-018](05-agent.md)이 최상위 대화별 워크트리를 기본안으로 제안했다. 아직 합의 전이다.
- **정할 것** — 기본값을 지금 폴더로 할지 새 워크트리로 할지. 미커밋 변경을 가져갈지. 시작 브랜치와 브랜치 이름, 저장 위치. `.env`처럼 Git에 없는 파일의 처리. 대화를 보관하거나 삭제할 때 워크트리를 남길지.

**다른 제품**

| 제품 | 방식 | 근거 |
|---|---|---|
| Claude Code | 시작할 때 워크트리를 켠다. 기본은 꺼짐이다. 보관할 때 남은 변경이 있으면 묻는 경우가 있다. 남겨 둔 워크트리는 약 30일 뒤 지운다. | [문서](https://code.claude.com/docs/en/desktop) |
| Codex | 입력창 아래에서 워크트리와 시작 브랜치를 고른다. 미커밋 변경을 가져갈 수 있다. 대화와 코드를 로컬과 워크트리 사이에서 옮길 수 있다. | [문서](https://learn.chatgpt.com/docs/environments/git-worktrees) |
| Antigravity | 로컬과 새 워크트리 중에서 고른다. | [문서](https://antigravity.google/docs/projects) |
| Orca | 작업마다 워크트리를 만든다. Git에서 제외한 폴더를 함께 쓰게 하는 설정이 있다. | [문서](https://orca.dev/docs/model/worktrees) |
| Paseo | 프로젝트 폴더, 새 워크트리, 기존 워크트리 중에서 고른다. 직접 만든 워크트리만 지운다. | [작업 공간](https://paseo.sh/docs/workspaces) · [워크트리](https://paseo.sh/docs/worktrees) |
| T3 Code | 대화를 시작할 때 새 워크트리를 고를 수 있다. | [문서](https://github.com/pingdotgg/t3code/blob/main/docs/user/thread-sidebar.md) |

**비교하면** — Orca만 항상 만들고 나머지는 고르게 한다. Claude Code, Codex, Orca, Paseo는 `.worktreeinclude`로 `.env` 같은 파일을 새 워크트리에 복사한다.

<a id="f4"></a>
## F4. 실제 대화의 @ 참조

- **지금** — 예시 대화에서만 목록이 뜬다. 실제 에이전트 대화에서는 + 메뉴나 파일 탭으로 첨부한다.
- **기존 결정** — [REQ-060](09-ui-ux.md)은 아홉 가지 대상을 고를 수 있게 하고, 참조만으로 권한이 생기지 않게 하기로 합의했다.
- **정할 것** — 어떤 대상부터 할지. 파일과 폴더, 지난 대화를 먼저 권한다. 경로만 넣을지 내용까지 보낼지, 보호 경로를 목록에 보일지도 정한다.

**다른 제품**

| 제품 | 방식 | 근거 |
|---|---|---|
| Claude Code | 파일. | [문서](https://code.claude.com/docs/en/desktop) |
| Codex | 작업 폴더의 파일. 명령줄 문서 기준이다. | [문서](https://learn.chatgpt.com/docs/prompting) |
| Antigravity | 파일, 폴더, 규칙, 지난 대화. 파일은 경로만, 대화는 제목과 ID만 넣고 에이전트가 필요할 때 읽는다. 규칙은 전문을 넣는다. | [문서](https://antigravity.google/docs/at-mentions) |
| Orca | 파일과 폴더. 에이전트가 읽을 경로로 넣는다. | [문서](https://orca.dev/docs/agents/native-chat) |
| Paseo | 파일과 폴더. | [소스](https://github.com/getpaseo/paseo/blob/main/packages/app/src/hooks/use-agent-autocomplete.ts) |
| T3 Code | 다른 대화, 프로젝트, 모델. 파일도 되는지는 문서에서 찾지 못했다. 대화는 참조만 넣고 에이전트가 필요할 때 읽는다. | [문서](https://github.com/pingdotgg/t3code/blob/main/docs/user/composer.md) |

**비교하면** — T3 Code를 뺀 다섯 제품에서 파일 참조를 확인했다. 넣는 방식을 확인한 Antigravity, Orca, T3 Code는 본문 대신 경로나 참조를 넣는다. Skiff도 파일과 폴더부터, 경로만 넣는 방식을 권한다.

<a id="f5"></a>
## F5. 검토 뒤 커밋과 푸시

[F5·F6 확정안](41-review-recovery.md)이 아래 F5·F6 조사 당시의 미정 사항과 이전 정책을 대체한다.

- **지금** — 변경 검토는 의견을 보내는 데서 끝난다. Git 화면은 조회만 한다.
- **기존 결정** — [08](08-workspace-tools.md)에서 일반적인 Git 작업은 에이전트에 맡기기로 합의했다. [02](02-requirements.md)는 Git 쓰기 UI를 미정으로 둔다. 최종 병합은 REQ-020~022를 따른다.
- **선택지**
  - 가. 커밋 요청을 입력창에 채워 주고 에이전트가 실행한다. 기존 합의를 지킨다. 이쪽을 권한다.
  - 나. 앱이 직접 커밋하고 푸시한다. 권한, 훅 실패, 인증, 원격 컴퓨터의 처리를 새로 정해야 한다.

**다른 제품**

| 제품 | 방식 | 근거 |
|---|---|---|
| Claude Code | PR을 만든 뒤 CI 상태를 보여 준다. 실패를 고치게 하거나 조건이 맞으면 병합하게 할 수 있다. | [문서](https://code.claude.com/docs/en/desktop) |
| Codex | 앱의 검토 화면에서 스테이징, 커밋, 푸시를 한다. | [문서](https://learn.chatgpt.com/docs/code-review?surface=app) |
| Antigravity | 앱에서 스테이징, 커밋, 푸시를 한다. 메시지를 비우면 에이전트가 쓴다. 강제 푸시는 하지 않고, 푸시할 수 없으면 이유를 보여 준다. | [문서](https://antigravity.google/docs/review-changes) |
| Orca | 앱에서 커밋, 푸시, PR을 처리한다. 훅이 실패하면 출력을 보여 주고 에이전트에 수정을 맡길 수 있다. | [문서](https://orca.dev/docs/review/commit-push) |
| Paseo | 앱에 커밋 버튼이 있다. | [소스](https://github.com/getpaseo/paseo/blob/main/packages/app/src/i18n/resources/en.ts) |
| T3 Code | 앱에서 커밋, 푸시, PR을 처리한다. 이 버튼은 기본으로 숨겨져 있다. | [문서](https://github.com/pingdotgg/t3code/blob/main/docs/user/source-control.md) |

**비교하면** — Claude Code를 뺀 다섯 제품은 앱에 커밋 버튼이 있다. Claude Code에서는 직접 커밋하는 버튼을 확인하지 못했다. 선택지 가는 기존 합의를 지키지만 다른 제품과는 다르다. 나를 고르면 Orca의 훅 실패 처리와 Antigravity의 푸시 제한을 참고한다.

<a id="f6"></a>
## F6. 변경 되돌리기

- **지금** — 되돌리는 기능이 없다. 실행 직전 상태를 저장하지만 변경 검토의 비교에만 쓴다. 보호 대상은 저장하지 않는다.
- **기존 결정** — [13](13-permissions.md)은 되돌리기를 제공하지 않는다고 정했다. 넣으려면 이 결정을 바꿔야 한다.
- **정할 것** — 파일 단위로 할지 답변 단위로 할지. 그 뒤에 사용자가 고친 내용과 겹치면 어떻게 할지. 저장하지 않은 보호 파일을 어떻게 알릴지. 명령이 바꾼 DB나 외부 상태는 되돌릴 수 없다는 점도 알려야 한다.

**다른 제품**

| 제품 | 방식 | 근거 |
|---|---|---|
| Claude Code | `/rewind`로 대화와 코드를 되돌린다. 명령줄 문서이며 데스크톱 앱에서 되는지는 확인하지 못했다. | [문서](https://code.claude.com/docs/en/checkpointing) |
| Codex | 전체, 파일, 변경 덩어리 단위로 되돌린다. | [문서](https://learn.chatgpt.com/docs/code-review?surface=app) |
| Antigravity | 파일 단위로 버린다. 확인을 묻지 않고 바로 적용한다. 대화를 되돌릴 때 파일은 그대로 둘 수도 있다. | [검토](https://antigravity.google/docs/review-changes) · [변경 기록](https://antigravity.google/docs/changelog) |
| Orca | 보낸 메시지로 되감으면서 파일도 되돌릴 수 있다. 사용자가 고친 내용도 함께 돌아간다. 에이전트가 쉬고 있을 때만 된다. | [문서](https://orca.dev/docs/agents/native-chat) |
| Paseo | 대화, 파일, 둘 다 중에서 고른다. 파일 하나의 변경도 확인한 뒤 버릴 수 있다. | [소스](https://github.com/getpaseo/paseo/blob/main/packages/app/src/i18n/resources/en.ts) |
| T3 Code | 파일은 다른 대화가 함께 쓰지 않는 워크트리에서만 되돌린다. 사용자가 고친 내용도 함께 돌아간다. 외부에 끼친 영향은 되돌리지 못한다고 알린다. | [문서](https://github.com/pingdotgg/t3code/blob/main/docs/user/composer.md) |

**비교하면** — 모두 되돌리는 방법이 있다. T3 Code의 조건을 따르면 F3이 먼저 필요하다. 폴더를 함께 쓰면 다른 대화의 변경까지 되돌릴 수 있기 때문이다.

<a id="f7"></a>
## F7. 고쳐서 다시 보내기

- **지금** — 보낸 메시지는 복사만 할 수 있다.
- **정할 것** — 내용을 입력창에 옮겨 새 메시지로 보낼지, 그 지점부터 대화를 새로 갈라 낼지. 갈라 내려면 공급자 세션과 파일 상태를 함께 다뤄야 한다. 앞의 방식을 먼저 권한다.

**다른 제품**

| 제품 | 방식 | 근거 |
|---|---|---|
| Claude Code | `/rewind`로 되돌리면 원래 메시지가 입력창으로 돌아온다. 명령줄 문서 기준이다. | [문서](https://code.claude.com/docs/en/checkpointing) |
| Codex | `/fork`로 대화를 갈라 낸다. 보낸 메시지를 고치는 방법은 찾지 못했다. | [문서](https://learn.chatgpt.com/docs/reference/slash-commands) |
| Antigravity | 원하는 지점까지 복사해 새 대화로 갈라 낸다. | [문서](https://antigravity.google/docs/fork) |
| Orca | 메시지로 되감으면 내용이 입력창으로 돌아온다. 빈 입력창에서 위쪽 방향키로 앞서 보낸 메시지를 불러온다. | [문서](https://orca.dev/docs/agents/native-chat) |
| Paseo | 되감은 뒤 입력창이 비어 있을 때만 내용을 옮긴다. | [소스](https://github.com/getpaseo/paseo/blob/main/packages/app/src/components/rewind/composer-restore.tsx) |
| T3 Code | 고른 메시지 앞까지 되감고 내용을 입력창으로 옮긴다. 뒤의 메시지는 지워진다. 위쪽 방향키로도 불러온다. | [문서](https://github.com/pingdotgg/t3code/blob/main/docs/user/composer.md) |

**비교하면** — 새 메시지로 덧붙이기보다 대화를 되감는 방식이 많다. 먼저 권한 방식은 더 단순한 첫 단계다. 위쪽 방향키로 불러오는 것이 여기에 가깝고, 되감기는 공급자 지원을 확인한 뒤 정한다.

<a id="f8"></a>
## F8. 반복 승인

[F8 확정안](42-approval-flow.md)에서 아래 논의를 마무리했다. 이 절은 조사 당시 기록이다.

- **지금** — 승인은 한 건씩만 한다. 추가 권한 요청은 이번 실행이 끝날 때까지 유지된다.
- **기존 결정** — [13](13-permissions.md)은 승인을 그 요청 하나에만 적용하고 세션 전체 허용을 제공하지 않기로 했다. 넣으려면 이 결정을 바꿔야 한다.
- **정할 것** — 같은 명령을 이 대화에서 계속 허용하는 선택을 둘지. 두려면 범위, 만료, 취소 방법, 워커에도 적용할지를 먼저 정한다. 권한을 넓히는 변경이므로 사용자 결정 없이 진행하지 않는다.

**다른 제품**

| 제품 | 방식 | 근거 |
|---|---|---|
| Claude Code | 명령은 저장소와 명령별로 계속 허용할 수 있다. 파일 수정은 세션이 끝날 때까지다. 허용할 내용을 모두 보여 줄 수 없으면 한 번만 허용하게 한다. 명령줄 문서 기준이다. | [문서](https://code.claude.com/docs/en/permissions) |
| Antigravity | 한 번, 이 대화 동안, 항상 중에서 고른다. | [문서](https://antigravity.google/docs/permissions) |
| Orca | 워커의 요청은 이번 세션 동안 허용할 수 있다. | [소스](https://github.com/stablyai/orca/blob/main/src/main/runtime/orchestration/workers/turn-stops/worker-approval-text.ts) |
| Paseo | 기본은 허용과 거절이다. 공급자가 선택지를 더할 수 있다. | [소스](https://github.com/getpaseo/paseo/blob/main/packages/app/src/i18n/resources/en.ts) |
| T3 Code | 이번 세션 동안 항상 허용할 수 있다. Codex가 T3 Code 자체 도구를 쓸 때는 프로젝트 단위로도 허용한다. | [화면](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/chat/ComposerPendingApprovalActions.tsx) · [문서](https://github.com/pingdotgg/t3code/blob/main/docs/user/permission-modes.md) |

확인하지 못함: Codex

**비교하면** — 대화나 세션 동안 허용하는 선택은 흔하다. 넣는다면 Claude Code처럼 허용할 내용을 모두 보여 줄 수 있을 때만 주는 조건을 권한다. 기존 결정을 바꾸는 일이라는 점은 그대로다.

<a id="f9"></a>
## F9. 한도가 풀린 뒤 이어 가기

- **지금** — 다른 에이전트로 넘기는 버튼만 있다.
- **정할 것** — 초기화 시각에 자동으로 이어 갈지. 앱이나 컴퓨터가 꺼져 있던 경우와 직접 코딩에 남길 한도도 함께 정한다. [17](17-agent-connections.md)의 인계 정책과 맞춘다.

**다른 제품**

| 제품 | 방식 | 근거 |
|---|---|---|
| Claude Code | 초기화 시각을 알린다. | [문서](https://code.claude.com/docs/en/errors) |
| Codex | 사용량 화면과 추가 크레딧을 안내한다. | [문서](https://learn.chatgpt.com/docs/pricing) |
| Antigravity | 일시 오류와 구분해 한도 메시지를 따로 보여 준다. 자동으로 이어 가는지는 찾지 못했다. | [문서](https://antigravity.google/docs/troubleshooting) |
| Orca | 초기화 시각을 알면 Claude와 Codex 대화를 자동으로 이어 간다. 기본으로 켜져 있고 끌 수 있다. | [문서](https://orca.dev/docs/agents/native-chat) |
| T3 Code | 초기화 시각에 이어 가기나 그때까지 미루기를 고른다. 거절되면 2분, 5분, 15분 뒤에 다시 시도하며 취소할 수 있다. | [문서](https://github.com/pingdotgg/t3code/blob/main/docs/user/thread-sidebar.md) |

확인하지 못함: Paseo

**비교하면** — 자동으로 켜 두는 Orca와 사용자가 고르는 T3 Code로 나뉜다. 구독 한도를 쓰는 일이므로 사용자가 고르는 방식을 권한다.

<a id="f10"></a>
## F10. 찾기와 외부 편집기

[REQ-064 · F10 확정안](43-search-editors.md)에서 현재 대화 찾기 막대, 통합 검색 확장, F4 출처와 외부 편집기 연결을 정했다. 아래는 초기 비교 자료다.

**다른 제품**

| 제품 | 방식 | 근거 |
|---|---|---|
| Claude Code | 파일과 대화 폴더를 설치된 편집기나 파일 관리자로 연다. 대화 안에서 찾기는 단축키 목록에 없다. | [문서](https://code.claude.com/docs/en/desktop) |
| Codex | Ctrl+F로 대화 안에서 찾는다. | [단축키](https://learn.chatgpt.com/docs/reference/commands) |
| Antigravity | Ctrl+F로 대화나 파일 안에서 찾는다. | [문서](https://antigravity.google/docs/search) |
| Orca | Ctrl+F로 저장된 대화 전체에서 찾는다. 워크트리를 외부 프로그램으로 연다. | [대화](https://orca.dev/docs/agents/native-chat) · [설정](https://orca.dev/docs/settings) |
| Paseo | Ctrl+F로 대화 전체에서 찾는다. 편집기로 열 수 있다. | [변경 기록](https://github.com/getpaseo/paseo/blob/main/CHANGELOG.md) |
| T3 Code | Ctrl+F로 대화의 모든 메시지와 계획에서 찾는다. | [문서](https://github.com/pingdotgg/t3code/blob/main/docs/user/keybindings.md) |

**비교하면** — 다섯 제품이 Ctrl+F로 대화 안에서 찾는다. 단축키는 Ctrl+F를 쓰고, 화면에 보이는 부분만이 아니라 대화 전체에서 찾는 것을 권한다. 외부 편집기로 여는 기능은 Claude Code, Orca, Paseo에서 확인했다.

## 권하는 순서

1. **F1** — 기존 규칙에 맞추는 작은 수정이다. U2의 상당 부분도 함께 풀린다.
2. **F2, F7** — 실패한 뒤 이어서 일하는 방법이다. 두 기능의 규칙을 함께 정한다.
3. **F4** — 합의했지만 구현하지 않은 기능이다.
4. **F3** — 병렬 작업의 핵심이고 F6에도 필요하다. 데몬, 보관, 삭제와 얽혀 있어 설계 문서를 먼저 쓴다.
5. **F5, F6, F8, F9, F10** — 필요성을 확인한 뒤 진행한다.

<a id="compare"></a>
## 다른 제품을 확인한 범위

여섯 제품은 Claude Code 데스크톱, Codex, Antigravity, Orca, Paseo, T3 Code다. 2026-12-23에 공식 문서, 변경 기록, 공개 소스로만 비교했고 직접 실행하지 않았다.

- 근거가 **소스**인 내용은 개발 중인 main 브랜치에서 읽었다. 아직 배포되지 않았을 수 있다.
- **확인하지 못함**은 읽은 자료에 없다는 뜻이다. 기능이 없다는 뜻이 아니다. 소스가 공개되지 않은 Claude Code, Codex, Antigravity에서는 특히 그렇다.
- Orca, Paseo, T3 Code의 소스는 관련 파일만 찾아 읽었다.
