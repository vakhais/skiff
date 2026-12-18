# Skiff 인수인계

기본 브랜치 `main` · C1 데스크톱 UI · Codex 구독 연결 · 로컬 파일별 승인

## 다른 에이전트에서 이어가기

[Claude Code](../CLAUDE.md)와 [Antigravity / Gemini](../GEMINI.md)에서 같은 저장소를 연다. 시작 지침이 자동으로 로드되지 않으면 다음 요청을 전달한다.

> AGENTS.md와 docs/HANDOFF.md를 읽고 Git 상태를 확인해 줘. 로컬 프로젝트 등록부터 파일별 승인까지 현재 흐름을 먼저 확인하고, 다음 작업을 시작하기 전에 실제 연결과 예시 동작의 경계를 알려 줘.

Skiff 안에서 실연결된 공급자는 Codex(App Server), Claude Code(공식 Agent SDK 연결 파일), Antigravity(`agy acp`) 셋이다(2026-12-18). 각 CLI의 설치·로그인과 tools 폴더 준비는 [연결 문서](17-agent-connections.md)에 있다. 다른 PC에서는 설정 › 에이전트에서 로그인 상태를 먼저 확인한다. Git으로 프로젝트 등록 정보, CLI 로그인, 대화 세션, 대기 중인 제안을 옮기지 않는다.

### 다음 작업 순서

