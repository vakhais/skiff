# Skiff 인수인계

2026-12-17 · V3 작업 화면 및 실행 상태 모델 반영 · 기본 브랜치 `main`

## 현재 상태

Tauri 2 Windows 앱과 오프라인 브라우저 프로토타입이 프런트엔드를 공유한다. 대화·봇·승인·Git·SSH는 모의 동작이다. SQL은 브라우저 워커에서 실행하는 SQLite 예제다. 실제 CLI 에이전트 연동, 상주 데몬, 원격 호스트 동기화는 설계 단계다.

| 작업 영역 | 시작할 파일 |
| --- | --- |
| 실행 상태와 이벤트 검사 | [runs.js](../prototype/runs.js) · [회귀 테스트](../prototype/runs.test.cjs) |
| 세션, 대기열, 저장 | `prototype/app.js`, `data.js`, `workspace.js` |
| 창 생성과 권한 | `src-tauri/src/main.rs`, `src-tauri/capabilities/desktop.json` |
| 창 사이 통신과 도킹 | `prototype/desktop.js`, `docking.js`, `inner.js` |
| 셸과 쿼리 탭 | `prototype/terminal.js`, `database.js`, `connections.js` |
| 빌드와 테스트 | `desktop.ps1`, `prototype/bundle.cjs`, `prototype/native-smoke.js` |

## V3 작업 상태

- [V3 기준](design/DESIGN_SYSTEM.md)과 [컴포넌트 지침](design/COMPONENT_GUIDELINES.md)을 먼저 확인한다. [실행 캡처](v3/README.md)와 [단계별 평가 이력](v3-history.md)은 별도로 관리한다.
- prototype/style.css에 토큰, 셸, 대화, 도구, 반응형 규칙, 네이티브 예외를 구분했다. data.js는 기존 테마 번호를 유지하고 새 팔레트를 뒤에 등록한다. app.js의 paint가 팔레트, 외관, 패널 크기를 반영한다. 기본 도구 폭은 최대 368px이며 사용자가 직접 조정한 비율을 우선한다.
- workspace.js와 bots.js는 대화 렌더링, panels.js와 dialogs.js는 승인과 원래 지시 표시를 담당한다. desktop.js에서 창 간 외관을 동기화한다. 기존 권한 판정과 창 IPC를 유지했다.

### 2026-12-17 · 오류 진단과 실행 상태 정비

main 작업 트리의 prototype/runs.js, runs.test.cjs, index.html, data.js, app.js, panels.js, workspace.js, style.css를 확인한다. [실행 계약](17-agent-connections.md)과 [화면 설계](09-ui-ux.md) 참고. 직전 6건을 반영했다. [오류 원문 시험](v3/runtime/error.png) · [1280×720 비교](v3/runtime/compare1280.png). 일반 릴리스 생성은 [빌드 안내](../README.md)를 따른다. 실행 파일은 Git에 포함하지 않는다.

node prototype/bundle.cjs, node prototype/runs.test.cjs, ./desktop.ps1 -Test, Cargo release 통과. 별도 Chrome에서 기존 데이터 재변환, 중단·재개·재로딩, 오류 뒤 승인 메시지와 원문 이동, 이전 기록 12건 단위 확장, 실행 취소, 두 창 대기열과 승인, 390~2560px 주요 폭을 확인했다. 1280×720 비교에서 아래 전송 버튼 하단은 y=679였다. 실제 CLI·원격 호스트·다중 모니터·IME 실기기·DPI 미검증. 실제 실행 어댑터와 이벤트 재생, 취소 응답, 권한 경계 검증이 다음 작업이다.

## 다음 작업 후보

1. Windows 한글 IME 입력과 두 모니터에서 분리·도킹과 창 닫기를 검증하고 실패한 경우 재현 조건을 기록한다.
2. 실제 에이전트 연결을 시작할 때 [연결 설계](17-agent-connections.md)와 [권한 정책](13-permissions.md)을 먼저 대조한다. 단일 세션의 생성, 스트리밍, 중단, 재개부터 검증한다.

새 세션에서는 “AGENTS.md와 docs/HANDOFF.md를 읽고 현재 Git 상태를 확인한 뒤 이어서 작업해 줘”로 시작할 수 있다.
