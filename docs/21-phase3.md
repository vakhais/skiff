# 21. Phase 3 · 호스트 도구와 Git

2026-12-20 · `main`의 `bb5e9de` 이후 작업 트리 · [인수인계](HANDOFF.md) · [로드맵](10-roadmap.md) · [Lab](20-lab-validation.md)

**이제 메인과 워커가 도구 탭을 열지 않고도 실행 중인 컴퓨터에 등록된 연결을 찾고 상태와 권한을 읽을 수 있다.** 허용된 경우 프로젝트 경로 또는 등록한 서버의 TCP 응답도 직접 확인한다. 로컬 터미널·SSH·DB·브라우저에 같은 규칙을 적용한다. 이 문서의 접속 확인은 경로와 TCP에 한정된다. 이후 추가된 [실제 셸 명령](22-phase4.md), [DB 로그인과 SQL 실행](23-phase5.md)은 별도 권한을 사용한다. 웹페이지 제어는 Phase 6 범위다.

[연결 목록](phase3/connections.png) · [연결 등록](phase3/profile.png) · [역할별 권한](phase3/permissions.png) · [Git 이력](phase3/git-panel.png) · [두 브랜치 비교](phase3/git-compare.png)

## 직접 확인하는 방법

1. 새 버전의 앱과 `skiffd`를 함께 사용한다. 이전 데몬이 계속 작업 중이면 해당 작업을 먼저 마친다. 설치 교체나 기존 데몬 종료는 테스트에서 수행하지 않았다.
2. 프로젝트를 실행할 컴퓨터에 레포를 등록한다. **설정 → 연결 권한 → 이 PC 연결 · 에이전트 권한 → 연결 등록**에서 종류, 이름, 환경, 레포를 선택한다. 현재 프로젝트의 도구 화면에서도 **이 PC 연결 관리**로 진입할 수 있다.
3. 예를 들어 Lab의 로컬 터미널을 `프로젝트 셸`로 등록하고 **메인**만 켠다. **작업별 권한 → 연결 확인**을 승인 요청으로 지정한다. **권한**에서 사용자·메인·워커에 적용될 정책을 비교한다. 필요하면 워커도 허용한다. 연결 확인은 에이전트에 대해 기본 차단이다.
4. 새 실행에서 “Skiff 도구로 사용할 수 있는 연결을 보여주고, 프로젝트 셸의 경로를 한 번 확인해 줘”라고 요청한다. 승인이 필요하면 대상과 환경을 확인한다. 마지막 상태만 물어보면 새 검사를 시작할 필요가 없다.
5. 다른 기기에서 지시할 때는 대상 컴퓨터의 **공유 프로젝트 대화에서도 허용**을 따로 켠다. 그 대화를 볼 수 있는 참여자에게도 답변이 보인다. 예를 들어 개인 PC에서 회사 PC의 프로젝트를 열면 회사 PC의 등록 정보와 네트워크에서 확인한다. 같은 이름의 개인 PC 연결로 바뀌지 않는다.

## 3-1 · 네이티브 앱 안정화

- macOS의 이전 Git 테스트는 SSH로 시작한 WKWebView가 계속 숨김 상태라 외부 편집을 감지하지 못했다. 검사 단계별 대기를 기록하고 격리된 테스트에만 예외를 뒀다. 일반 앱은 숨겨진 Git 화면을 계속 갱신하지 않는다. [macOS 재현 조건](18-macos.md)
- Windows에서 도구 창 일곱 개를 실제 두 모니터 사이로 프로그램 이동했다. Tauri가 보고한 모니터와 배율을 검사하고 재도킹·종료·재시작을 확인했다. 긴 연결 양식은 저장 행을 고정하고 작은 높이에서도 버튼이 가리지 않는지 확인했다.
- 기존 C1, 고정 우측 패널, 초안과 수신자를 유지한다. 기존 예제 탭, SQL 초안, 터미널 기록은 새 호스트 연결로 자동 변환하지 않는다.