1. ~~Windows 메인 창에서 임시 프로젝트 등록, 한글 파일, 취소·다른 루트 파일 선택·재시작 후 복원·등록 해제~~ 2026-12-18 확인(파일 선택 창의 한글 파일 고르기는 미검증).
2. ~~로컬 프로젝트 트리 탐색~~ 2026-12-18 완료(아래 기록). Windows 실기기 트리 펼치기·선택·전송도 2026-12-18 확인.
3. ~~수정 요청 승인 흐름 회귀 테스트~~ 2026-12-18 완료.
4. [명령 실행과 파일 생성·삭제 설계](13-permissions.md#설계-제안--로컬-프로젝트의-명령-실행과-파일-생성삭제)의 단계 1(생성·삭제 제안)과 구현 순서 2(권한 단계 저장)는 2026-12-18 완료. 구현 순서 3(단계 2: Codex 승인 요청 연결)도 2026-12-18 완료. 에이전트 단계는 2026-12-18 다른 ADE처럼 승인 요청·편집 허용·대신 승인·전체 액세스(2~5)로 재구성했다([에이전트 단계](13-permissions.md#에이전트-단계-2026-12-18-구현)). 사용자 Codex 하네스는 다른 ADE처럼 그대로 쓰기로 했다. 질문 도구(계획 먼저)와 작업 기록 압축, 추가 권한 요청 연결, Windows 실기기 1·2차 확인(승인·거절·질문·중단·앱 종료 중 대기, 생성·삭제 승인과 휴지통 복원, 등록·해제)도 2026-12-18 완료. 다음은 단계 3~5의 실기기 확인, 답변 Markdown 렌더링, 에이전트 실행 뒤 파일 트리 새로 고침, 실행 후 파일 변경 요약이다. 다른 에이전트 연결은 [조사와 계획](17-agent-connections.md#에이전트-추가-연결-조사와-계획-2026-12-18)(공통 계층 → Claude Code(Agent SDK 보조 프로세스) → Antigravity(ACP))을 따른다.

### 변경 경로와 검증

- [프로젝트 UI](../prototype/projects.js) → [네이티브 선택과 저장](../src-tauri/src/project.rs)에서 local_projects, list_tree, select_sources, pick_sources, review_source를 처리한다.
- [대화와 전송](../prototype/codex.js) → [에이전트 공통 계층](../src-tauri/src/agent.rs)의 agent_chat·agent_answer·agent_cancel·agent_models·agent_providers·agent_auth·agent_login·agent_usage가 공급자를 고르고, [Codex 어댑터](../src-tauri/src/codex.rs)(App Server), [Claude 어댑터](../src-tauri/src/claude.rs)와 [Node 연결 파일](../src-tauri/src/claude-bridge.mjs)(Agent SDK), [Antigravity 어댑터](../src-tauri/src/antigravity.rs)(ACP)가 공급자별 프로토콜을 처리한다. 실연결 테스트는 `codex::live_*`, `claude::tests::live_claude`, `antigravity::tests::live_antigravity`, `agent::tests::live_usage`(모두 `--ignored`, 임시 폴더)다. [IPC 등록](../src-tauri/src/main.rs)과 [스크립트 순서](../prototype/index.html)도 함께 확인한다.
- 기본 검증은 아래 순서로 실행한다. Cargo는 Rust 도구가 PATH에 있는 셸에서 실행한다. Windows 빌드 준비는 [데스크톱 가이드](../desktop-guide.md)를 참고한다.

~~~powershell
node prototype/bundle.cjs
node prototype/runs.test.cjs
cargo test --locked --manifest-path src-tauri/Cargo.toml
./desktop.ps1 -Test
~~~

실제 구독 검증은 별도다. 임시 파일의 읽기와 저장은 `cargo test --locked --manifest-path src-tauri/Cargo.toml project::tests::live_project -- --ignored`로 확인한다. 네이티브 대화 검증은 [연결 문서](17-agent-connections.md)를 따른다.

## 현재 상태

main에서 prototype/projects.js, codex.js와 src-tauri/src/project.rs, codex.rs에 [선택 파일 권한](13-permissions.md)을 연결했다. Windows 메인 창 탐색기에서 로컬 폴더 등록 → 파일 선택 → 읽기 전용 또는 수정 제안 → 변경 검토 → 파일별 승인 순으로 진행한다. 일반 승인함과 프로젝트 도구 탭은 여전히 예시다.

번들, runs.test.cjs, Windows desktop.ps1 -Test 기본 및 SKIFF_LIVE_TEST=1, -SideBySide 빌드와 별도 WebView 프로필 실행 통과. Rust에서 실제 구독으로 임시 한글 파일 읽기, 제안 후 원본 유지, 적용 후 41→42를 확인했다. 보호 경로와 원본 불일치 차단을 검사했다. Chrome 모의 IPC로 등록부터 승인, 980×720, 1366×820, 1440×900, 1920×1080, 2560×1440에서 권한 버튼 위치와 문서 폭 확인. Windows 선택창 직접 조작, 실제 사용자 저장소, 동시 쓰기 경쟁, 혼합 DPI는 미검증이다. 다음은 선택창 포함 통합 테스트 및 프로젝트 트리에서 파일 탐색 지원이다.

Tauri 2 Windows 메인 창에서 [Codex 구독 대화](17-agent-connections.md)를 별도 세션으로 지원한다. 브라우저, 일반 세션, 봇, 승인, Git과 SSH는 예시이며 SQL은 로컬 SQLite다. 프로젝트 파일 실행과 상주 데몬은 후속 작업이다.

| 작업 영역 | 시작할 파일 |
| --- | --- |
| 실행 상태와 이벤트 검사 | [runs.js](../prototype/runs.js) · [회귀 테스트](../prototype/runs.test.cjs) |
| 세션, 대기열, 저장 | `prototype/app.js`, `data.js`, `workspace.js` |
| 창 생성과 권한 | `src-tauri/src/main.rs`, `src-tauri/capabilities/desktop.json` |
| 창 사이 통신과 도킹 | `prototype/desktop.js`, `docking.js`, `inner.js` |
| 셸과 쿼리 탭 | `prototype/terminal.js`, `database.js`, `connections.js` |
| 빌드와 테스트 | `desktop.ps1`, `prototype/bundle.cjs`, `prototype/native-smoke.js` |

## V3 작업 상태

- [디자인 시스템](design/DESIGN_SYSTEM.md)과 [컴포넌트 지침](design/COMPONENT_GUIDELINES.md)을 먼저 확인한다. [실행 캡처](v3/README.md)와 [단계별 평가 이력](v3-history.md)은 별도로 관리한다.
- `prototype/style.css`에 풀-서피스 토큰, 전체 높이 38px 레일·238px 탐색기, 35px 단일 통합 헤더, 이벤트 타임라인·구문 강조 diff, C1 Command Dock 입력창, 1줄 하단 터미널 드로어, 반응형·네이티브 규칙을 반영했다. `data.js`는 기존 테마 인덱스(`0..10`)를 보존한 채 Slate/Titanium/Dusk/Copper/페이퍼의 풀-서피스 팔레트를 정의하고, `app.js`의 `paint()`가 모든 다크/라이트 및 커스텀 테마의 파생 표면 토큰을 계산한다. 기본 우측 도구 폭은 `clamp(326px, 22.64vw, 460px)`이며 사용자 조정 비율을 우선한다.
- `workspace.js`와 `bots.js`는 통합 헤더·대화 타임라인·Command Dock(상단 수신자·호스트·브랜치·전달 시점 바, 하단 원형 SVG 컨텍스트 게이지, 아이콘 전용 `↑` 전송 버튼)을 렌더링한다. 컨텍스트 게이지는 실제 `session.context` / `session.run.context` 데이터가 없으면 `미확인`으로 표시한다. `panels.js`와 `dialogs.js`는 승인 대기(범위 불일치 직접 승인 차단 포함), 확인할 작업, 5칸 diff 바, 하단 1줄 터미널 드로어를 담당한다. `desktop.js`·`docking.js`·`inner.js`의 네이티브 창·드래그·도킹·IPC 계약을 유지했다.

### 2026-12-18 · 사용량 표시와 한도 소진 인계 (연결 계획 4단계)

- 새 IPC `agent_usage`: Codex `account/rateLimits/read`, Claude Agent SDK `/usage` 데이터(연결 파일에 `{usage}` 요청 추가), `agy usage --json`을 공통 `{plan, windows:[{label, used, resetsAt}]}`로 바꾼다. 하단 상태 표시줄 왼쪽(Orca 방식)에 공급자별 5시간·주간 사용률과 남은 시간, 설정 › 에이전트에 '사용량 확인' 버튼과 기간별 상세. 앱 시작 때와 턴이 끝날 때 읽는다.
- 실행 중 한도 소진을 공급자별로 감지해 `limit` 이벤트와 공통 오류(`agent::LIMIT_REACHED`)를 보낸다. 멈춘 답변에 'X로 이어서' 버튼이 생기고, 누르면 같은 폴더의 새 대화 입력창에 원래 요청과 지금까지의 응답을 채운다(자동 전송 안 함). Codex 실패 시 공급자 오류 문구를 그대로 보여 주도록 바꿨다.
- 통과: `cargo test --locked`(37), 실연결 `agent::tests::live_usage`(세 CLI 모두 기간별 사용률 반환, 모델 턴 없음), `bundle`, `runs.test.cjs`, `./desktop.ps1 -Test`, 릴리스 빌드. 모의 화면: 사용량 행 표시, 모의 한도 소진 → 'Claude Code로 이어서' → 새 대화 입력창 채움, 콘솔 오류 없음.
- 미검증: 실제 한도 소진 응답(구독을 소진하지 않음 · 공급자 형식은 문서와 스키마 기준), Claude `/usage`는 SDK가 실험 기능으로 표시해 버전에 따라 '확인 불가'가 될 수 있음, 실제 창 확인.
- 남은 일: REQ-049 봇·루틴 배정과 REQ-050 자동 인계는 봇·루틴 실연결 후.

### 2026-12-18 · Antigravity 연결 (연결 계획 3단계)

- 새 `antigravity.rs`: `agy acp`용 ACP 클라이언트. 세션 시작·재개, 모드·모델 설정, 응답 조각, 컨텍스트, 권한 요청 → 승인 카드, `ask_question` 폼 → 질문 패널, 도구 완료 → 작업 기록. 공급자 목록에서 Antigravity가 연결됨이 됐다. 세부 사항은 [Antigravity 연결 준비](17-agent-connections.md#windows에서-antigravity-연결-준비).
- 단계 5는 agy에 전체 액세스 모드가 없어 Skiff가 요청마다 허용한다. 단계 2에서도 agy 자체 정책이 허용하는 폴더 안 편집은 묻지 않는다(실측).
- 통과: `cargo test --locked`(36, 새 `antigravity::tests` 2건), `bundle`, `runs.test.cjs`, `./desktop.ps1 -Test`, 릴리스 빌드. 실연결 `live_antigravity`(gemini-4-neon-low, 임시 폴더, 47초): 텍스트 대화와 세션·컨텍스트 이벤트, 변경 제안 JSON, 모델 목록, 단계 2 명령 거절(실행 안 됨), 단계 5 자동 허용 후 명령 완료, 계획 먼저 질문 답변과 계획 답변(파일 변경 없음).
- 미검증: 실제 창의 Antigravity 대화, 단계 3·4 실연결, 이전 대화 재개(`session/resume`), MCP 폼 질문, 중단 시 agy 프로세스 정리.

### 2026-12-18 · Claude Code 연결 (연결 계획 2단계)

- 사용자 결정: 인증은 사용자 CLI 자체 로그인을 그대로 쓴다(세 ADE와 같은 방식, Skiff는 인증 정보를 다루지 않음). 조건은 [Claude Code 연결 준비](17-agent-connections.md#windows에서-claude-code-연결-준비)에 적었다.
- 새 `claude-bridge.mjs`(공식 Agent SDK 0.3.352를 쓰는 Node 연결 파일)와 `claude.rs`(SDK 메시지·권한 요청 → Skiff 이벤트). 공급자 목록에서 Claude Code가 연결됨이 되고, 준비되지 않으면 이유(설치 안 됨·Node.js 필요·Agent SDK 설치 필요)를 보여 준다. 모델 id에 `[`·`]`를 허용(`sonnet[1m]`).
- 프런트엔드: 새 승인 종류 '도구 사용 승인'(웹 가져오기 등)과 작업 기록의 '도구' 줄. 공급자 목록의 비활성 이유를 네이티브가 준다.
- 이 PC: SDK를 tools 폴더에 `--omit=optional`로 설치했다. 이때 Codex Windows 실행 파일이 함께 빠져 별칭 패키지로 다시 설치했다(문서에 적음). 독립 실행 `claude` CLI는 로그인되어 있지 않다(`claude auth status` → loggedIn false).
- 통과: `cargo test --locked`(34, 새 `claude::tests` 3건), `bundle`, `runs.test.cjs`, `./desktop.ps1 -Test`, 릴리스 빌드. 연결 파일 단독 실행으로 모델 목록(default·sonnet·sonnet[1m]·haiku) 확인. 사용자가 CLI에 구독으로 로그인한 뒤 실연결 `live_claude` 통과(haiku, 임시 폴더, 31초): 텍스트 대화와 세션·컨텍스트 이벤트, 모델 목록, 단계 2 명령 승인 거절(실행 안 됨), 편집 승인 후 파일 생성, 단계 3 편집 자동 진행, 계획 먼저의 질문 패널과 계획 답변(파일 변경 없음). 로그인 전에는 로그인 안내 오류로 끝나는 것도 확인했다.
- 설정 › 에이전트 탭(다른 ADE처럼 설정에서 로그인): 공급자별 로그인 상태와 방식, '로그인'은 각 CLI의 로그인 명령을 별도 콘솔 창으로 연다(`agent_auth`, `agent_login`). Claude 미로그인 오류는 이 탭을 안내한다. 모의 화면에서 상태 표시와 로그인 후 상태 갱신을 확인했다.
- 미검증: 실제 창의 에이전트 탭과 Claude 대화, 단계 4(`auto`)와 5의 실연결, 중단 시 Claude 프로세스 정리.

### 2026-12-18 · 에이전트 공통 계층 (연결 계획 1단계)

- 새 `agent.rs`: 실행 소유(한 번에 한 턴), 요청별 응답 대기, 중단, 프로세스 종료(`Process`), 줄 단위 stdio 실행(`spawn_lines`), 경로·문자열 도우미, `Mode`, 공급자 목록. IPC는 `agent_providers`·`agent_chat`·`agent_models`·`agent_answer`·`agent_cancel`로 바꾸고 `provider`를 받는다. `codex.rs`에는 Codex App Server 프로토콜만 남았다.
- 공급자 목록: Codex(연결됨), Claude Code(`claude`), Antigravity(`agy`). 뒤의 둘은 PATH와 기본 설치 폴더에서 찾기만 하고 대화는 거부한다. 이어 받을 세션 ID는 128자 이하 영숫자·`-`·`_`로 넓혔다(공급자마다 형식이 다르다).
- 프런트엔드: 새 대화 메뉴가 공급자 목록을 보여 준다(준비되지 않은 공급자는 '설치됨 · 연결 전' 또는 '설치 안 됨'으로 비활성). 입력창 머리줄·자리표시자·질문 패널이 대화의 공급자 이름을 쓴다. 모델 선택은 대화별 `agentModel`과 공급자별 마지막 선택으로 저장한다(예전 `codexModel` 값도 읽는다). 기존 'Codex · 구독 연결' 안내 문단은 지웠다. 폴더 단위 문구(트리의 새 대화, 올림 대화상자, 자동 검토 설명)는 공급자 중립으로 바꿨다.
- 통과: `cargo test --locked`(31, 새 `agent::tests`), 실연결 `live_chat`·`live_agent_approvals_and_sandbox`, `bundle`, `runs.test.cjs`, `./desktop.ps1 -Test`, 릴리스 빌드. 모의 화면에서 새 대화 메뉴의 공급자 3개와 비활성 표시, Codex 새 대화 전송(`provider:"codex"`, 저장된 모델 전달), 모델 드롭다운, 콘솔 오류 없음.
- 미검증: 실제 창에서 새 대화 메뉴와 `agent_providers` 결과. 다음은 연결 계획 2단계(Claude Code, Agent SDK 보조 프로세스).

### 2026-12-18 · 에이전트 단계 재구성 (승인 요청 / 편집 허용 / 대신 승인 / 전체 액세스)

- 단계는 0 읽기 전용, 1 변경 제안, 2 승인 요청, 3 편집 허용, 4 대신 승인, 5 전체 액세스. `project.rs`의 `MAX_LEVEL` 5, `agent_root`가 요청의 `tier`(없으면 2)를 디스크 상한과 비교한다.
- `codex.rs`: `Mode::Agent`에 `tier`. 2·3은 `untrusted`, 4는 `on-request` + `approvalsReviewer: auto_review`, 5는 `danger-full-access` + `never`(Windows 샌드박스 확인 생략). 2·3·5는 검토자 `user`를 명시한다. 3은 폴더 안 보호 경로 밖의 평범한 파일 변경을 Skiff가 `accept`하고 '자동 승인'으로 기록한다. 4는 `item/autoApprovalReview/completed`를 `review` 이벤트로 넘긴다.
- 프런트엔드: 실행 모드 드롭다운과 권한 상한 목록이 6단계를 보여 준다(아이콘 Eye·PenLine·ShieldCheck·SquarePen·Bot·ShieldAlert). 작업 기록에 '자동 검토' 줄(대상, 승인·거절, 위험도, 사유)과 개수, 자동 승인된 파일 변경. 보낸 메시지 표시가 '에이전트 · 단계 이름'. 단계 5 올림 대화상자에 경고 한 줄. 드롭다운 항목의 '고르면 권한을 올립니다' 문구는 지웠다.
- 실측(`untrusted` + `auto_review`): 요청이 여전히 사용자에게 온다. 그래서 단계 4는 `on-request`다.
- 통과: `cargo test --locked`(29, 새 `tier_helpers`, 단계 게이트 확장), 실연결 `live_agent_tiers`(3: 파일 자동 승인·명령은 요청, 4: 네트워크 요청을 검토 에이전트가 승인·사용자 요청 없음, 5: 상위 폴더 쓰기 성공·요청 없음), `bundle`, `runs.test.cjs`, `./desktop.ps1 -Test`, 릴리스 빌드. 모의 화면에서 드롭다운 6단계, 4로 올림, 작업 기록의 자동 검토·자동 승인 줄, 단계 5 대화상자, 콘솔 오류 없음.
- 미검증: 실제 창에서 단계 3~5 실행, 검토 에이전트가 거절하는 경우의 실연결 표시, 키보드만으로 드롭다운 조작. 실행 후 파일 변경 요약과 턴 시간 상한은 아직 없다.

### 2026-12-18 · 컨텍스트 게이지와 모델 드롭다운

- 설계 문서의 Composer 하단 컨텍스트 링 게이지를 실제 Codex 입력창에 연결했다. `codex.rs`가 `thread/tokenUsage/updated`에서 `last.totalTokens`와 `modelContextWindow`를 `usage` 이벤트로 보내고, 대화의 `context`에 저장해 기존 `contextGauge`로 그린다(첫 응답 전 '미확인', 75% 이상 경고색). Codex 입력창의 게이지는 누르는 동작이 없다(데모 리소스 모달을 열지 않음).
- 모델은 팝업 대신 드롭다운이다. 새 명령 `codex_models`가 App Server의 `model/list`를 읽어 숨기지 않은 모델(이름·설명·기본 표시)을 주고, 고른 모델은 대화별로 저장해 `codex_chat`의 `model`로 보낸다(형식 검사 후 `thread/start`·`thread/resume`·계획 모드 설정에 사용). 새 대화는 마지막으로 고른 모델로 시작한다.
- 실측(0.179.0): 짧은 대화 뒤 11,173 / 258,400 토큰. 목록 9개, 기본은 gpt-6.3-astra. 기존 기본값 gpt-5.6-sol은 목록에서 숨김이라 '현재 대화의 모델'로 따로 보인다. 기본 모델은 gpt-5.6-sol로 유지하기로 했다(사용자 결정).
- 드롭다운에는 선택지만 둔다. 모델 드롭다운의 연결 안내와 실행 모드 드롭다운의 상한 줄은 지웠다(설명 문구를 넣지 않는다).
- 통과: `cargo test --locked`(28, 새 `model_list_keeps_visible_plain_ids`), 실연결 `live_chat`(사용량 이벤트, 모델 목록, 목록의 기본 모델로 답변), `bundle`, `runs.test.cjs`, `./desktop.ps1 -Test`, 모의 화면(1440·760px, 목록 로딩, 모델 선택과 전달, 77% 경고색, 콘솔 오류 없음).

### 2026-12-18 · 입력창 정리 (Orca처럼 단순하게)

- 입력창 아래 줄을 파일 선택(클립 아이콘), 실행 모드 드롭다운, 에이전트일 때 '계획 먼저', 모델 이름, 보내기로 줄였다. '파일 선택 · 탐색기 파일 트리에서…' 줄과 'Codex · 연결 정보' 버튼을 없앴다. 연결 정보는 모델 이름(gpt-5.6-sol)을 누르면 열린다.
- 실행 모드는 모달 대신 선택기 위에 붙는 드롭다운이다(@ 참조 목록과 같은 `#pop`, 화살표·Enter·Esc). 상한보다 높은 모드를 고르면 기존 단계 올림 대화상자를 거친다.
- 입력창 머리줄은 'Codex · 폴더'와 대화 상태만 둔다(권한·모델은 아래 줄에 있다). 에이전트 안내 문단은 드롭다운의 '실행 승인' 설명으로 옮겼다. 선택한 파일이 있을 때만 파일 줄을 보인다.
- 확인: 모의 화면 1440·760px에서 표시, 드롭다운 열기·Esc 닫기, 상한 올림 후 에이전트 표시, 콘솔 오류 없음. `bundle`, `runs.test.cjs`, `./desktop.ps1 -Test`, 릴리스 빌드 통과. 실제 창은 실행만 확인했다.

### 2026-12-18 · 실행 모드를 입력창 선택기로 이동

- 다른 ADE처럼 모드 선택을 입력창에 둔다. 입력창 아래 '실행 모드' 알약(읽기 전용·변경 제안·실행 승인, 기존 `cPill`과 선택 메뉴 재사용)이 '파일 선택 ⇄'와 '읽기 전용 ⇄' 두 전환 버튼을 대신한다. 변경 제안·실행 승인은 경고색이다.
- 프로젝트 단계는 상한으로 남는다. 상한보다 높은 모드를 고르면 기존 단계 올림 대화상자를 거치고, 올리면 그 모드가 선택된다. 프로젝트 검사기('권한 상한')에서는 낮추기만 한다. 낮추면 그보다 높은 모드도 내려간다.
- 고른 모드는 보낸 뒤에도 유지되고(이전에는 변경 제안이 보낸 뒤 읽기 전용으로 돌아감), 새 대화는 그 프로젝트에서 마지막으로 고른 모드로 시작한다. 앱 실행 동안만 기억한다. 서버 쪽 검증(Rust가 요청과 승인 때 디스크의 단계를 다시 확인)은 그대로다.
- 확인: 모의 화면(1440·820px, 메뉴, 상한 올림과 낮춤, 보낸 뒤 유지, 콘솔 오류 없음)과 Windows 실제 창(임시 샘플 등록 후 0→1 올림, 변경 제안 전송과 유지, 1→2 올림과 에이전트 표시). `node prototype/bundle.cjs`, `runs.test.cjs`, `./desktop.ps1 -Test`, 릴리스 빌드 통과. 임시 등록과 샘플은 지웠다.
- 미검증: 여러 대화를 오가며 모드가 대화별로 유지되는지(코드상 대화 ID 기준), 키보드만으로 메뉴 조작.

### 2026-12-18 · Windows 실기기 2차 확인

- 릴리스 빌드와 저장소 밖 임시 샘플(한글 파일명 포함)로 확인했다. 폴더 선택 창 취소, 폴더 등록, 트리 펼치기와 한글 파일 표시, 트리에서 파일 선택과 전송, 다른 폴더 파일 선택 차단('등록 폴더 밖의 파일입니다'), 단계 1 새 파일·삭제 제안의 검토와 승인(디스크 반영), 휴지통에서 원래 위치로 복원, 단계 2 승인 대기 중 창 닫기(앱이 띄운 Codex 프로세스도 종료, 명령은 실행되지 않음), 재시작 후 등록·단계·기록 복원, 등록 해제(대화는 남음)를 확인했다.
- 확인 중 찾아 고친 문제. ① 승인한 생성·삭제가 트리에 반영되지 않았고, 삭제한 파일이 선택에 남아 다음 전송이 `os error 2`로 실패했다. 승인 뒤 트리를 다시 읽고 삭제한 파일을 선택에서 뺀다(`projects.js`). 전송 때 사라진 파일은 OS 오류 대신 파일 이름과 '파일이 없습니다'로 알린다(`project.rs`, 회귀 테스트 추가). ② 승인 대기 중 앱을 닫고 다시 열면 그 승인 줄에 상태가 없었다. 복원할 때 '응답 없음 · 실행 종료'로 닫는다(`codex.js`).
- 통과: `cargo test --locked`(27 통과, 무시 8), `node prototype/bundle.cjs`, `runs.test.cjs`, `./desktop.ps1 -Test`, 릴리스 빌드. 고친 두 문제는 다시 빌드해 실제 창에서 재확인했다.
- 정리: 임시 등록(`projects.json`), 샘플 폴더, 휴지통의 샘플 항목을 지웠다. 테스트 대화는 앱에 남아 있다.
- 미검증: 파일 선택 창에서 한글 파일 고르기(자동 입력이 한글을 넣지 못함, 트리 선택으로는 확인), 실제 창의 추가 권한 카드, 여러 질문·비밀 입력 질문. 참고: 메시지 모드(읽기 전용·변경 제안)는 보낼 때마다 읽기 전용으로 돌아간다. 에이전트 실행에서 바뀐 파일은 트리를 새로 고쳐야 보인다.

### 2026-12-18 · 추가 권한 요청 연결과 Windows 실기기 확인

- 실측(Codex CLI 0.179.0, 임시 샘플): `item/permissions/requestApproval`은 개발 중 기능 `request_permissions_tool`·`exec_permission_approvals`를 켰을 때만 온다(기본 꺼짐). 허용 후에도 명령은 `additionalPermissions`를 달고 다시 승인을 묻는다. 명령 승인의 `availableDecisions`에는 `decline`이 없지만 `decline`을 보내면 Codex는 명령 없이 턴을 이어 간다. `cancel`은 턴을 멈춘다.
- `codex.rs`: 추가 권한 요청을 `kind: "permissions"` 승인으로 보낸다(`permission_lines`: 네트워크, 읽기·쓰기 경로, 특수 경로, 프로젝트 밖·보호 경로 표시). 허용은 요청한 권한만 `scope: "turn"`으로, 거절·중단은 빈 권한으로 답한다. 명령 승인에 `extra`(앞서 허용한 권한)를 붙인다. 턴이 `interrupted`면 '실행을 멈췄습니다', 답 없이 끝나면 '답변 없이 실행을 마쳤습니다'로 오류를 구분한다.
- 프런트엔드: '추가 권한 승인' 카드('이번 실행 동안 허용')와 작업 기록의 '권한' 줄. 작업 기록 요약의 거절 수는 결과 줄에 합쳐진 승인까지 센다. 좁은 창에서 줄의 동사와 상태가 한 글자씩 줄바꿈되던 문제를 고쳤다(`.traceVerb` nowrap, `.logRow`).
- Windows 실기기(릴리스 빌드, 임시 샘플 폴더): 폴더 등록, 권한 2 올리기, 에이전트 실행에서 명령 승인·파일 변경 승인·명령 거절, '계획 먼저'의 질문 패널 선택과 답변(답이 계획에 반영됨), 승인 대기 중 중단, 재시작 후 기록 복원을 확인했다. 확인 중 두 문제를 찾아 고쳤다. ① 거절을 `cancel`로 보내 실행이 실패로 끝남(이번 변경에서 생긴 문제, `decline`으로 되돌림) ② 작업 기록 줄 줄바꿈. 확인 뒤 임시 등록(`projects.json`)과 샘플 폴더를 지웠다. 테스트 대화는 앱에 남아 있다.
- 통과: `cargo test --locked`(27 통과, 무시 8), 실연결 `live_` 7건(새 `live_agent_permission_request`), `node prototype/bundle.cjs`, `runs.test.cjs`, `./desktop.ps1 -Test`, 모의 화면(권한 카드, 거절 수, 가로 넘침 없음).
- 미검증: 실제 창에서의 추가 권한 카드(사용자 Codex 설정의 개발 중 기능을 켜야 해서 하지 않음), 여러 질문·비밀 입력 질문, 승인 대기 중 앱 종료. 참고: 저장소 안의 폴더를 샘플로 쓰면 Codex가 상위 저장소의 git 상태와 지침 파일을 읽는다. 실기기 확인에는 저장소 밖 폴더를 쓴다. 답변의 Markdown은 아직 텍스트 그대로 보인다.

### 2026-12-18 · 질문 도구 연결과 작업 기록 압축

- 실측(Codex CLI 0.179.0, 임시 샘플): 질문 도구 `item/tool/requestUserInput`은 plan 협업 모드에서만 나온다. 기본 모드에는 도구가 없다. `turn/start.collaborationMode`는 `initialize`의 `capabilities.experimentalApi`가 필요하다. plan 턴은 마지막 에이전트 메시지 없이 `plan` 항목으로 끝난다.
- `codex.rs`: `Mode::Agent { root, plan }`. 에이전트 실행은 실험 API를 켜고 매 턴 `collaborationMode`(plan 또는 default)를 보낸다. 이번 스레드·턴의 질문을 `question` 이벤트(질문 최대 8개, 선택지 최대 12개, 길이 제한)로 보낸다. 대기 요청 종류를 `Ask`(승인·MCP·질문)로 나눠 `answer()`가 형식을 만든다. 질문 답은 받은 질문 ID만 남긴다. `answer_codex`는 질문 답 `{"answers":{...}}`도 받는다(크기 검사). 명령·파일 승인에 `item`, MCP 승인에 시작된 `mcpToolCall` ID를 붙인다. `plan` 항목을 답변으로 쓴다.
- 프런트엔드: 대화의 활동을 접힌 '작업' 단계 목록 하나로 바꿨다(기존 `group`·`.steps`·`.extra` 재사용). 실행 중에는 최근 단계와 대기 중인 승인 카드만 보인다. 질문은 입력창 위 패널(기존 `levelRow` 선택지, 직접 입력, 비밀 입력, 건너뛰기·답하기)로 묻는다. 에이전트 입력창에 '계획 먼저' 토글을 추가했다. 비밀 답은 기록에서 가린다.
- `project.rs` 테스트 `pending_changes_are_never_persisted`가 등록부의 임의 ID에 숫자 42가 들어가면 실패하던 문제를 고쳤다(제안 내용 키로 확인).
- 통과: `cargo test --locked`(26 통과, 무시 7), 실연결 `live_` 6건(새 `live_plan_mode_questions`: 질문 수신·답변 후 계획에 반영, 폴더에 쓰지 않음), `node prototype/bundle.cjs`, `runs.test.cjs`, `./desktop.ps1 -Test`. 모의 화면에서 접힌 작업 기록, 실행 중 최근 단계와 승인 카드, 질문 패널 선택과 답 전달, 가로 넘침 없음을 확인했다.
- 미검증: 실제 Windows 창에서 질문 패널, 여러 질문을 한 번에 받는 경우, 비밀 입력 질문, 추가 권한 요청(`item/permissions/requestApproval`).

### 2026-12-18 · MCP 도구 승인 연결

- 실측: 임시 stdio MCP 서버로 확인했다. 읽기 전용 도구는 승인 없이 실행되고, 파괴적·외부 접근 도구는 `mcpServer/elicitation/request`(폼, 빈 스키마, `_meta.codex_approval_kind = "mcp_tool_call"`)로 승인을 요청했다.
- `codex.rs`: 에이전트 실행에서 이번 스레드의 MCP 승인 폼을 `kind: "mcp"` 승인 카드로 보낸다(서버, 도구, 설명, 인자 최대 20개, 되돌릴 수 없음·외부 접근 주석). 응답은 `answer()`가 `{"action","content"}` 형식으로 바꾼다. 입력 항목이 있는 폼과 URL 요청은 `cancel`하고 기록에 남긴다. `mcpToolCall` 완료를 `mcp` 이벤트로 보낸다. 테스트 전용 `TEST_ARGS`로 실연결 테스트에 임시 MCP 서버를 붙인다(실연결 테스트는 `--test-threads=1`로 실행한다).
- 프런트엔드: 'MCP 도구 승인' 카드(서버 · 도구, 인자, 경고 줄, '이번 호출 허용')와 호출 결과 줄을 추가했다.
- 통과: `cargo test --locked`(25 통과, 무시 6; MCP 요청 판정 추가), 실연결 `live_` 5건(새 `live_agent_mcp_tool_approval`: 거절 시 미실행, 승인 시 실행), `node prototype/bundle.cjs`, `runs.test.cjs`, `./desktop.ps1 -Test`. 모의 화면에서 MCP 카드와 결과 줄, 가로 넘침 없음을 확인했다.
- 미검증: 사용자 실제 MCP 서버(인증이 필요한 서버, URL 요청), 질문 도구(`item/tool/requestUserInput`), 추가 권한 요청(`item/permissions/requestApproval`), 실제 Windows 창.

### 2026-12-18 · 에이전트 실행을 다른 ADE 방식으로 정리

- 조사: T3 Code·Paseo·Orca 저장소 소스를 확인했다. 셋 다 사용자 `~/.codex`(규칙·훅·플러그인·MCP)를 그대로 쓰고, 모드를 Codex의 승인 정책·샌드박스 조합으로 고르며, 샌드박스 밖 요청도 사용자에게 묻는다. 비교표는 [권한 문서](13-permissions.md#다른-ade의-방식-2026-12-18-조사-각-저장소-소스-기준).
- `codex.rs`: 에이전트 실행에서 앱·웹 검색·MCP를 끄던 설정을 뺐다(텍스트 대화는 그대로 끈다). `approval_view`는 더 이상 자동 거절하지 않고 `escalate`·`network`·`grantRoot`·`outside`·`protected`·`unknown` 표시만 붙인다. 모든 승인 요청이 사용자에게 간다. 개발자 지침에서 '거절한다' 문장을 뺐다.
- 프런트엔드: 승인 카드에 경고 줄(샌드박스 밖 실행, 네트워크, 폴더 쓰기 권한, 프로젝트 밖, 보호 경로)을 붙이고, 자동 거절 표시를 없앴다. 입력창과 단계 올림 대화상자에 'Codex 설정(규칙·훅·MCP)이 그대로 적용되고, 허용 규칙에 맞는 명령은 승인 없이 실행될 수 있다'를 알린다.
- 통과: `cargo test --locked`(24 통과, 무시 5), 실연결 `live_` 4건(에이전트 테스트는 샌드박스 밖·폴더 밖 요청을 거절하도록 바꿈), `node prototype/bundle.cjs`, `runs.test.cjs`, `./desktop.ps1 -Test`. 모의 화면에서 샌드박스 밖 요청 카드의 경고와 승인·거절 버튼을 확인했다.
- 미검증: 사용자 MCP 서버가 켜진 상태의 실제 에이전트 실행(MCP 승인·`elicitation` 요청은 아직 `-32601`로 거절), `allow` 규칙에 맞는 명령의 실제 동작, 실제 Windows 창.

### 2026-12-18 · 단계 3 자동 범위 설계

- 임시 샘플(TEMP 밖, `.git` 포함)에서 `on-request`를 실측했다. 샌드박스 안 명령, 루트 안 파일 생성(`.env` 포함), 명령으로 파일 삭제는 승인 없이 실행됐다. `.git` 쓰기는 Codex가 막았다. 루트 밖 쓰기와 네트워크는 사유를 붙여 재요청했고, 거절하자 실행되지 않았다.
- 추가 발견(단계 2에도 해당): App Server가 사용자 `~/.codex`의 실행 정책 `allow` 규칙, 훅(권한 요청 훅 포함), 플러그인을 그대로 쓴다. `allow` 규칙에 맞는 명령은 Skiff 승인을 건너뛸 수 있다(미실측). 쓰기 샌드박스로 git 저장소를 열면 Codex가 사용자 `config.toml`에 `trust_level = "trusted"`를 기록한다.
- 설계는 [권한 문서](13-permissions.md#설계-제안--단계-3-자동-범위)에 있다: 자동 범위, 샌드박스 밖 자동 거절 유지, 3방식 전환, 실행 후 메타데이터 비교 요약, 30분 상한, 열기 전 조건 4개, 결정할 항목 4개.
- 코드 변경 없음. 실측 부산물: 이 PC의 사용자 Codex `config.toml`에 임시 샘플 경로의 신뢰 항목 1개가 남았고, 작업 폴더의 `out/probe3`(무시되는 폴더)가 남았다.

### 2026-12-18 · 단계 2 · Codex 승인 요청 연결

- 실측: 임시 샘플에서 `untrusted`의 승인 요청 형식, 거절 시 미실행, TEMP 쓰기 허용 문제와 제외 설정, 네트워크 차단을 확인했다. 결과는 [권한 문서](13-permissions.md#단계-2-실측-2026-12-18-codex-cli-01790-임시-샘플)에 있다.
- 네이티브(`src-tauri/src/codex.rs`): `exchange`가 `Mode`(Chat·Propose·Agent)를 받는다. Agent는 프로젝트 루트에서 셸을 켠 App Server를 시작하고, `windowsSandbox/readiness`가 `ready`일 때만 진행한다. 스레드는 `workspace-write`·`untrusted`, 턴은 프로젝트 폴더만 쓰기 가능(`excludeTmpdirEnvVar`·`excludeSlashTmp`, 네트워크 차단)으로 시작한다. 이 턴의 명령·파일 변경 승인 요청만 채널 이벤트 `approval`로 보내고, 다른 서버 요청은 계속 `-32601`. 사유·네트워크·루트 밖 `cwd`·루트 밖/보호 경로 변경·`grantRoot`는 `approval_view`가 자동 거절한다. 사용자 응답은 새 명령 `answer_codex(run,id,decision)`(메인 창, 실행 중인 run, `accept`·`decline`만)으로 받아 공유 상태에 두고 100ms 루프가 전달한다. 중단 시 대기 요청에 `cancel`, `serverRequest/resolved`로 닫힌 요청은 `closed`로 알린다. 에이전트 실행은 총 시간 대신 승인 대기가 없을 때의 무응답 10분 제한이다. 명령 결과(종료 코드, 출력 끝 2000자)와 파일 변경 결과, 중간 메시지를 이벤트로 보낸다.
- `project.rs`: `MAX_LEVEL` 2, `agent_root`(디스크 단계 2 이상, 세션 ID 필요), `protected`를 공개.
- 프런트엔드: 단계 2 활성화와 올림 대화상자의 읽기·실행 경고, 단계 2 프로젝트의 입력창 '파일 선택 ⇄ / 에이전트 실행 · 승인 필요' 전환(대화별, 실행 중 전환 불가, 단계를 내리면 해제). 메시지 아래에 승인 카드(명령은 `.logs`, 파일 변경은 `.patch`·`.sourceDiff` 재사용, `.approval.instruction` 컨테이너), 명령 결과, 반영 파일 목록을 시간순으로 표시. 새 색·배지는 추가하지 않았다.
- 통과: `cargo test --locked`(24 통과, 무시 5; 경로 판정·자동 거절·diff 연결·단계 2 게이트 추가), 실연결 `live_` 4건(새 `live_agent_approvals_and_sandbox`: 거절 시 미생성, 승인 시 생성, TEMP 아래 상위 폴더 쓰기 차단), `node prototype/bundle.cjs`, `runs.test.cjs`, `./desktop.ps1 -Test`. 임시 IPC 모의(커밋 안 함)로 1440×900에서 단계 2 올림 경고, 전환, 명령 승인→결과, 자동 거절 카드, 파일 변경 diff 거절, 실행 중 단계 변경 차단, 단계를 내리면 전환 해제, 가로 넘침 없음을 확인했다.
- 미검증: 실제 Windows 창에서 에이전트 실행, Windows 샌드박스가 `ready`가 아닌 PC, 앱 종료 중 대기 요청, 긴 출력·많은 승인 카드의 스크롤 성능, 좁은 화면(980×720 서랍)에서 승인 카드, 키보드만으로 승인.
- 알려진 한계: 에이전트 실행에서는 읽기가 제한되지 않는다(.env와 프로젝트 밖 파일 포함). 승인한 명령이 바꾼 파일은 휴지통으로 되돌릴 수 없다. 승인 카드와 명령 출력은 세션 기록에 저장된다.

### 2026-12-18 · 프로젝트 권한 단계 저장

- 네이티브(`src-tauri/src/project.rs`): projects.json을 `{"version":2,"projects":{id:{"path","level"}}}`로 저장한다. 버전 1(ID→경로)은 단계 0으로 읽고 다음 저장 때 변환한다. 다른 버전·단계 4 이상·필드 누락은 오류. `local_projects`에 `level` 작업과 인자를 추가했고 `MAX_LEVEL`(1)보다 높은 단계는 거부한다. 단계를 0으로 내리면 해당 프로젝트의 미승인 제안을 만료시키고 파일 선택은 유지한다. `Context::load_from`은 `edit` 요청에, `review`는 `apply`에 디스크의 단계 1 이상을 요구한다. 목록 응답에 `level`을 포함한다.
- 프런트엔드: 검사기의 '파일 권한' 설명을 '권한 단계' 선택(0~3, 2·3은 '준비 중' 비활성)으로 바꿨다. 올릴 때만 확인 대화상자, 응답 중 변경 차단. 단계 0이면 입력창에 변경 제안 전환 대신 '읽기 전용 · 프로젝트 권한 0'을 표시하고, 입력창 상단 환경 표시에 현재 단계를 붙였다. 전송 시 `edit`는 단계 1 이상일 때만 보낸다. 스타일은 `.levels`·`.levelRow`로 기존 `treeItem`·선택 표시를 재사용했다.
- 주의: 이미 등록한 폴더는 단계 0으로 이전되므로, 변경 제안을 쓰려면 검사기에서 단계 1로 올려야 한다.
- 통과: `cargo test --locked`(19 통과, 무시 4; 이전·단계 제한·승인 시 재확인 3건 추가), `node prototype/bundle.cjs`, `runs.test.cjs`, `./desktop.ps1 -Test`. 임시 IPC 모의(커밋 안 함)로 1440×900·1280×800에서 단계 0의 전환 차단, 2·3 비활성, 올림 확인 대화상자, 확인 후 전환 표시, 내림 시 변경 제안 해제, 대화상자 없는 확인 무시, 가로 넘침 없음을 확인했다.
- 미검증: 실제 Windows 창에서 기존 projects.json 이전, 좁은 우측 패널(240px)에서 단계 목록, 키보드 화살표로 라디오 이동(현재는 탭 이동).

### 2026-12-18 · 단계 1 · 파일 생성·삭제 제안

- 결정 확정: 에이전트 실행은 실측 후 차례로, 삭제는 휴지통, 단계 3은 단계 2 실측 후, 기본 단계 0(`docs/13-permissions.md` '확정한 결정').
- 네이티브(`src-tauri/src/project.rs`): `outputSchema`·프롬프트에 `op`(`update`·`create`·`delete`) 추가, 응답당 8개 제한. `check_new`가 새 경로를 검사(상대 경로, 보호·Windows 예약 이름, 끝 점·공백, 링크, 기존 파일·폴더 거부). 생성은 상위 폴더를 루트 안에 만든 뒤 `persist_noclobber`로 새 파일 전용 저장, 삭제는 원본 일치 확인 후 `discard`(실행 파일은 `trash::delete`로 휴지통, 테스트 빌드는 임시 폴더에서 제거). 같은 파일 수정+삭제, 같은 경로 이중 생성, 알 수 없는 `op` 거부. `view` 응답에 `op` 포함.
- 의존성: `trash` 5.4.2 추가(`Cargo.toml`, `Cargo.lock`).
- 프런트엔드: `projects.js` 검토 버튼·대화상자가 수정·새 파일·삭제를 글자와 +/− 부호로 구분하고 승인 버튼 문구를 변경 종류별로 표시한다. 모드 이름을 '변경 제안'으로 바꿨다(`codex.js`, `workspace.js` 문구 포함).
- 통과: `cargo test --locked`(16 통과, 무시 4), 실연결 `live_` 3건(`live_chat`, 기존 `live_project`, 신규 `live_create_delete`: 임시 샘플에서 새 파일 생성과 삭제 제안 후 적용), 실제 휴지통 이동 `recycle_bin`(임시 파일 `skiff-recycle-test.txt` 1개가 이 PC 휴지통에 남음), `node prototype/bundle.cjs`, `runs.test.cjs`, `./desktop.ps1 -Test`. 임시 IPC 모의(커밋 안 함)로 세 종류의 검토 대화상자 문구와 삭제 승인 후 상태 표시를 확인했다.
- 미검증: 실제 Windows 창에서 생성·삭제 승인 흐름, 휴지통에서 복원, 읽기 전용 파일·잠긴 파일 삭제 실패 표시, 화면 크기별 검토 대화상자.

### 2026-12-18 · 명령 실행과 파일 생성·삭제 권한 설계

- 변경 파일: `docs/13-permissions.md`(설계 제안 절 추가), `docs/HANDOFF.md`. 코드는 바꾸지 않았다.
- 내용: 실행 방식 둘(Skiff가 적용하는 제안 / Codex가 직접 실행), 권한 단계 0~3, 에이전트 실행에서 읽기·환경 변수가 제한되지 않는 경계, Codex 승인 요청 2종의 연결과 제외할 결정, 생성·삭제 제안 규칙(생성은 새 파일 전용, 삭제는 전송한 파일만 휴지통으로), 구현 순서와 실측 항목, 결정 필요 항목 4개.
- 근거 확인: 이 PC의 codex-cli 0.179.0에서 `app-server generate-json-schema`로 승인 요청·결정·샌드박스 스키마를 확인했다. `windowsSandbox/readiness`는 `ready`, `permissionProfile/list`는 세 프로필 모두 허용으로 응답했다(모델 호출 없음).
- 미검증: 샌드박스의 실제 쓰기·네트워크 차단, `untrusted`에서 승인 없이 실행되는 명령 범위, 파일 변경 승인 요청이 오는 조건. 설계 문서의 구현 순서 3에서 임시 샘플로 실측한다.

### 2026-12-18 · 로컬 프로젝트 파일 트리

- 네이티브(`src-tauri/src/project.rs`, `main.rs`): `list_tree(project, dir)`가 폴더 한 단계의 이름·종류·크기·잠금 사유만 반환한다(파일 내용 미열람, 400개 초과 시 `truncated`). `select_sources(project, session, files)`가 상대 경로를 다시 검사(보호 경로, 링크, `..`, UTF-8, 1~8개, 합계 192KB)하고 세션 토큰을 교체 발급한다. `pick_sources`도 같은 `select`를 쓰므로 합계 검사가 선택 시점으로 당겨졌다. 경로 검사는 `resolve`/`protected`/`is_link`로 묶었다.
- 프런트엔드: `projects.js`의 `fileTree`가 로컬 세션일 때 탐색기에 `파일` 섹션을 그린다(기존 `저장소`·`워크트리` 섹션 자리). 폴더를 펼칠 때만 지연 조회하고, 체크 표시는 현재 세션 선택이다. 선택 요청은 한 번에 하나만 보낸다. `codex.js`는 전송 후 선택을 유지하고 수정 제안 모드만 끈다. `app.js` `render()`가 탐색기 스크롤 위치를 유지한다(워크스페이스↔봇 화면 전환 시 제외). 스타일은 `style.css`의 `.fileTree`·`.fileNode`로 기존 토큰만 사용했다.
- 통과: `cargo test --locked`(11 통과, 실연결 2건 무시; 트리 목록·보호 경로·잘림·선택 검증 3건 추가), `node prototype/bundle.cjs`, `node prototype/runs.test.cjs`, `./desktop.ps1 -Test`.
- 화면 확인: 임시 IPC 모의(커밋하지 않음)로 `Skiff.html`을 내장 브라우저에서 열어 1440×900과 980×720 서랍에서 확인했다. 폴더 펼치기, 한글 폴더·파일, 잠금 표시, 선택·해제, 8개 제한 안내, 수정 제안 전송 후 선택 유지와 읽기 전용 복귀, 목록 조회에 내용 미포함, 클릭 후 탐색기 스크롤 유지, 긴 이름 말줄임과 가로 넘침 없음을 봤다.
- 미검증: 실제 Windows 창에서 실제 폴더로 트리 조회, 대형 저장소 성능, 키보드만으로 트리 탐색, 195px 최소 탐색기 폭, 혼합 DPI, 실연결 전송.

### 2026-12-18 · 파일별 승인 흐름 회귀 테스트

- 변경 파일: `src-tauri/src/project.rs`만. 동작은 바꾸지 않고 테스트할 수 있게 나눴다. `review_source` → `review(db, …)`, `Context::load` → `load_from(db, …)`, 등록 해제 시 선택·제안 만료 → `expire(project)`.
- 추가 테스트 7건: 승인 전 원본 유지와 알 수 없는 작업 거부(`view_keeps_original_until_approved`), 거절 후 미기록(`reject_discards_without_writing`), 다른 세션·프로젝트의 보기·승인·거절 차단(`other_session_cannot_review`), 검토 중 외부 변경 시 승인 차단과 거절 허용(`external_change_blocks_apply_but_allows_reject`), 등록 해제 시 제안·선택 만료(`unregister_expires_changes_and_selections`), 제안이 디스크에 남지 않고 메모리 저장소가 비면 만료(`pending_changes_are_never_persisted`), 선택 토큰의 세션·프로젝트 결합(`selection_is_bound_to_session_and_project`).
- 통과: `cargo test --locked`(8 통과, 실연결 2건 무시), `node prototype/bundle.cjs`(생성물 변경 없음), `node prototype/runs.test.cjs`, `./desktop.ps1 -Test`(`Native checks passed`). Cargo는 `desktop.ps1`과 같이 `%LOCALAPPDATA%\SkiffBuild`의 `CARGO_HOME`·`RUSTUP_HOME`·`CARGO_TARGET_DIR`·PATH를 지정한 셸에서 실행했다.
- 미검증: 실제 앱 프로세스 재시작은 정적 메모리 저장소 특성과 저장소 비우기로 대신 확인했다. 동시 승인 경쟁, 실연결 재검증은 이번 범위에서 제외했다.
- 다음: 2단계 프로젝트 트리 탐색(`list_tree` 목록 전용 + `select_sources` 검증 후 토큰 발급, 세션별 선택 유지).

### 2026-12-18 · C1-Final 데스크톱 ADE 반영 및 검증

- 변경 파일: `prototype/data.js`, `prototype/app.js`, `prototype/style.css`, `prototype/workspace.js`, `prototype/panels.js`, `prototype/bots.js`, 재생성 산출물(`Skiff.html`, `desktop-dist/index.html`), 문서(`docs/design/DESIGN_SYSTEM.md`, `docs/09-ui-ux.md`, `docs/HANDOFF.md`).
- 통과한 자동 검증:
  - `node prototype/bundle.cjs` (성공)
  - `node prototype/runs.test.cjs` (`Run checks passed`)
  - `./desktop.ps1 -Test` (`Native checks passed` — 최대화/복원, 4개 목적 모드, 워커 비교, SQL·IME 조합 방어, 배치·외관 전환, DB/터미널/Git 탭 분리·재도킹·합치기, 내부 쿼리/셸 분리 창 복귀 검증)
  - 헤드리스 Chrome 새 프로필 검증: `Skiff.html` 단독(`1440×900`, `1280×720`, 실제 `390×844` 모바일), 좁은 우측 패널(`240px`), 워커 직접 지시(`W2`), 대기열·첨부·실측 컨텍스트 경고(`78%`), 테마(`Slate`/`Copper`/`페이퍼`), `Tiled` 외관, `검토`·`워커`·`봇` 화면 시각 확인 및 DOM 검증(`미확인` 기본 처리, 아이콘 전용 전송 버튼, 수신자 표시, 가로 오버플로 없음, 테마 `0..10` 전체 호환).
- 미검증 범위: 실제 CLI 에이전트 연결 및 실시간 컨텍스트 데이터 수신, 원격 호스트 동기화, 물리 다중 모니터 창 분리/도킹, Windows 실기기 한글 IME 입력, 혼합 DPI(125%/150%), macOS.

### 2026-12-17 · 오류 진단과 실행 상태 정비

main 작업 트리의 prototype/runs.js, runs.test.cjs, index.html, data.js, app.js, panels.js, workspace.js, style.css를 확인한다. [실행 계약](17-agent-connections.md)과 [화면 설계](09-ui-ux.md) 참고. 직전 6건을 반영했다. [오류 원문 시험](v3/runtime/error.png) · [1280×720 비교](v3/runtime/compare1280.png). 일반 릴리스 생성은 [빌드 안내](../README.md)를 따른다. 실행 파일은 Git에 포함하지 않는다.

node prototype/bundle.cjs, node prototype/runs.test.cjs, ./desktop.ps1 -Test, Cargo release 통과. 별도 Chrome에서 기존 데이터 재변환, 중단·재개·재로딩, 오류 뒤 승인 메시지와 원문 이동, 이전 기록 12건 단위 확장, 실행 취소, 두 창 대기열과 승인, 390~2560px 주요 폭을 확인했다. 1280×720 비교에서 아래 전송 버튼 하단은 y=679였다. 실제 CLI·원격 호스트·다중 모니터·IME 실기기·DPI 미검증. 실제 실행 어댑터와 이벤트 재생, 취소 응답, 권한 경계 검증이 다음 작업이다.

## C1 후속 검토

main의 prototype/workspace.js, panels.js, app.js, style.css에서 실행별 컨텍스트 우선 처리, 빈 측정값과 압축 오표시 방지, 일반 오류 원문 표시, 비교 워커 환경 표시, 병합과 대기열 동시 표시를 반영했다.

Impeccable 정적 검사 경고 둘은 선택 배경과 트리 선택선으로 유지했다. 후속 수정 전 독립 코드 Critique는 28/40이며 이전 화면 평가와 조건이 다르다. 전체 Audit 재채점과 수정 후 Critique는 미수행이다.

번들, runs.test.cjs, desktop.ps1 -Test 및 Windows 릴리스 빌드 통과. 별도 프로필로 릴리스 창 응답 확인. Chrome에서 일반 오류, W2 수신자, null 및 78% 입력값, 두 워커 환경 표시를 확인했다. 1280×720, 1440×900, 390×844에서 문서 가로 넘침 없이 두 전송 버튼이 보였다. 기존 미검증 범위는 유지한다.

후속 수정 후 [C1 재평가](c1/review.md)를 완료했다. Audit 16/20, Critique 종합 29/40. 다음 UI 작업은 미확인 텍스트 대비와 비교 화면 기록 높이, 재시도 중단 경로다.

## C1 워커 비교 구현

main의 prototype/app.js, panels.js, style.css, native-smoke.js에 반영했다. [좌우 비교](c1/compare-1280.png) · [상하 비교](c1/compare-1100.png). 1280×720에서 워커 6명 중 2명 비교 시 기록 높이가 각각 396px였다. Chrome 390·1100·1280·1440px, 패널 비율 직접 변경, 접힌 입력창 초점, 교체와 초안 복원, 단일 보기 전환을 확인했다. 번들, runs.test.cjs, desktop.ps1 -Test와 -SideBySide 릴리스 통과. 실제 다중 모니터와 터치 기기 검증은 남았다.

## C1 후속 정비 및 Codex 첫 연결

main 작업 트리의 prototype/app.js, panels.js, style.css에서 워커 기록 하단 추적, 칩 설명과 자동 배치 안내, 유휴 탭 기본 커서를 적용했다. prototype/codex.js와 src-tauri/src/codex.rs에 별도 Codex 텍스트 세션을 추가했다. 기존 예시 세션을 실연결로 변환하지 않는다.

실제 구독으로 Rust 스트리밍·재개와 네이티브 새 대화·후속 응답·중단을 검증했다. 실사용 저장소 접근, 여러 앱 인스턴스의 동시 실행 제어, 실제 다중 모니터·IME·혼합 DPI는 미검증이다.

## 다음 작업 후보

[적응형 비교 재평가](c1/adaptive/review.md)에서 Audit 17/20, Critique 30/40. 다음 UI 작업은 좌우에서 상하로 축소할 때 최신 오류 원문 위치 유지 및 좁은 워커 칩의 작업명 안내다.

C1 후속 작업에서 prototype/app.js, panels.js, style.css에 재시도 워커 한정 중단 확인, 컨텍스트 미확인 대비, 전송 버튼 확대를 반영했다. 번들, 실행 상태 테스트와 Windows 네이티브 테스트 통과. Chrome에서 W2만 중단되고 현재 메인과 W3는 계속 실행되는 것을 확인했다. 실제 공급자 중단 및 실기기 터치 미검증. 비교 시안 중 B와 A를 채택했다.

1. Windows 한글 IME 입력과 두 모니터에서 분리·도킹과 창 닫기를 검증하고 실패한 경우 재현 조건을 기록한다.
2. 선택 파일 외의 탐색과 명령 실행 권한 경계를 설계하고 공급자 중단 확인 및 재연결을 보강한다.

새 세션에서는 “AGENTS.md와 docs/HANDOFF.md를 읽고 현재 Git 상태를 확인한 뒤 이어서 작업해 줘”로 시작할 수 있다.
