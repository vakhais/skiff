# Skiff 개발 세션 · Antigravity / Gemini

먼저 [AGENTS.md](AGENTS.md)와 [인수인계](docs/HANDOFF.md)를 읽고 Git 상태와 최근 커밋을 확인한다. 작업별 세부 지침과 검증 방법은 두 문서를 기준으로 한다.

이어서 할 작업은 [다음 작업](docs/HANDOFF.md#next)에서 확인한다. 현재 정책과 검증 결과는 인수인계 상단의 '현재 상태'를 우선한다.

- 미커밋 변경과 미추적 파일까지 포함한 작업 폴더를 사용한다. 다른 PC에서는 git fetch origin 후 로컬과 원격의 차이를 확인한다. 기존 변경은 보존한다.
- 원본은 prototype/과 src-tauri/에 있다. 생성 HTML이나 실행 파일을 직접 편집하지 않는다.
- Codex, Claude Code, Antigravity 실연결은 사용자 구독 한도를 사용할 수 있다. 기본 회귀 테스트는 오프라인으로 실행한다. 실연결 검증에는 임시 샘플만 사용한다.
- macOS 작업은 [macOS 문서](docs/18-macos.md)의 원격 테스트 방법을 따른다. 미커밋 소스는 별도 테스트 사본에 동기화한다. Git push만으로는 전달되지 않는다. 맥 접속 정보는 커밋하지 않는다.
- 로컬 폴더 등록과 파일 전송, 수정 제안과 디스크 저장은 별도 권한이다. [권한 문서](docs/13-permissions.md)를 먼저 확인한다.
- 작업 후 docs/HANDOFF.md에 변경, 검증 결과, 미검증 범위와 다음 작업을 남긴다. 커밋과 푸시는 해당 요청에서 허용된 범위로 한정한다.