## 3-2 · 실행 호스트가 연결을 소유한다

| 동작 | 사용자 | 메인과 워커 |
|---|---|---|
| 등록·수정·삭제 | 연결을 소유한 컴퓨터에서만 가능 | 제공하지 않음 |
| 목록·상태 | 연결 목록과 권한 표 | `list_connections`, `connection_status`로 허용된 연결과 정책만 조회 |
| 직접 확인 | 연결된 레포에서 버튼으로 요청 | `check_connection`으로 대상 한 개를 요청하고 명시된 정책 적용 |
| 셸·SQL·페이지 조작 | 예시 탭의 기존 동작 유지 | 후속 실행기용 권한만 계산하며 현재 `dataOperationsAvailable`은 거짓 |

- **저장과 갱신**. 호스트의 `host.db`에 `tool_connections`를 둔다. 소유자와 버전이 일치해야 변경한다. 삭제 이력은 지연된 저장 요청으로 연결이 되살아나는 일을 막는다. 이름·환경·서버·포트·선택 계정 등은 로컬 정보다. 비밀번호·개인 키 입력을 받지 않는다. OS 자격 증명 저장소에 쓸 참조 자리만 확보했다. 데몬 재시작 후 설정과 정책은 남고 마지막 검사 결과는 **확인 전**으로 돌아간다.
- **실행 범위**. `skiffd --tools-stdio`가 `skiff_connections` 도구를 제공한다. 현재 레포와 역할에 허용된 프로필이 있는 실행에만 붙인다. 모델은 현재 실행 안의 짧은 번호로만 연결을 지정한다. 주소·계정·호스트 제어 토큰을 결과에 넣지 않는다. 프로필 변경·실행 종료·공유 취소 후 이전 번호를 재사용할 수 없다. 새 설정은 다음 실행부터 반영된다.
- **확인과 승인**. 사용자의 직접 요청, 계획 모드, 승인 요청 모드, 레포 권한 상한, 역할·환경별 정책을 구분한다. 최신 권한을 다시 검사한다. 공급자 승인에 구조화된 대상이 있으면 같은 실행·연결·버전의 확인 한 번에만 사용한다. 10초 내 사용하지 않은 승인은 재사용하지 않는다. 연결을 특정할 수 없으면 추측하지 않고 호스트에서 별도 승인 요청을 보낸다. 응답 없이 45초가 지나면 그 요청을 중단한다. CLI가 목록·상태 조회에도 자체 승인을 요청할 수 있다.
- **네트워크 범위**. 연결 확인은 로컬 경로 확인 또는 등록된 호스트·포트의 TCP 연결까지다. 로그인, DB 인증, HTTP 요청, SSH 명령, SQL 전송은 하지 않는다. 운영 서비스의 정상 작동이나 인증 성공으로 표시하지 않는다. Skiff의 규칙은 이 도구 호출에 적용되며 공급자 자체 셸과 별도로 설치한 도구는 각 공급자의 권한을 따른다.
- **공유**. 공유받은 기기는 호스트의 연결 설정을 변경할 수 없다. 프로젝트 공유 허용과 역할 허용이 모두 필요하다. 일반 단일 대화 공유와 봇은 제외한다. 도구 접근을 철회해도 이미 전달된 대화 내용은 남는다. [권한](13-permissions.md) · [기기별 공유](19-remote.md)

