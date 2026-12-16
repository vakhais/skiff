# Skiff 인수인계

2026-12-17 · 초기 공개 버전 · 기본 브랜치 `main`

## 현재 상태

Tauri 2 Windows 앱과 오프라인 브라우저 프로토타입이 프런트엔드를 공유한다. 대화·봇·승인·Git·SSH는 모의 동작이다. SQL은 브라우저 워커에서 실행하는 SQLite 예제다. 실제 CLI 에이전트 연동, 상주 데몬, 원격 호스트 동기화는 설계 단계다.

| 작업 영역 | 시작할 파일 |
| --- | --- |
| 세션, 대기열, 저장 | `prototype/app.js`, `data.js`, `workspace.js` |
| 창 생성과 권한 | `src-tauri/src/main.rs`, `src-tauri/capabilities/desktop.json` |
| 창 사이 통신과 도킹 | `prototype/desktop.js`, `docking.js`, `inner.js` |
| 셸과 쿼리 탭 | `prototype/terminal.js`, `database.js`, `connections.js` |
| 빌드와 테스트 | `desktop.ps1`, `prototype/bundle.cjs`, `prototype/native-smoke.js` |

## 마지막 검증과 제약

- Windows 네이티브 테스트는 창 최대화와 복원, 세 도구 분리 및 재도킹, 개별 셸과 SQL 탭의 입력·결과 복원을 다룬다.
- 혼합 DPI 모니터 사이의 실제 드래그는 수동 확인이 남았다. 여러 창이 떠 있을 때는 내부 탭을 먼저 복귀시킨 뒤 전체 도구를 옮긴다.
- 실행 중인 창 사이에서는 셸 버퍼와 SQL 결과를 전달한다. 앱 종료 후 복원은 지원하지 않는다.

## 다음 작업 후보

1. 두 모니터에서 분리·도킹과 창 닫기를 검증하고 실패한 경우 재현 조건을 기록한다.
2. 실제 에이전트 연결을 시작할 때 [연결 설계](17-agent-connections.md)와 [권한 정책](13-permissions.md)을 먼저 대조한다. 단일 세션의 생성, 스트리밍, 중단, 재개부터 검증한다.

새 세션에서는 “AGENTS.md와 docs/HANDOFF.md를 읽고 현재 Git 상태를 확인한 뒤 이어서 작업해 줘”로 시작할 수 있다.
