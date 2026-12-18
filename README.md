# Skiff

Skiff는 여러 AI 코딩 세션을 한 작업 공간에서 관리하기 위한 로컬 개발 환경(ADE) 프로토타입입니다. 메인 세션에서 워커에게 일을 나누고, 대화 옆에서 변경 사항과 실행 결과를 확인하는 흐름을 실험합니다.

![왼쪽 세션 트리, 가운데 대화, 오른쪽 작업 패널](docs/v3/runtime/workspace.png)

## 지금 해볼 수 있는 것

- 통합 작업, 변경 검토, 워커 대화, 대화 집중을 전환합니다. 전체 배치에서 워커 흐름과 브라우저 분할도 선택할 수 있습니다.
- 워커 한 명에게 직접 지시하거나 두 명을 비교합니다. 대기열을 편집하고 오류 원문과 선행 작업을 확인합니다.
- 브라우저 미리보기에 펜으로 표시하고 대화에 첨부합니다.
- Windows에서 도구 패널, 셸 탭, SQL 편집기를 각각 새 창으로 분리하고 다시 도킹합니다.
- 같은 연결에서 여러 SQL 문서를 열고 내장 SQLite 예제에 쿼리를 실행합니다.

기본 세션과 Git·SSH·서버·승인 화면은 예시입니다. **Windows 앱에서 새 Codex 대화를 선택하면 입력한 메시지가 OpenAI로 전송되고 ChatGPT 구독 사용량이 소모됩니다.** 로컬 기록에 민감한 정보를 입력하지 마세요.

### 실제 Codex 대화

1. [연결 준비](docs/17-agent-connections.md)에 따라 Codex CLI를 설치하고 ChatGPT로 로그인합니다.
2. Windows 메인 창에서 입력창 하단 에이전트 메뉴를 열고 **새 Codex 대화 · 실제 연결**을 선택합니다.
3. 새 대화에서 메시지를 보냅니다. 이후 같은 세션에 보내면 기존 Codex 대화를 이어갑니다. 실행 중에는 헤더의 중단 버튼을 사용할 수 있습니다.

Windows 탐색기 영역의 **로컬 폴더 등록**에서 프로젝트를 선택합니다. 새 대화에서 **파일 선택** 후 요청을 전송하면 상대 경로와 파일 내용이 OpenAI에 전달됩니다. 비밀 정보가 없는지 먼저 확인하세요. 기본은 읽기 전용입니다. **읽기 전용 ⇄**을 눌러 수정 제안으로 전환한 뒤 응답의 **변경 검토**에서 파일별로 승인하면 저장됩니다. 한 번에 한 요청만 실행하며 워커 위임과 대기열은 예시입니다. [권한과 제한](docs/13-permissions.md)을 확인하세요.

## 빠른 실행

Node.js가 설치된 환경에서 저장소 루트로 이동합니다. 별도 npm 패키지 설치는 필요 없습니다.

```sh
node prototype/bundle.cjs
```

생성된 `Skiff.html`을 브라우저에서 여세요. Windows 네이티브 창 기능은 아래 데스크톱 앱에서 사용할 수 있습니다.

### Windows 데스크톱

Node.js, Rust와 Cargo, 대상에 맞는 Windows 빌드 도구, Edge WebView2 런타임이 필요합니다. PowerShell에서 테스트와 빌드를 순서대로 실행합니다.

```powershell
./desktop.ps1 -Test
./desktop.ps1
./out/Skiff/Skiff.exe
```

배포본은 `out/Skiff-Windows-x64.zip`에 생성됩니다. 기존 실행 파일을 사용 중이라면 `./desktop.ps1 -SideBySide`로 `out/Skiff-Tabs/`에 빌드할 수 있습니다.

## 실행 상태 검증

저장소 루트에서 `node prototype/runs.test.cjs`로 기존 세션 변환, 이벤트 순서 및 재시도 상태를 검사합니다. 실제 공급자 계정은 필요하지 않습니다.

## 문서

- [V3 화면과 비교 자료](docs/v3/README.md) · [실행 상태와 에이전트 연결 계획](docs/17-agent-connections.md)

- [창 분리와 도킹](desktop-guide.md) · [화면별 사용법](prototype/README.md)
- [설계 노트](docs/README.md) · [로드맵](docs/10-roadmap.md)
- [Claude Code](CLAUDE.md) · [Antigravity / Gemini](GEMINI.md)
- [개발 세션 시작 지침](AGENTS.md) · [현재 구현과 다음 작업](docs/HANDOFF.md)

아이콘은 [Lucide 라이선스](prototype/LICENSE-lucide.txt)를 따릅니다. 내장 sql.js의 MIT 라이선스와 저자 목록은 [배포 소스](prototype/vendor-sql.js)에 있습니다.
