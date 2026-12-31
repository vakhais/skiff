# Skiff 작업 지침

## 세션 시작

1. `git status -sb`, `git log -5 --oneline --decorate`로 현재 브랜치와 미완료 변경을 확인한다. 사용자 변경은 유지한다.
2. [인수인계](docs/HANDOFF.md)를 읽고 요청과 관련된 [설계 문서](docs/README.md)와 구현을 확인한다. 문서와 실제 동작이 다르면 차이를 기록한다.
3. 다른 PC에서 이어갈 때는 `git fetch origin` 후 현재 브랜치와 원격의 차이를 확인한다. 진행 중인 변경을 자동으로 덮어쓰지 않는다.

## 구현과 검증

- 새 기능을 구현하기 전에 관련 Orca 버전의 실제 소스와 동작을 확인한다. 참고한 경로와 Skiff에 적용할 차이를 기록하고, 직접 확인하지 못한 동작은 구분한다.
- 프런트엔드 원본은 `prototype/`, 네이티브 호스트는 `src-tauri/`에 있다. 생성된 HTML과 실행 파일은 직접 편집하지 않는다.
- 프런트엔드를 바꾸면 `node prototype/bundle.cjs`로 재생성한다. 새 스크립트는 `prototype/index.html`에 로드 순서를 지정한다.
- macOS 빌드·테스트는 Windows PC에서 SSH로 맥북에 실행한다. 방법과 남은 작업은 [macOS 문서](docs/18-macos.md)를 따른다.
- Windows 창이나 IPC를 바꾸면 `./desktop.ps1 -Test`를 실행한다. 릴리스 빌드와 테스트는 같은 출력 경로를 쓰므로 동시에 실행하지 않는다.
- 공개 저장소다. 실제 프로젝트명, 사내 주소, 인증 정보, 로컬 대화 기록, 개인 경로를 커밋하지 않는다. 스크린샷은 새 프로필의 예시 데이터로만 만든다.

## 세션 종료

의미 있는 변경이 있으면 같은 변경 세트에서 `docs/HANDOFF.md`의 현재 상태, 검증 결과, 남은 문제, 다음 작업을 갱신한다. 검증하지 못한 범위를 명시한다. 변경 이력은 Git에 남기고 진행 중인 작업은 브랜치와 파일 경로로 찾을 수 있게 적는다. 커밋과 푸시는 해당 작업에서 사용자가 허용한 범위로 한정한다.

## UI/UX 작업 지침

- UI, CSS, 테마, 레이아웃, 도구 창 변경 전 [디자인 시스템](docs/design/DESIGN_SYSTEM.md), [컴포넌트 가이드](docs/design/COMPONENT_GUIDELINES.md)를 읽는다. 리팩토링은 [실행 계획](docs/design/UI_REFACTORING.md)을 따른다.
- 현재 화면은 [참고 화면](docs/design/references/README.md)과 `prototype/index.html`에서 확인한다. [V3 HTML](docs/design/references/skiff-ade-design-v3.html)은 시작할 때의 시안이다. 예시 JavaScript, 임의 상태 및 승인 로직으로 실제 제품 구현을 대체하지 않는다.
- 기본 디자인은 [차콜](docs/design/CHARCOAL.md) + Seamless + Session Tree다. 테마·외관·워크스페이스 배치를 독립적으로 관리하고 기존 사용자 설정을 보존한다.
- 대화형 세션의 사용자 메시지는 오른쪽, 에이전트 응답은 왼쪽의 노드 타임라인으로 유지한다.
- 공통 디자인 토큰 및 컴포넌트 상태를 재사용한다. 특별한 근거 없이 신규 색상/카드/반경/배지/스타일 override를 추가하지 않는다. 변경 시 관련 디자인 문서와 일관성을 유지한다.
- 시각적 단순화가 수신자·실행 환경·권한·오류·작업 상태의 명확성을 훼손하지 않게 한다. 기존 기능, 접근성, 도킹, 분리 창, 입력/초안, 상태 복원을 보존한다.
- UI 변경 후 관련 기능 회귀 및 해상도/패널 너비별 검증을 수행하고 수행하지 못한 항목도 `docs/HANDOFF.md`에 명시한다. 새 프로필의 샘플 데이터로만 공개 스크린샷을 만든다.