연동 코드는 [MCP 표준 입출력](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)과 [도구 목록·호출 규약](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)을 따른다. 공급자별 연결 지점은 [Codex MCP](https://developers.openai.com/codex/mcp/), [Claude SDK MCP](https://code.claude.com/docs/en/agent-sdk/mcp), [ACP 세션 설정](https://agentclientprotocol.com/protocol/v1/session-setup)을 참고했다.

## 3-3 · Git 조회와 검토

- 두 브랜치 끝의 파일 변경과 diff를 비교하고 방향을 바꾼다. 워커의 실제 트리에서 변경을 확인하고 정리 후에는 남겨 둔 워커 브랜치에서 이력을 읽는다. 검토만으로 워크트리를 만들거나 대화 대상을 바꾸지 않는다.
- 이력은 80개씩 읽고 화면에 최대 320개를 유지한다. 검색은 한 요청에서 최대 4,000개 커밋을 검사한다. 901개 커밋의 실제 레포와 1,040행의 희소 검색 모델로 양방향 이동을 검사했다. 최근 500개 참조, 앞 600개 파일, 파일당 앞 192 KiB의 diff 표시 제한이 있다.
- 보이는 Git 화면의 외부 변경을 로컬 6초, 원격 15초 간격으로 확인한다. 참조·인덱스·작업 트리와 변경 파일의 크기·수정 시각을 활용한다. 내용 전체를 해시하지 않으므로 같은 크기와 수정 시각을 유지한 편집은 직접 새로고침이 필요할 수 있다. 이전 이력을 읽는 동안 변경되면 현재 위치를 지키고 새로고침을 안내한다.
- `@` 버튼은 레포, 경로 또는 해시, 변경 종류를 편집 가능한 참조로 초안에 넣는다. 본문 전송, 권한 부여, 에이전트 실행은 자동으로 일어나지 않는다.
- 원격은 소유 호스트가 **기기별 공유 범위 → Git 조회 허용**을 켠 프로젝트에 한한다. 기본은 꺼짐이다. 추적 전 파일과 임의 경로·워커 트리 요청은 제외한다. 조회 전후에 공유 범위를 확인한다. 연결 해제 시 결과를 비우고 대화 초안은 지킨다. 네트워크 fetch, 임의 두 커밋 비교와 새 Git 쓰기 명령은 구현 범위 밖이다.

## 검증 결과

| 항목 | Windows | macOS Apple Silicon |
|---|---|---|
| 번들, JS, 분석기 | 일반 번들, JS 8개 묶음과 분석기 1개 통과 | 동일 |
| Rust 기본 테스트 | 103 통과, 0 실패, 16 기본 제외 | 103 통과, 0 실패, 18 기본 제외 |
| 네이티브 Git과 연결 관리 | 검색·비교·워커 검토·분리·복귀, 연결 4종·정책·초안·재시작·삭제 통과 | 동일, 원격 테스트 창 가시성 예외 적용 |
| 로컬 에이전트 연결 확인 | Codex 메인, Claude Code 워커, AGY 메인이 각각 PostgreSQL 프로필 확인 | 동일 |
| 로컬에서 역할을 바꿔 재검사 | Codex 워커가 로컬 경로, Claude Code 메인이 HTTP 프로필, AGY 워커가 SSH 프로필 확인 | Codex 워커가 HTTP 프로필, Claude Code 메인이 SSH 프로필, AGY 워커가 로컬 경로 확인 |
| Tailscale 양방향 | 맥에서 Windows 호스트로 세 공급자 각각 지시·승인·답변 동기화와 로컬 경로 확인 | Windows에서 맥 호스트로 세 공급자 각각 지시·승인·답변 동기화와 HTTP 프로필 확인 |
| 원격에서 다시 워커에 위임 | 세 공급자 각각 Windows 워커의 로컬 경로 확인, 상대 기기 승인, 메인 요약 수신 | 세 공급자 각각 맥 워커의 HTTP 프로필 확인, 상대 기기 승인, 메인 요약 수신 |
| 기기별 Git | 양방향 권한 거절·허용·비교·철회, 그룹과 필터 확인 | 동일 |
| 배포용 데몬 | 빈 레지스트리에서 실사용 DB 생성, 등록과 확인, 강제 종료 후 복원, MCP 도구 발견 통과 | 동일 |

각 로컬 실연결 검사는 독립된 실행에서 허용한 이름 세 개와 정책을 대조하고 다른 연결 한 개가 보이지 않는지 검사했다. 확인 한 건당 해당 대상 승인 한 번과 호스트 도구 호출 한 번을 확인했다. 네트워크 테스트 대상은 테스트가 직접 시작한 루프백 리스너다. 연결 전 승인, 승인 후 TCP 연결 한 번과 수신 데이터 0바이트를 확인했다. 외부 DB·SSH·웹 서비스로 로그인하지 않았다. 원격 위임은 각 방향에서 같은 공급자의 메인과 워커 한 명으로 확인했다. 워커는 워커용 공유 연결 하나만 조회했다. 메인 전용과 공유하지 않은 연결은 워커의 답변에 나타나지 않았다. 동기화된 워커 결과와 메인의 최종 보고, 호스트가 기록한 역할·대상 승인 한 건까지 대조했다.

Windows의 `-Test`와 `-ExitTest`가 통과했다. 두 실제 모니터는 2560×1440과 1920×1080, 모두 100%였다. WebView2에서 1366×820, 1440×900, 1920×1080, 2560×1440, 240px 패널과 125%·150% 배율 에뮬레이션을 확인했다. 격리된 Git 19장과 도구 15장 중 예시 데이터 5장을 이 문서에 연결했다. 한글 조합 중 Enter로 전송되거나 수신자가 바뀌지 않는지 WebView2 입력 이벤트로 확인했다.

**중간에 발견해 수정한 사항**. 좁은 화면에서 잘리던 저장 버튼, 숨긴 맥 창의 Git 대기, 기기 권한 반영 순서, AGY 도구 승인 분류를 수정했다. 맥의 Codex CLI가 도구 이름을 생략할 때는 진행 중인 구조화 이벤트 한 건과 서버·인자가 일치해야 대상을 표시한다. Windows 배포 테스트는 패키지에 포함된 `WebView2Loader.dll`까지 같이 복사하도록 수정했다.

**검증하지 않은 범위**. 실물 키보드의 한글 IME, 마우스로 모니터 사이를 끄는 동작, 실제 혼합 DPI, macOS 전경 복귀, 여러 공급자를 섞은 원격 워커들의 동시 도구 호출, 상용 서비스 로그인과 데이터 조작, macOS 공증은 확인하지 않았다. 릴리스 사용자 프로필을 열지 않았으며 UI 검증은 같은 소스의 별도 테스트 빌드를 사용했다.

## 빌드와 종료 점검

- Windows의 `out/Skiff-Phase3.zip`에는 `Skiff.exe`, `skiffd.exe`, `WebView2Loader.dll`, `desktop-guide.md`를 함께 넣었다. 압축 안의 네 파일 모두 원본과 해시가 같다.
- Apple Silicon의 `out/Skiff-Phase3-macOS-arm64.zip`은 맥에서 빌드했다. 앱과 데몬의 임시 서명 검증, 압축 무결성 검사, 전송 전후 SHA-256 대조를 통과했다.
- 테스트 전후 프로세스 목록과 테스트용 경로, 원격 리스너를 비교했다. 양쪽에서 새 앱·데몬·에이전트·도구 브리지 프로세스와 테스트용 원격 리스너가 남지 않았다. 기존 사용자의 프로세스는 그대로 유지했다. 초기 원격 Git 시험에서 남은 Windows 임시 프로필 두 개는 자동 승인 검토가 재귀 삭제를 차단했다. 이후 원격 검사는 시작 단계에서 실패해도 격리된 프로필을 정리한다.

## 재현 순서

저장소 루트에서 실행한다. `cargo` 의존성이 로컬에 준비되어 있어야 한다. 동일한 테스트 번들과 출력 경로를 쓰는 빌드는 한 번에 하나만 실행한다. [맥 실행 절차](18-macos.md)와 [네이티브 테스트](../tests/native)를 참고한다.

```powershell
node prototype/bundle.cjs
Get-ChildItem prototype/*.test.cjs | ForEach-Object { node $_.FullName }
node tests/native/report.test.cjs
cargo test --locked --offline --manifest-path src-tauri/Cargo.toml --bin skiff
./desktop.ps1 -Test
./desktop.ps1 -ExitTest
node tests/native/build.cjs GIT
node tests/native/git.cjs
node tests/native/build.cjs TOOLS
node tests/native/tools.cjs
```

- Windows에서 두 모니터를 검사할 때만 `SKIFF_SECOND_SCREEN=1`을 지정한다. 화면 캡처는 `playwright-core`가 필요하다. 해당 빌드 직후 `node tests/native/captures.cjs <새 경로>` 또는 끝에 `tools`를 붙여 실행한다.
- 실제 구독을 사용하는 로컬 검사는 TOOLS 빌드 후 `node tests/native/tool-agents.cjs codex claude antigravity`로 실행한다. `SKIFF_TEST_REVERSE=1`을 설정해 역할과 대상을 바꿀 수 있다. 맥은 로그인한 사용자의 환경에서 `mac-gui.sh`로 실행한다.
- 양쪽에서 `node tests/native/build.cjs REMOTE`로 빌드한다. Tailscale과 테스트용 SSH 별칭이 준비된 Windows에서 `node remote-test.cjs codex git`을 실행한다. `node remote-test.cjs codex tools`는 두 방향의 에이전트를 실제로 호출하며 `claude`와 `antigravity`도 각각 지정할 수 있다. 메인이 워커 한 명에게 넘기는 실연결 검사는 `node remote-test.cjs codex workertools`로 실행한다. 같은 방식으로 `claude`와 `antigravity`를 지정한다. 별도 맥 빌드에는 `SKIFF_QA_MAC_ROOT`로 임시 루트를 지정한다. SSH는 테스트 준비와 일회 초대 전달에 사용한다.
- Windows 배포용은 `node tests/native/release-tools.cjs out/Skiff-Phase3`, 맥은 `node tests/native/release-tools.cjs out/Skiff.app/Contents/MacOS`를 사용한다. 사용자 레지스트리나 기존 데몬을 건드리지 않는다.

## 이어서 볼 파일

| 영역 | 주요 파일 |
|---|---|
| 호스트 저장과 라우팅 | [host.rs](../src-tauri/src/host.rs), [tools.rs](../src-tauri/src/host/tools.rs), [policy.rs](../src-tauri/src/host/tools/policy.rs), [bridge.rs](../src-tauri/src/host/tools/bridge.rs), [ws.rs](../src-tauri/src/host/ws.rs), [remote.rs](../src-tauri/src/host/remote.rs), [skiffd.rs](../src-tauri/src/skiffd.rs) |
| 공급자 | `src-tauri/src/`의 `agent.rs`, `codex.rs`, `claude.rs`, `claude-bridge.mjs`, `antigravity.rs` |
| 설정과 작업 화면 | [host-tools.js](../prototype/host-tools.js)와 `prototype/`의 `app.js`, `index.html`, `style.css`, `connections.js`, `dialogs.js`, `panels.js`, `terminal.js`, `database.js`, `codex.js`, `team.js`, `remote.js` |
| Git | [history.rs](../src-tauri/src/project/history.rs), [git.js](../prototype/git.js), [git-model.js](../prototype/git-model.js), `desktop.js`, `projects.js` |
| 검증 | `src-tauri/src/main.rs`, `host/tools/tests.rs`, `project/history/tests.rs`, `prototype/bundle.cjs`, `git-model.test.cjs`, `git-smoke.js`, `tools-smoke.js`, `remote-smoke.js`, [remote-test.cjs](../remote-test.cjs), [테스트 도구](../tests/native) |

**다음 순서**는 Phase 4에서 로컬 PTY, SSH와 OS 자격 증명 저장을 연결하는 것이다. 사용자 탭과 메인·워커 전용 셸을 분리하고, 탭이 닫힌 상태에서도 실행 결과와 종료 코드를 받을 수 있어야 한다. 이어서 Phase 5의 DB와 Phase 6의 브라우저를 같은 조건으로 검증한다. [작업 도구별 기준](08-workspace-tools.md)
