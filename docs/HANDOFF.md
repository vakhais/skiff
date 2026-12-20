# Skiff 인수인계

기본 브랜치 `main` · C1 데스크톱 UI · Codex / Claude Code / Antigravity · 로컬 프로젝트 권한

## 현재 상태

### v0.2.0 · DB 연결과 SQL 패널 · 2026-12-21

**범위**  [DB 연결과 SQL 조회](23-phase5.md) 및 [패널 회귀 검사](24-ux.md)를 참고한다. Cargo·Tauri 버전은 0.2.0이다. 이전 버전에서의 교체 절차와 업데이트 로그는 [설치와 업데이트](25-release.md)에서 확인한다.

- [호스트](../src-tauri/src/host/tools.rs)와 [드라이버](../src-tauri/src/host/tools/database.rs)에서 PostgreSQL, MySQL, MariaDB를 조회한다. 외부 주소에는 서버 인증서를 검증하는 TLS를 적용한다. 사설 CA의 공개 PEM을 등록할 수 있다. 드라이버·주소·포트·DB·계정·환경·TLS·CA에 묶인 [자격 증명](../src-tauri/src/host/tools/vault.rs)은 Windows 자격 증명 관리자와 macOS 키체인에서 교체·폐기한다. 기존 로컬 PostgreSQL의 pgpass 경로도 유지했다.
- [연결 관리](../prototype/host-tools.js)에서 메인·워커와 스키마·SQL 조회를 선택한다. TCP 응답과 실제 인증 확인을 분리했다. [MCP](../src-tauri/src/host/tools/bridge.rs)는 `database_schema`와 `query_database`를 제공하고 이전 PostgreSQL 도구도 유지한다. [기기별 직접 조회](../src-tauri/src/host/tools/peer.rs)는 별도 허용이 필요하다.
- [편집기](../prototype/postgres.js)와 [표시 함수](../prototype/sql-view.js)에서 스키마 검색·추가 페이지, 드라이버별 SELECT 작성, 자동완성, 조회 이력, 결과 필터·정렬과 원본 행 초안 첨부를 처리한다. [메인 창](../prototype/desktop.js)이 [분리 탭](../prototype/inner.js)의 요청을 현재 호스트·레포·대화·연결 버전과 대조한다. 양쪽 앱에서 분리 창의 프로젝트 왕복 시 목록 로딩을 연결 해제로 해석해 탭이 사라지는 문제를 재현하고 수정했다.

**검증**

- Windows와 macOS에서 `node prototype/bundle.cjs`, Node 테스트 15건씩, Rust 125건씩 통과했다. 기본 제외는 Windows 17건, macOS 19건이며 그중 `live_sql_vault_rotation_and_cleanup`은 양쪽에서 별도로 실행해 통과했다. `./desktop.ps1 -Test`와 `-ExitTest` 두 회차, 호스트 도구·터미널 회귀, 릴리스 빌드와 `tests/native/release-tools.cjs`도 양쪽에서 통과했다.
- [임시 TLS 서버](../tests/native/sql-lab.cjs)는 PostgreSQL 18, MySQL 8.4, MariaDB 11.4로 구성했다. 두 호스트가 사설망 주소로 접속했다. [실제 데몬 검사](../tests/native/sql-matrix.cjs)에서 인증·재시작, 잘못된 암호와 신뢰하지 않는 CA, 계정 교체, 한글·NULL, 조회 제한, 쓰기/다중 문장 거절, 취소·권한 회수, 오래된 버전 및 211열 테이블의 두 번째 페이지를 검증했다. 양쪽의 이전 pgpass 명령도 통과했다. 맥의 pgpass 호환성 검사는 테스트 전용 루프백 포워딩을 썼다. Windows의 별도 구버전 Lab은 비어 있던 테스트 DB를 초기화한 후 상위 5행과 네이티브 편집기 회귀를 검증했다.
- 릴리스 데몬에서 Codex, Claude Code, AGY를 OS별 메인·워커로 실제 호출했다. 12개 턴에서 스키마 36회, SQL 36회, 승인 36회 통과했다. 시험 코드가 지정된 세 연결과 SQL만 승인했고 서버별 임의 값과 답변 순서를 대조했다. 호스트의 실제 메인·워커 역할을 지정했으며 자동 분배 계획 생성은 이 검사에 포함하지 않았다.
- [네이티브 패널 검사](../prototype/tools-smoke.js)에서 세 드라이버 각각 선택 실행·IME 이벤트·스키마·정렬·필터·행 첨부·탭 복원을 확인했다. 실제 SQL 분리 창, 레포 왕복 및 재도킹은 양쪽에서 검증했다. Windows WebView2의 4개 해상도, 240~440px 패널과 확장 화면, 125/150% 에뮬레이션 및 기존 메뉴·단축키 회귀도 통과했다. 새 프로필에서만 캡처했다.
- `node remote-test.cjs codex sqlops`로 임시 앱을 Tailscale에서 양방향 페어링했다. 상대 호스트에 허용된 세 연결의 원격 UI 조회, 비공개 연결 제외, 기기 권한 회수 및 해제를 확인했다. 이 검사는 사용자 직접 실행 경로다.

**종료 확인**  검사 도중 임시 중계가 한 번 종료돼 중계만 재개하고 양쪽 조회 검사를 다시 통과시켰다. 중단된 Windows 프로필의 OS 저장 항목 두 개는 테스트 데몬으로 폐기했다. 자동 검토가 임시 폴더 삭제를 차단해 해당 폴더 한 개는 로컬 빌드 캐시의 `db-020/interrupted-*`에 격리했다. 종료 시 양쪽 테스트 앱·데몬·에이전트·테스트 리스너 0개, 임시 DB 컨테이너 0개, 중계 및 DB 포트 6개 모두 닫힘을 확인했다. 기존 실사용 앱과 데몬은 유지했다.

**남은 범위**  실제 사내망·운영 DB, 공개 CA를 쓰는 관리형 DB, 실물 다중 모니터와 혼합 DPI, 실기기 한글 입력기, 배포 서명 변경 후 macOS 키체인 재사용은 확인하지 않았다. 쓰기·DDL·장기 트랜잭션·MSSQL/Oracle 조회는 지원하지 않는다. 다음 단계에서는 기존 설치를 업데이트한 뒤 저장된 연결과 macOS 키체인 접근을 확인하고 [브라우저 연동](10-roadmap.md)을 진행한다.

### 0.1.5 · 업데이트 진단

- [로그 위치 및 코드](25-release.md)와 `src-tauri/src/host/update_log.rs` 참조. Windows에서 append 전용 파일의 잠금이 실패해 빈 로그가 남는 문제를 읽기·쓰기 및 잠금 후 끝으로 이동하는 방식으로 수정했다.
- 양쪽 격리 앱에서 잘못된 서명, 승인 보류, 260ms 경합 후 두 번째 재시도 성공 및 새 앱의 재시작 확인 기록을 검사했다. 0.1.6은 이 테스트 전용 가상 버전이다.

- v0.1.5(fbbcca4)를 GitHub Latest로 게시하고 자산 10개 해시를 대조했다. 양쪽 Rust 123건(기본 제외 Windows 16건·macOS 18건), Node 14건, 네이티브 Test와 ExitTest 모두 통과했다.
- 실사용 경로에서 진단 및 260ms 잠금 경합을 추가한 임시 0.1.4로 실제 GitHub 0.1.5 업데이트를 실행했다. 맥은 설치 버튼 클릭도 자동화했다. 두 기기 모두 lock_busy(0,1) → lock_acquired(2) → idle → helper_started → restart_ack 순서였다. 첫 충돌에서 잠금 획득까지 Windows 551ms, macOS 571ms. 설치 결과는 배포본과 일치했고 테스트 프로세스·리스너·업데이트 임시 폴더가 남지 않았다. Windows 실패 테스트 폴더 하나는 재귀 삭제가 차단돼 빌드 캐시로 이동했다.
- 인위적으로 만든 경합의 자동 복구를 검증했다. 과거 맥의 보류 원인은 소급 확정할 수 없다. 다음 일반 업데이트에서 자연 발생 보류 시 로그를 먼저 확인한다. 실제 네트워크 장애 주입과 전원 차단은 미검증이다.

### 0.1.4 · 업데이트 재시도 및 정리

- 0.1.3 당시 맥의 첫 보류 원인을 특정할 로그는 없다. 일시적인 데몬 잠금 경합도 실제 승인 대기와 같은 오류로 즉시 보류되는 경로를 확인했다. Windows와 맥 격리 앱에서 260ms 요청 경합을 재현하고 재시도 성공, 서명 오류 거부, 미결 승인 보류 및 해소 후 앱·데몬 교체를 검증했다. 0.1.5는 이 테스트용 가상 버전이다.
- [업데이트 정책](25-release.md)과 `src-tauri/src/update.rs`, `host/daemon.rs`, `host/ws.rs` 참조. 재시도는 설치를 시작한 앱에 들어 있으므로 0.1.3에서 0.1.4로 올릴 때는 이전 정책이 적용된다.

- v0.1.4(504673c) GitHub Latest, 자산 10개 해시 일치. 양쪽 Node 14건, Rust 122건(Windows 16건·macOS 18건 제외), 네이티브 Test·ExitTest 통과. Windows 실사용 0.1.3에서 첫 설치 성공, 앱과 데몬 교체 및 최신 버전 표시 확인.
- 맥은 원격 클릭 권한이 없어 0.1.3의 설치 클릭을 자동화했다. Windows 재시작 전에도 첫 시도에서 압축 해제 후 보류됐다. 단계별 진단을 추가한 임시 0.1.3으로 다시 실행하자 잠금 획득 및 데몬 응답 후 설치됐다. 최초 원인은 확정되지 않았다. 실제 GitHub에서 받은 양쪽 0.1.4가 배포본과 일치하며, 시작 시 별도로 만든 중단 다운로드 표본이 양쪽에서 자동 제거됐다. 표시 없는 0.1.3 잔여 폴더는 공개 파일과 대조 후 수동 정리했다. 테스트 프로세스·리스너·준비 폴더 잔류 없음.
- 다음 확인은 0.1.4에서 다음 정식판으로 업데이트할 때 맥의 첫 설치 성공 여부와 보류 사유 기록이다. 실제 네트워크 오류 주입, 전원 차단은 미검증이다.

### 0.1.3 · Windows 종료 지연

- 0.1.2 실사용 앱을 최소화·일반 창에서 닫았을 때 각각 39ms·38ms로 과거 지연은 자연 재현되지 않았다. Tauri가 JS 종료 리스너의 응답을 기다릴 때 WebView 자체가 멈추면 JS의 저장 제한 시간도 동작하지 않는다. 이전 사례와 동일 원인인지는 미확인이다.
- Windows 메인 창 종료 요청에만 네이티브 타이머를 한 번 시작한다. 정상 저장 후 즉시 닫히며, 4초 뒤에도 창이 남아 있으면 Tauri destroy를 호출한다. 데몬과 별도 도구 창의 재도킹 경로는 유지한다. OS 메시지 루프가 멎은 경우까지 보장하지 않으며 저장되지 못한 마지막 입력은 유실될 수 있다.
- PowerShell에서 `$env:SKIFF_EXIT_STALL='1'; ./desktop.ps1 -ExitTest`로 격리 프로필의 JS 종료 응답 누락을 재현한다. 테스트 후 `Remove-Item Env:SKIFF_EXIT_STALL`로 해제한다. 수정 전 12초 제한 초과, 수정 후 종료 및 재실행 상태 검증 통과.

- v0.1.3(9ad0030) GitHub Latest 게시 및 자산 10개 해시 대조 완료. 양쪽 Node 14건, Rust 120건(제외 Windows 16건, macOS 18건), 네이티브 Test 및 ExitTest 통과.
- Windows 실사용 0.1.2에서 자동 알림과 설치 버튼 확인. 자동화가 버튼을 누르려던 시점에는 이미 설치가 진행돼 클릭 주체는 미확인이다. 앱·데몬 PID 교체, 0.1.3 최신 표시 및 두 실행 파일 일치 확인. 종료 47ms, 최소화 후 33ms, 복원 후 48ms. 창을 다시 열었고 데몬은 유지됐다.
- macOS는 원격 클릭 권한이 없어 v0.1.2의 설치 클릭만 자동화한 임시 빌드를 사용했다. 첫 시도는 공개 ZIP 다운로드·압축 해제 후 설치가 진행되지 않았다. 앱을 다시 열어 재시도 후 자동 재시작, 데몬 교체, 코드 서명 및 공개 0.1.3과 앱 전체 일치를 확인했다. 이전 임시 폴더는 배포 파일만 있음을 확인 후 정리했다. 테스트 프로세스·리스너 잔류 없음. 다음 작업은 맥의 첫 시도 보류 원인 관측 및 중단된 업데이트 임시 폴더 정리다.

### 정식 배포 · 0.1.2

- v0.1.1(9ced22d)을 GitHub 정식판으로 게시하고 자산 10개의 해시를 대조했다. 두 기기 실사용 앱을 백업 후 0.1.1로 교체했다. Windows 기존 창이 닫히지 않아 작업·승인·초안이 없는 상태에서 종료 후 SQL 편집기 내용 복원을 확인했다. 기존 버전의 일반 종료 지연 원인은 미확인이다.
- 0.1.2부터 업데이트 대상에서 GitHub 사전 릴리스도 제외한다. Windows와 macOS 각각 Rust 120건 통과(제외 16/18), ZIP의 실행 파일 대조 및 macOS 서명 확인 완료. v0.1.2(9e5981f)를 GitHub Latest로 게시하고 자산 10개의 SHA-256을 대조했다.
- Windows 실사용 0.1.1의 설정 배지 및 업데이트 탭에서 자동 감지 확인 후 UI 자동화로 설치했다. 앱과 데몬 PID 변경, 두 실행 파일의 공개 ZIP 일치, 설정의 0.1.2 및 최신 상태를 확인했다.
- macOS는 원격 클릭 권한이 없어 v0.1.1 태그에서 설치 버튼 클릭만 자동화한 임시 빌드로 실제 설치 경로에서 검증했다. 시작 시 자동 확인으로 0.1.2 설치 버튼이 활성화될 때만 클릭했다. 실제 GitHub 다운로드 및 서명 확인, 앱·데몬·감시 프로세스 교체, 새 앱 기동과 공개 ZIP의 앱 전체 일치, codesign 검증 통과. 임시 빌드는 삭제했다. 원본 macOS 0.1.1의 수동 클릭과 배지 시각 확인은 미검증이다.
- 두 기기에 0.1.2 실행 중. 테스트 프로세스·리스너·업데이트 임시 폴더가 남지 않았고 페어링 등록이 유지됐다. 다음 검증은 장시간 자동 확인, 업데이트 중 전원 차단 복구, Windows 구버전 종료 지연 재현이다.

### 이전 검증 · 0.1.1 준비 · main / bce2838 이후 작업

- [설치와 서명 절차](25-release.md)와 `prototype/update.js`, `src-tauri/src/update.rs`, `src-tauri/src/update/` 참조. 현재 버전은 Cargo 패키지 기준이다. 설정 → 업데이트에서 자동 확인(기본 켬)과 수동 확인, 새 버전 설치와 재시작을 제공한다. 창을 열고 약 5초 뒤, 이후 6시간마다 GitHub의 공개 릴리스에서 해당 플랫폼 ZIP과 서명이 있는 상위 버전을 찾는다. 설치에는 사용자 클릭이 필요하다.
- 로컬 데몬은 설치 경로·작업·승인·터미널과 동시 실행을 확인하고 조건이 맞을 때만 종료한다. 원격 대화 목록과 기록을 기다리는 읽기 요청은 설치를 막지 않는다. 재시작 시 새 앱에서 호스트 초기화 후 시작 신호를 남긴다. 30초 동안 확인되지 않으면 백업을 남긴다.
- `node packaging/update-test.cjs`를 양쪽에서 실행했다. 격리된 테스트 빌드로 0.1.0 → 0.1.1, 0.1.1 → 0.1.2 모두 앱·데몬 PID 교체, 저장 표식 복원, 새 버전 확인과 반복 설치 방지를 검증했다. 두 번째 실행에서 잘못된 서명 거부와 승인 대기 중 보류·해소 후 재시작도 통과했다. 두 빌드는 테스트용이며 실제 공개판 0.1.0에는 이 기능이 없다.
- 양쪽 Node 14건, Rust 120건(기본 제외 Windows 16건, macOS 18건), `./desktop.ps1 -Test` 및 `-ExitTest` 각 2회 재시작 통과. 실서비스 GitHub 목록에서 0.1.0을 양쪽에서 확인했다. 새 버전 다운로드 응답은 테스트 파일과 별도 키를 사용했다. 공개 GitHub에서의 전체 다운로드, 업데이트 도중 전원 차단·롤백, 다중 창과 혼합 DPI, 6시간 실제 대기는 미검증이다.
- 배포 서명 키는 이 Windows 계정에만 보관하고 공개 키만 `src-tauri/update.pub`에 넣었다. Actions는 서명하지 않은 ZIP도 초안에 올리도록 구성했다. 공개 전 배포자가 서명을 추가한다. Windows 테스트 폴더 2개는 빌드 캐시로 이동했다. 다음 배포에서 0.1.0 사용자는 설치 파일로 처음 한 번 수동 교체해야 한다.
- `out/release/Skiff-0.1.1-*`에 Windows x64 설치 파일과 macOS arm64 DMG, 플랫폼별 ZIP, SHA-256, ZIP 서명을 준비했다. 설치·재설치·제거(Windows), DMG 무결성 및 ZIP에서 앱 자체 서명과 버전(macOS), 두 ZIP의 배포 서명을 검증했다. 실사용 0.1.0은 교체하지 않았다. 양쪽 검사 종료 후 테스트 프로세스·리스너·이번 테스트 프로필·맥 GUI 작업은 0건이었다. GitHub 공개와 태그 지정은 하지 않았다.

### 첫 설치 배포 · v0.1.0 · 2026-12-21

- 원격 도구 `591c6e3`을 포함한다. [설치 및 버전 관리](25-release.md)와 `desktop.ps1 -Package`, `packaging/`, `.github/workflows/release.yml`을 참고한다. 첫 버전은 로컬에서 만든 설치 파일과 SHA-256을 GitHub 사전 릴리스로 배포한다. 이후 태그별 수동 Actions 초안 생성은 아직 실행하지 않았다.
- Windows x64 사용자 설치, 같은 버전 재설치, 설치된 앱 등록·시작 메뉴·설치 파일 해시와 제거를 확인했다. Apple Silicon에서 DMG 생성, 무결성 검증, 읽기 전용 마운트, 앱 복사와 실행 파일 비교, 자체 서명 확인까지 통과했다. 기존 앱과 데몬을 교체하지 않았다.
- Windows 게시자 서명, Apple Developer ID 서명 및 공증, 브라우저 다운로드 후 첫 실행, 다른 버전에서의 덮어쓰기, Intel Mac과 Windows ARM은 미검증 또는 미지원이다. 자동 업데이트는 없다. 다음 릴리스 전 배포 인증서와 데몬 업데이트 절차를 검토한다.

### 원격 작업 도구 · 2026-12-21 · main / 88dee6d 이후 작업

- `88dee6d`에서 Lab, Git, 호스트 도구 정책, 터미널·SSH, PostgreSQL, 대화 동기화와 재연결 복구를 함께 반영했다. 아래의 미커밋 표시는 각 검사 당시 상태다. 별도 네트워크 간 전환과 물리 덮개 검사의 마지막 단언은 미검증이다.
- [원격 도구 설정과 재현 절차](19-remote.md#원격-프로젝트의-터미널ssh와-postgresql)를 참고한다. `prototype/host-tools.js`에서 연결마다, `prototype/remote.js`에서 기기마다 사용자 직접 실행을 별도로 허용한다. 둘 다 기본 꺼짐이다. 다른 세션으로 나가면 직접 실행 탭의 임시 입력과 결과는 사라진다.
- `src-tauri/src/host/remote.rs`, `remote/sessions.rs`, `tools/peer.rs`에서 공유 범위·실행 레포·기기·연결 버전을 재검사한다. 에이전트는 기존 역할별 MCP와 건별 승인 정책을 유지한다. 첫 실험에서 긴 메인 프롬프트가 워커로 분배된 뒤 역할별 테스트를 분리했다. 맥에서 Claude 워커가 원 지시를 재위임하려 한 명령은 거절했고 워커 프롬프트에 이미 배정된 작업을 직접 처리하도록 명시했다.
- 첫 앱 교체 때 Windows의 최소화된 창이 복원 후에도 정상 종료되지 않았다. 입력창과 실행 작업이 비어 있음을 확인하고 해당 앱을 종료했다. 정상 종료 재현 여부를 별도로 추적한다.
- Windows ↔ macOS Tailscale 실연결을 테스트 프로필에서 진행했다. `remote-test.cjs`의 `liveops`와 `workerops`가 Codex·Claude Code·AGY 모두 최종 통과했다. 6개 시나리오 각각 양방향에서 역할과 도구 호출, 응답, 로컬 검증 명령 1회 실행, 기기 제외와 페어링 해제를 확인했다. Mac에서 Windows를 대상으로 할 때 Windows 셸, Windows에서 맥으로 나가는 SSH, Windows Lab PostgreSQL을 확인했다. 반대 방향은 맥의 로컬 셸을 확인했다. 맥 호스트 자체의 DB·SSH는 이번 검사 범위 밖이다.
- `directops`는 양쪽의 네이티브 화면에서 입력과 실행 확인, 240px 폭 폼, 새로고침 후 초안 복원, 권한 회수 후 목록 차단까지 통과했다. 초기 실행 중 Windows에서 폼이 교체돼 결과가 사라진 뒤 세션 내 폼을 보존하고 다시 검사했다. 마지막 워커 지시 문구 수정 후 Claude·AGY 워커와 직접 실행을 재검사했다. 메인 3종과 Codex 워커는 그 직전 실행 기준이다.
- 양쪽 Node 14건과 Rust 117건 통과. 기본 제외 Windows 16건, macOS 18건. 전체 해상도·혼합 DPI·멀티 모니터와 실제 VPN 전환, 장시간 명령 도중 연결 단절은 이번에 재검증하지 않았다. 다음 단계에서 실행 결과가 불확실한 단발 명령의 상태 조회와 대화형 원격 PTY 필요성을 검토한다.
- 양쪽 `./desktop.ps1 -Test` 및 `-ExitTest`(각 2회 종료·복원) 통과. 일반 번들과 릴리스 앱·데몬을 교체하고 재실행했다. 맥 서명, 두 압축 파일 및 설치본을 확인했다. 로컬 산출물은 `out/Skiff-PeerTools/`에 있다. 실사용 기기의 직접 실행 권한은 변경하지 않았다.
- 교체 후 기존 페어링 유지, 공개 세션 2개의 본문·개수·순서 일치를 저장 기록으로 확인했다. 양쪽 실행·승인 대기, 테스트 프로세스·리스너·이번 임시 프로필, 맥 테스트 GUI 작업은 0건이었다. 실사용 앱과 데몬, 맥 감시 프로세스는 유지했다.

### 잠자기와 통신 단절 후 대화 복구 · 2026-12-20 · main / bb5e9de 이후 미커밋

- [원격 연결](19-remote.md#잠자기와-네트워크-검사-재현)의 절차로 Windows 실행 호스트와 맥북의 네이티브 앱을 Tailscale로 연결했다. 쓰기·승인 검사는 매번 별도 프로젝트와 임시 프로필에서 진행했다. 실사용 프로필은 기존 페어링을 그대로 두고 두 기기에서 공개 세션 2개의 발신자·본문·순서와 지난번 누락됐던 질문·답변이 일치함을 읽기 전용으로 확인했다. 맥의 실사용 창 자체를 읽은 것은 아니다.
- **실제 덮개 검사**에서 `pmset`의 Clamshell Sleep과 깨어남 사이 약 170초, 맥 테스트 앱의 타이머 공백 169초를 확인했다. PC에서는 기존 Codex 대화의 후속 답변, 새 대화와 답변, 명령 승인 대기까지 진행했다. 타이머 재개 후 약 7.9초에 맥에서 기존 대화, 새 제목과 세션 목록, 작업 패널 승인 대기가 확인됐다. 작성 중인 초안으로 기존 대화를 이어가고 Windows에서 명령이 한 번만 실행됐음을 확인했다. 최초 검사의 SSH 연결이 끊겨 맥의 마지막 새 세션 본문 단언과 종료 코드 수집에 실패했다. 이 실행은 부분 통과로 기록한다.
- **실제 Wi-Fi 끄기와 같은 네트워크 재접속**에서는 맥의 테스트 실행을 SSH와 분리하고 결과를 회수했다. PC에서 마지막으로 요청을 받은 시점부터 맥에서 복구를 관찰할 때까지 약 112초였다. 이 값에 Wi-Fi를 꺼 둔 시간이 포함된다. 앱 재시작·방 재선택·재페어링 없이 원래 대화 4쌍과 새 대화 1쌍, 대화 맥락, 초안, 승인과 완료, 실행 위치·횟수, 테스트 기기 권한 회수와 종료 검사를 양쪽에서 통과했다. 같은 IPv4 환경이었다.
- [원격 호스트](../src-tauri/src/host/remote.rs)에서 WebSocket 연결을 여는 중 조기 종료를 권한 오류와 같은 경로로 처리해 대화와 임시 입력이 사라질 수 있었다. 분류 단위 테스트의 실패를 먼저 확인한 뒤 조기 종료를 일시 단절로 수정했다. 잘못된 응답, 서명·권한·범위 변경은 여전히 기존 접근을 차단한다. 일시 단절 중에는 읽기 전용으로 유지한다.
- [테스트 실행기](../remote-test.cjs), [검사 진입점](../prototype/remote-smoke.js), [복구 시나리오](../prototype/session-smoke.js)에서 맥 결과 파일을 격리하고 종료 뒤 제거한다. `inflight`로 실제 Codex 명령의 진행·완료와 두 번째 승인 대기 중 PC에서 중단 후 미실행을 확인했다. `backlog`에서는 PC에서 처리한 승인이 다시 표시되지 않고 추가한 합성 대화 273쌍의 본문·순서와 중단 상태가 일치했다. 두 번째 단절 중 비공개로 바꾼 대화는 재접속 후 사라졌고 다시 공유해도 이전 초안은 남지 않았다.
- Codex·Claude Code·AGY는 `roam`에서 실제 연결을 지연·종료하고 다시 허용한 뒤 두 세션의 실행 ID와 질문·답변 전체가 순서대로 일치했다. 처음에는 검사 도구가 맥의 비교값까지 숨겨 판정에 실패했다. 누락과 불일치를 구분하도록 고치고 세 공급자에서 다시 대조했다. 별도 Codex `pause`에서는 맥의 테스트 앱과 데몬을 50초 정지한 뒤 같은 대조를 통과했다. `reconnect`에서는 양쪽 데몬을 강제로 교체해도 초안과 대화가 유지됐고 재페어링 없이 대화를 이어갔다. 9개 시나리오 중 양쪽 최종 결과가 모두 확보된 것은 8개다. 물리 덮개·Wi-Fi 검사는 본문 전체 자동 대조를 추가하기 전에 진행했으며, 변경 전후의 메시지와 실행 ID, 명령 횟수로 확인했다.
- 양쪽에서 일반 번들, `node --test prototype/*.test.cjs` 14건, `cargo test --manifest-path src-tauri/Cargo.toml --locked --offline` 116건, `./desktop.ps1 -Test`, `./desktop.ps1 -ExitTest` 2회 재실행까지 통과했다. Rust 기본 제외는 Windows 16건, macOS 18건이다. [세션 동기화 테스트](../prototype/session-sync.test.cjs)는 여러 페이지를 받다가 끊기면 마지막 성공 위치를 유지하는지, 재시도 시 해결된 승인만 지우는지를 검사한다. 일반 화면 배치나 IPC 계약 변경은 없다.
- 사용 중인 앱은 교체하거나 종료하지 않았다. 수정이 반영된 일반 빌드는 로컬 `out/Skiff-Reconnect/`에 Windows x64와 macOS arm64 ZIP으로 준비했다. 압축 파일 및 Windows 파일 대조, macOS 임시 서명 확인을 마쳤다. 실제 연결 검사는 격리된 네이티브 빌드에서 진행했고 새 ZIP을 실사용 프로필에 설치한 상태의 검사는 남아 있다. 테스트 종료 후 양쪽에서 전용 수신 포트, 테스트 프로필·앱·데몬·에이전트·명령과 맥의 GUI 테스트 작업이 모두 사라진 것을 확인했다. 실사용 앱과 데몬은 기존 상태로 유지했다.
- 남은 항목은 SSH에서 실행을 분리한 새 검증기로 물리 `lid`를 다시 실행해 마지막 맥 결과까지 수집하는 것, 서로 다른 Wi-Fi·핫스팟과 실제 주소 변경, 장시간 절전 후의 재접속이다. 단절 중에는 PC에서 바꾼 공유 권한을 맥이 알 수 없으며, 이미 전달한 내용은 회수할 수 없다.

### 프로젝트의 기존·신규 대화 동기화 · 2026-12-20 · main / bb5e9de 이후 미커밋

- 기존에는 컴퓨터 공유에 레포별로 생성한 대화가 표시되고 원래 프로젝트 세션의 질문과 공급자 연결이 누락될 수 있었다. 이제 레포는 새 대화의 실행 위치이고, 대화 목록은 호스트와 실제 세션 ID를 따른다. 기존 사용자 설정·초안·페어링은 유지한다. 홈과 프로젝트에서 같은 대화를 열고 프로젝트의 `+`에서 실행 컴퓨터와 레포, 공급자를 고른다. 봇과 로컬 작업공간 백업은 별도 범위다.
- 실행 컴퓨터에서 공유를 허용하고 기기에 공개한 프로젝트 중 에이전트 실행이 허용된 레포가 대상이다. 다른 기기의 새 요청은 승인 요청 모드다. 실행 컴퓨터에서 선택 파일 제한, 계획 모드, 독립 워크트리와 진행 중인 팀의 범위를 존중한다. 비공개는 새 대화 체크박스, 제목 옆 아이콘 또는 세션 메뉴에서 설정한다. 메인과 하위 워커에 함께 적용된다. 다시 공유하면 비공개 기간도 포함된다. 오프라인 기기의 이미 읽은 내용은 회수할 수 없다. 초안·대기열·내부 조율용 프롬프트·첨부 원본·공급자 재개 키는 대화 동기화에서 제외한다.
- 구현은 [세션·기기별 권한과 기록](../src-tauri/src/host/remote/sessions.rs), [호스트](../src-tauri/src/host/remote.rs), [화면과 전송](../prototype/remote.js), [기록 병합](../prototype/session-sync.js), [네이티브 창 닫기](../prototype/desktop.js) 참고. 레포별 v1 대화 중 사용한 기록만 일반 프로젝트 세션으로 편입한다. 완료 기록은 호스트의 `session_history`에 실행당 한 건, 진행 중 응답과 승인 요청은 허용된 이벤트로 전달한다. 별도 데몬으로 재시작해도 원격 수신을 다시 켠다. 목록과 첫 요청이 교차하는 경우 등록을 먼저 처리하고, 정상 종료 직전의 제목·목록·기록을 로컬 데몬에 바로 보낸다. 실행 중 메인에게 한 추가 질문은 메인 대화의 공급자 ID를 변경하지 않는다.
- 검증과 재현 명령은 [원격 연결](19-remote.md)과 [실기기 검사](../remote-test.cjs) 참고. Windows와 macOS의 독립 테스트 프로필에서 Tailscale로 실제 Codex·Claude Code·AGY를 연결했다. 양방향의 이전 대화 기억과 복귀, 즉시 새 대화 등록, 창을 닫은 동안 두 차례 대화 후 승인 복원, 중복·동시 전송, 열린 창 자동 갱신과 초안 유지, 비공개 전환과 재공개, 기존 접근값 폐기, 양쪽 테스트 데몬 강제 종료 뒤 재연결을 확인했다.
- Codex 추가 검사에서는 레포가 다른 하위 워커, 선택 파일 제한·계획 전환, 팀 진행 중 질문, 두 워커의 순차 실행 및 양쪽 기기에서 한 차례씩 승인, 기존 대화 호환, 프로젝트 그룹·필터, 원격 Git 접근 허용·회수를 확인했다. 합성 IME 이벤트와 브라우저 표본 1366×820, 1440×900, 1920×1080, 2560×1440 및 1080×740·1024×720(도구 너비 220px)에서 대화 배치·입력·전송 버튼을 점검했다.
- 양쪽에서 일반 번들 생성, `node --test prototype/*.test.cjs` 13건, `cargo test --manifest-path src-tauri/Cargo.toml --locked --offline` 115건, `./desktop.ps1 -Test`와 `-ExitTest` 2회 실행 검사가 통과했다. 기본적으로 제외된 Rust 테스트는 Windows 16건, macOS 18건이다. 별도 Tailscale 실기기 검사 22개 조합은 세 공급자에 `sessions`·`watch`·`reopen`·`reconnect`, Codex에 `multi`·`room`·`project`·`groups`·`relay`·`relayback`·`git`·`tools`·`workertools`, Claude Code에 `delegate`를 실행했다. 각 검사 종료 시 양쪽 임시 기기 권한을 회수하고 데몬이 종료됐음을 확인했다.
- 회귀 검사 중 독립 데몬 재시작 후 원격 수신 누락, 종료 직전 제목이 데몬에 미반영되는 문제를 재현하고 수정했다. 창 닫기 검사는 테스트 완료 이벤트로 강제 종료하지 않고 Tauri의 실제 닫기 동작을 사용한다. `reopen`은 실행 컴퓨터 창이 닫혀 있을 때도 첫 질문을 반영한 제목이 보이는지 검사한다. `tools`와 `workertools`는 임시 연결의 역할·호스트 범위와 연결 확인 승인을 검증했다. 외부 서버에서 실제 명령이나 SQL을 실행하는 검사는 포함하지 않았다.
- Windows·macOS 배포본과 독립 데몬을 함께 교체했다. 양쪽 모두 이전 페어링을 유지했다. 원래 프로필에서는 요청한 과거 질문과 답변을 포함해 현재 연결할 수 있는 세션의 발신자·메시지·순서가 실행 컴퓨터의 기록과 일치함을 맥의 일반 앱 API로 확인했다. 원문과 비교값은 남기지 않는다. 실제 메시지 송수신 검사는 별도의 양쪽 네이티브 프로필에서 진행했다. macOS 실사용 창은 실행과 서명·응답을 확인했지만 접근성 권한이 없어 해당 창의 개별 텍스트를 직접 읽지는 않았다.
- 교체 전 Windows 버전은 닫기 요청 뒤에도 남아 있어 실행·대기·승인과 저장된 초안이 없음을 확인한 후 이전 프로세스를 종료했다. 새 배포 코드로 별도 앱 식별자를 사용해 닫기 버튼을 3회 검사했다. 각 회차 정상 종료와 기록·제목 저장, 재실행 후 초안·답변 복원이 통과했다. 사용 중인 새 Windows 창을 강제로 종료해 재현하지 않았다. 이전 현상의 원인은 미확정이다.
- 한계 및 다음 검증 항목은 실제 한글 입력기 조합, 서로 다른 네트워크 전환과 장시간 절전, 3대 이상의 동시 접속, 혼합 DPI와 다중 모니터다. 물리 기기와 무관한 샘플 및 등록 해제된 폴더의 기록은 공유하지 않는다. 강제 종료 직전 저장되지 않은 입력이나 서버에 도달하지 않은 변경까지 보장하지 않는다.

### 네이티브 프로젝트 시작 화면과 macOS 창
- 실제 세션이 선택되지 않은 네이티브 메인 창은 프로젝트 추가·컴퓨터 관리와 실제 승인함만 표시한다. 예시 대화는 대화 보관함에서 직접 열고 상단 ‘예시 닫기’로 나간다. 저장된 대화·프로젝트를 삭제하거나 마이그레이션하지 않는다.
- macOS 메인·분리 창은 AppKit 기본 제목 막대를 쓴다. Skiff 상단 우측 확대·복원 버튼은 macOS 전체 화면일 때 종료 기능을 맡는다. 창 동작은 docs/18-macos.md 참고.
- 번들, runs.test.cjs, Windows 네이티브 테스트 통과. macOS 네이티브 검사 중 WebKit commitLayerTree 충돌 2회 관찰. 도킹 응답 뒤 분리 창을 먼저 숨기고 180ms 후 파기하도록 조정한 뒤 3회 연속 통과. 시작 화면·예시 닫기·버튼 hit test·확대 복원·재도킹 포함. 원인 확정이나 장시간 반복 안정성 보증은 아님. 전체 화면 Space 전환과 혼합 DPI 다중 모니터 조작은 수동 재검증 필요.

### 데스크톱 사용성 · 2026-12-20 · main / bb5e9de 이후 미커밋

[실제 화면과 검증 절차](24-ux.md) · [공통 메뉴](../prototype/menus.js) · [현재 레포 연결](../prototype/tool-surface.js) · [네이티브 조작 검사](../tests/native/ux.cjs)

- DB에서 예제로 넘어가 실제 선택이 풀리는 경로를 없앴다. 연결·설정 버전별로 편집기와 결과를 분리한다. 마지막 SQL 탭을 닫아도 DB가 유지된다. 최근 닫은 5개 탭은 같은 창에서 복원한다. 스키마, 실행한 SQL과 이전 결과를 구분하고 행·셸 출력은 미리보기 후 해당 레포의 대화 초안에 추가한다.
- 우클릭, 선택 목록과 루틴 시각 입력을 정리했다. 프로젝트·검색·승인함·호스트·봇·설정에서 실연결과 예시가 섞이지 않도록 했다. 셸 크기 전환과 재도킹 출력 보존, 맥 첫 최대화와 복원도 수정했다. [사용자 안내](../desktop-guide.md)와 디자인 기준을 함께 갱신했다.
- Windows WebView2에서 실제 포인터·키 입력을 주입해 63개 화면을 검사했다. 양쪽 네이티브 창·종료 후 재시작, Git·PTY·Lab PostgreSQL, 배포 데몬 통과. JS 8개 묶음과 분석기, 단독 HTML 통과. Windows의 기존 실행 파일은 수정본으로 교체했다. 열려 있는 앱은 다음 시작 때 새 UI를 사용한다. 사용 중인 앱·데몬과 Lab은 종료하지 않았다. 별도 테스트용 프로세스와 DB는 정리했다.
- 맥에서 진단 중 WebKit 내부 비정상 종료 1회를 관측했다. 수정 후 비표시 상태의 최대화·복원 26회에서 재현되지 않았다. 후속 확인은 macOS 실사용 중 장시간 창 전환, 실제 한글 IME·시스템 클립보드와 물리 혼합 DPI다. 이번에는 새 공급자 요청·외부 SSH·원격 승인을 다시 실행하지 않았다. 실제 웹 미리보기와 마킹, 봇·루틴 예약 실행, 추가 DB 드라이버는 후속 작업이다.

### Phase 5 · PostgreSQL 직접 조회와 메인·워커 · main / bb5e9de 이후 미커밋

[사용법과 검증](23-phase5.md) · [실행기](../src-tauri/src/host/tools/database.rs) · [SQL 편집기](../prototype/postgres.js) · [실연결 테스트](../tests/native/database.cjs)

- 호스트 소유 PostgreSQL 프로필에 조회를 별도로 허용한다. 스키마와 SELECT는 사용자와 에이전트가 같은 데몬에서 별도 트랜잭션으로 실행한다. Lab 조회 계정은 [초기화 도구](../lab/reader.mjs)로 한 번 만든다. 기존 앱은 데몬까지 버전을 맞춰야 한다.
- Windows·macOS arm64에서 Codex, Claude Code, AGY 메인·워커 12건과 양쪽 SQL 편집기의 상위 5명 결과가 일치했다. 양쪽 Rust 106개 통과(기본 제외 16/18), JS 8개 묶음 통과. Windows desktop.ps1 -Test, 양쪽 배포용 데몬 회귀 및 Windows Lab 조회 통과. 시험용 프로세스·리스너·컨테이너·볼륨은 정리했다. 기존 앱과 사용 중인 Lab은 유지했다.
- 첫 취소 테스트, SSH에서 맥 로그인 환경, 기존 권한 테스트와 Windows Git 완료 대기 시간 문제를 수정 또는 재검증했다. 실기기 IME, 화면 크기별 UI, 원격 재위임, macOS 배포 앱의 수동 SQL 입력은 미검증이다.

### Phase 4 · 터미널과 SSH · main / bb5e9de 이후 미커밋

[사용법·구현·검증과 제한](22-phase4.md) · [좁은 패널](phase4/terminal-narrow.png)

- `prototype/live-terminal.js`와 `src-tauri/src/host/tools/terminal.rs`에서 직접 입력하는 PTY와 메인·워커의 독립 명령을 연결했다. 연결 권한에서 역할과 셸 명령 허용을 지정한다. SSH는 실행 PC의 OpenSSH 키와 등록된 호스트 키를 사용한다.
- Windows·macOS에서 Codex·Claude Code·AGY 각각 메인·워커로 로컬과 격리 SSH 실행 총 24건 통과. 양쪽에서 직접 입력과 Codex 한 줄 인계도 확인했다. 맥의 최초 인계 승인 미관측은 명령 변경 후 재현되지 않았다.
- 두 OS 각각 Rust 105개 통과, JS 8개 묶음과 분석기 통과. Windows 네이티브 테스트 및 화면 22장 확인. 테스트용 Git 창 생성 방지 후 Windows Rust 재검사에서 빈 콘솔이 남지 않았다. 양쪽 테스트 프로세스와 리스너 정리 확인.
- 후속 검증은 실제 VPN·다중 인증 SSH, 연결 단절 시 서버 측 자식 수명, Claude Code·AGY 인계, 장시간 유휴·실제 셸 재도킹·공유 재위임이다. 별도 암호 보관 기능은 없다.

### Phase 3 · 호스트 도구와 Git · main / bb5e9de 이후 미커밋

[구현·검증·재현 순서](21-phase3.md) · [연결 화면](phase3/connections.png) · [권한](phase3/permissions.png) · [다음 작업](#next)

- **프로젝트 도구**. 데스크톱의 **설정 → 연결 권한 → 이 PC 연결 · 에이전트 권한**에서 로컬 셸, SSH, DB, 브라우저 연결을 등록하고 레포·메인·워커·공유 범위·작업별 권한을 설정한다. [host-tools.js](../prototype/host-tools.js)와 [tools.rs](../src-tauri/src/host/tools.rs)가 같은 소유 호스트의 프로필을 사용한다. 예제 탭과 기존 사용자의 설정을 유지했다.
- **에이전트 직접 사용**. [bridge.rs](../src-tauri/src/host/tools/bridge.rs)가 Codex·Claude Code·AGY에 실행별 MCP 도구를 제공한다. 도구 탭 없이 목록과 상태·정책을 읽고 허용된 경로 또는 TCP 응답을 확인한다. 직접 확인은 기본 차단이다. 공유 대화는 별도 허용이 필요하다. 승인·철회·버전 변경을 검사하며 로그인, 명령 실행, SQL, 페이지 제어는 후속 단계다.
- **Git**. 로컬과 기기별 허용을 받은 원격 프로젝트의 이력, 브랜치 비교와 변경 검토를 지원한다. 외부 변경 감지, 앞뒤 페이지 이동, 편집할 수 있는 대화 참조, 실행 중·정리 후 워커 검토를 추가했다. 공유를 해제하면 조회 결과를 비우고 초안을 지킨다. [history.rs](../src-tauri/src/project/history.rs) · [git.js](../prototype/git.js) · [remote.rs](../src-tauri/src/host/remote.rs)
- **검증**. Windows·macOS에서 Rust 각 103개 통과와 실패 0개, 기본 제외 각 16개·18개. JS 8개 묶음과 분석기, 네이티브 Git·연결 관리, 세 공급자 각각의 메인·워커 역할, Tailscale 양방향 직접 지시·워커 한 명에게 재위임·승인·결과 동기화와 Git 철회, 배포용 데몬의 설정 복원과 MCP 목록을 확인했다. Windows 네이티브·종료 검사, 실제 모니터 두 대 사이의 프로그램 이동, 격리한 WebView2 화면 34장도 확인했다.
- **남은 검증**. macOS의 이전 Git 시간 초과는 원격 테스트 창이 숨김 상태로 남는 문제였다. 격리된 테스트에서 해결했다. 일반 앱의 맥 전경 복귀, 물리 키보드의 한글 IME, 수동 화면 간 드래그, 실제 혼합 DPI, 원격에서 여러 공급자의 워커가 도구를 동시에 호출하는 검증은 남아 있다.
- **배포와 정리**. 로컬 산출물은 `out/Skiff-Phase3/`, `out/Skiff-Phase3.zip`, `out/Skiff-Phase3-macOS-arm64.zip`이다. 맥은 임시 서명이며 공증하지 않았다. 양쪽에서 테스트가 시작한 프로세스와 원격 리스너가 남지 않았고 기존 데몬은 유지했다. Windows 초기 원격 시험의 임시 프로필 두 개는 자동 승인 검토가 재귀 삭제를 차단해 남았다. 새 버전을 쓸 때는 기존 작업을 마친 뒤 앱과 데몬을 함께 교체한다. 현재 작업 트리에 이전 단계의 변경과 미추적 파일이 함께 있으며 커밋·푸시하지 않았다.

### 이전 단계 · Skiff Lab과 Windows 1~7단계 · main / bb5e9de 이후 미커밋

[사용법](../lab/README.md) · [실측과 재현](20-lab-validation.md) · [C1 실행 화면](lab/git-panel.png) · [다음 작업](#next)

- **시작점**. 이전 세션의 C1, 공유 대화, 여러 호스트와 멀티 레포 오케스트레이션을 포함한 작업 트리에서 이어서 개발했다. 해당 변경과 새 파일이 함께 남아 있다. `git status -sb`와 `git ls-files --others --exclude-standard`로 확인한다. Skiff 자체는 커밋·푸시하지 않았다.
- **독립 Lab**. 소스 루트 옆 `../skiff-lab`에 `lab.infra`, `lab.db`, `lab.api`, `lab.front`의 네 로컬 레포를 만들었다. 각각 `lab-v1`, 원격 없음, 변경 없음. 이 경로가 없는 기기는 `node lab/create.cjs`로 생성한다. 기존 환경을 덮어쓰지 않는다. 실제 사용자 프로필에는 자동 등록하지 않았다. **프로젝트 + → 구성 불러오기**에서 루트의 `skiff.project.json`을 열고 **저장 후 새 대화**를 선택한다. [manifest.rs](../src-tauri/src/project/manifest.rs)와 [projects.js](../prototype/projects.js)가 미리보기와 등록을 분리한다.
- **웹과 DB**. React·TypeScript·Vite 및 Fastify, Docker Compose PostgreSQL 18, 로컬 전용 클러스터, 테스트 계정, CRUD, 검색, 페이지 전환, 활동 로그, 테마를 검증했다. 일반 24명·96건과 대량 1만 명·10만 건 모두 검사하고 기본 데이터를 복원했다. 종료 상태에서 `npm run lab:start`로 다시 쓴다. 내부 터미널·SSH·브라우저·DB는 예시이며 Lab 확인에는 OS 명령과 실제 Chrome, PostgreSQL을 사용했다.
- **대화와 실행**. [timeline.js](../prototype/timeline.js), [live-queue.js](../prototype/live-queue.js), [codex.js](../prototype/codex.js), [team.js](../prototype/team.js)를 확인한다. IME 조합, 수신자와 초안 분리, 읽던 위치 복원, 원문 지연 표시, 공급자 컨텍스트, 대기열의 편집·순서·파일 선택 만료와 중단 보류를 검사했다. 시작 실패만 재시도한다. 대화나 도구 명령을 추측해 재실행하지 않는다.
- **혼합 팀**. Codex 메인과 Claude Code 2, AGY 2, Codex 1을 실제로 실행하고, 작업 중 질문, 워커 일부 실패·중단 후 선택적 복구, 창을 닫은 상태의 병합, 정리한 세 공급자 워커의 후속 지시와 같은 대화 복원을 확인했다. 별도 Lab에서 4개 레포 중 첫 병합 직후 데몬을 종료했다. [multi.rs](../src-tauri/src/host/multi.rs)가 통합 검사를 다시 통과한 뒤 남은 레포까지 처리했다. 10개 실행별 완료 각 한 건, 보고 한 건, 작업 트리 9개 정리와 서비스 검사가 통과했다.
- **Git**. [history.rs](../src-tauri/src/project/history.rs), [git.js](../prototype/git.js), [git-model.js](../prototype/git-model.js)를 통해 등록한 로컬 레포에서 그래프·브랜치·검색·커밋·작업 트리·diff를 읽는다. 보호 경로와 권한 제한을 적용한다. 공유 세션에서 같은 이름의 로컬 복제본을 쓰지 않는다. Git 쓰기와 원격 Git 조회를 추가하지 않았다.
- **성능**. 250건 전체 갱신이 직전 C1 기록 8.80ms·377.2 MiB에서 3회 중앙값 1.40ms·293.3 MiB로 줄었다. 같은 PC 작업 직전 한 번은 8.40ms·345.5 MiB였다. 혼합 팀 전체 최고 1,631.08 → 1,376.20 MiB, 감시기 누적 CPU 26.28초 → 0초다. [agent.rs](../src-tauri/src/agent.rs)의 Windows Job Object와 [대체 감시기](../src-tauri/src/reaper_windows.rs)를 함께 유지한다. 초기 30분 유휴 검사와 최종 12회 부하에서 재실행 후 1,000개 메시지와 초안을 확인했다. 최종 부하 구간 최고 362.24 MiB, 30초 후 266.58 MiB였다. 별도 사용량 조회까지 포함하면 전체 최고 453.07 MiB다.
- **검증**. JS 8개 묶음과 프로세스 분석 테스트, Rust 89개 통과·실패 0개·기본 제외 16개, 일반 번들, `./desktop.ps1 -Test`, `-Test -MeasureUI`, `./desktop.ps1 -ExitTest` 두 번의 실행, Git 분리·복귀, Lab 서비스 재생성 검사 통과. 네이티브 격리 WebView2의 네 해상도와 폭 240px에서 13개 화면 확인. Impeccable의 선택선 두 건과 선택형 배경 한 건은 C1 설정을 유지했다.
- **릴리스**. `out/Skiff-Lab/Skiff.exe`와 `out/Skiff-Lab.zip`을 별도로 빌드했다. ZIP의 실행 파일, 데몬, DLL, 안내서가 원본과 일치한다. 배포용 데몬은 빈 레지스트리에서 단독 확인했다. 이전 배포 위치와 실행 중이던 개인 데몬은 그대로 뒀다. 새 데몬 동작을 확인할 때는 기존 작업을 마치고 앱과 데몬을 함께 교체한다.
- **macOS 검증**. SSH로 소스만 맥북 임시 경로에 옮겨 격리 빌드했다. JS 8개 묶음과 프로세스 분석, Rust 89개 통과·실패 0개·기본 제외 18개. 네이티브 앱의 Lab 등록과 재시작 후 복원, 별도 Lab의 Docker PostgreSQL 18·웹·API·SQL·대량 데이터와 Chrome 6개 화면/4개 폭 검사를 통과했다.
- **당시 맥 Git 미완료**. [Phase 3에서 원인을 확인하고 격리 검사 통과](21-phase3.md). 당시 [git-smoke.js](../prototype/git-smoke.js)에서 `git-panel`, `git-wide`까지 확인한 뒤 `git-review` 전에 숨긴 창 110초, 표시한 창 54초로 각각 시간 초과. Windows는 검토·분리·재도킹까지 통과했다.
- **범위**. macOS의 공급자 실연결과 부하 측정, 물리 멀티 모니터와 혼합 DPI, 실제 IME, 기기 간 Tailscale 전송은 이번 차수에서 재검증하지 않았다. 일반 릴리스 창은 개인 레지스트리를 사용하므로 UI 검증은 격리한 네이티브 빌드로 했다. 테스트 종료 후 추적한 자식 프로세스, Lab 리스너, 실행 중인 Lab 컨테이너는 모두 0개였다. 기존 데몬과 중지된 Docker 데이터는 유지했다. 첫 시험의 일회용 WebView 프로필 폴더 한 개는 자동 승인 검토가 삭제를 차단해 남았다.

아래는 이 작업에 앞선 비교 기준과 이력이다.

### 대화 렌더링 및 1+5 혼합 팀 실측 · main / bb5e9de 이후 미커밋

- [app.js](../prototype/app.js)와 [workspace.js](../prototype/workspace.js)는 같은 세션에서 스크롤 영역을 붙인 채 표시 범위 내 행의 HTML을 비교해 달라진 행만 교체한다. 전체 화면 갱신 시 다른 도구와 입력기는 기존 생성·복원 경로를 유지한다. [remote.js](../prototype/remote.js)는 스트림 전체를 매번 재생하는 대신 새 순번만 실행별로 반영하고, 갱신이 없는 행은 유지한다. [native-smoke.js](../prototype/native-smoke.js)에 최근 80개 이동, 이전 기록 삽입, 기존 내용 교체, 공유 답변에 델타 추가 및 입력 보존 검사를 추가했다.
- Windows `./desktop.ps1 -Test -MeasureUI`의 [새 측정 조건](../prototype/ui-bench.js)은 아래 이전 기록과 다르다. 1360×860 격리 Tauri debug WebView2에서 마지막 메시지를 매번 변경하고 render 호출부터 레이아웃 읽기까지 측정한다. 기록마다 파일 1개 변경, 마지막 사용자 메시지 1개 추가. 전후 각 3개 새 프로필, 조건별 3회 예열 후 20회, 각 실행별 중앙값과 p95의 중앙값이다. 전용 메모리는 Skiff와 WebView2 자식 6개의 합계다. 첫 표시 시간과 GPU 페인트 시간은 포함하지 않는다.

| 조건 | 갱신 중앙값(ms) | p95(ms) | 전용 메모리(MiB) |
|---|---:|---:|---:|
| 기록 10건 | 5.85 → 6.20 | 7.0 → 7.6 | 318.1 → 287.6 |
| 기록 250건, 최근 80개 | 19.35 → 4.50 | 25.9 → 8.2 | 355.5 → 331.7 |
| 기록 250건 모두 펼침 | 63.95 → 8.80 | 103.2 → 14.9 | 543.7 → 377.2 |

- **실연결 재현**. Windows에서 다른 빌드와 겹치지 않게 새 PowerShell로 [./measure-team.ps1](../measure-team.ps1)을 실행한다. 실제 세 공급자 구독을 사용한다. [chain-test.cjs](../chain-test.cjs)의 `--profile` 및 [chain-smoke.js](../prototype/chain-smoke.js)에서 테스트용 데몬과 임시 Git 레포를 사용한다. Codex 메인이 지시를 받아 Claude Code 기본 모델 2명, AGY Gemini 4 Neon High 2명, Codex 1명에 분배했다. 각자 20초 로컬 타이머를 거치는 작업을 요청했다. 진행 중 메인 질문을 포함해 동시 실행 최대 6개, 6개가 겹친 시간 약 3.72초, 질문 응답 3.73초, 전체 97.56초. 호스트 9회 성공, 파일 5개 내용, 병합 1회, 워커·통합 워크트리 6개 정리 후 기본 작업 트리만 남고 Git 변경 없음, 최종 종합 확인. WebView 장기 작업 1회(62ms).
- 프로세스 전용 메모리는 185개 표본(간격 중앙값 510ms)에서 전체 최대 1631.1 MiB, 실제 6개 CLI 동시 5개 표본 중 최대 1305.2 MiB. 전체 최고점에 WebView2 448.8, Skiff 8.5, 데몬과 감시 프로세스 5.4, Codex 52.7, Claude 362.1, AGY 308.0, 나머지 도구 445.6 MiB. 개별 그룹의 최고점은 서로 다르다. GPU 메모리와 물리 메모리 총량을 뜻하지 않는다. 테스트 전부터 실행 중인 앱과 CLI, 상시 데몬은 제외했다. 종료 후 8초 동안 추적한 테스트 프로세스의 잔류는 없었다. 측정 뒤 PID 재사용에 대비해 수집기에 시작 시각 확인을 추가했다. 해당 보완은 별도 구독 실행 없이 구문과 시각 대조만 확인했다. 임시 레포·프로필 폴더 삭제는 자동 검토에서 차단돼 남았다.
- 검증 완료. JS 테스트 6종, 번들, `./desktop.ps1 -Test`, Windows release 빌드(`out/Skiff-C1-Render`), Chrome 예시 프로필 680×775~2560×1440 7종의 주요 영역 가로 넘침 없음. 실연결은 Windows 로컬 데몬에서 수행했다. 이후 공유 화면의 증분 갱신은 합성 원격 이벤트로 검사했다. 실기기 간 전송·macOS·실제 한글 IME·혼합 DPI·장시간 반복 부하는 미검증이다.
- 당시 조사 과제(위 1단계에서 확인). [Windows 감시 프로세스](../src-tauri/src/reaper_windows.rs)의 누적 CPU 26.3초(데몬 본체 1.1초)와 WebView2 39.7초가 관측됐다. 짧게 실행된 하위 프로세스는 표본에서 빠질 수 있다. 강제 종료 회귀 검사와 함께 감시 주기 및 프로세스 목록 수집 비용을 따로 측정한다. 짧은 대화의 렌더링은 개선되지 않았다.

### C1 작업 패널 회귀 수정 및 Windows 측정 · main / bb5e9de 이후 미커밋

- [동작](09-ui-ux.md) · [공유 범위](19-remote.md) · [컴포넌트](design/COMPONENT_GUIDELINES.md). C1과 우측 고정을 유지한다. [projects.js](../prototype/projects.js), [app.js](../prototype/app.js), [remote.js](../prototype/remote.js)는 갱신 때 워커 포커스와 미제출 질문 입력을 보존한다. 질문·승인과 대상 워커를 구분하고 해당 요청으로 이동한다. [remote.rs](../src-tauri/src/host/remote.rs)에서 일시적 전송 오류를 구분한다. 오프라인에서는 마지막 동기화 내역만 읽고 권한·범위 오류가 확인되면 폐기한다. 기존 데몬은 자동 교체하지 않았다.
- [team.js](../prototype/team.js), [workspace.js](../prototype/workspace.js), [codex.js](../prototype/codex.js), [panels.js](../prototype/panels.js), [style.css](../prototype/style.css)에서 중단 대상, 완료 수, 도구 선택 상태와 세션 대비를 개선했다. 작업 흐름 6건, 이전 변경 내역 10건 단위다. 원문이 잘릴 때만 펼치기 동작을 표시한다. 기존 사용자 데이터는 변환하지 않는다.
- 검증은 JS 테스트 6종, `node prototype/bundle.cjs`, `./desktop.ps1 -Test`, `git diff --check` 통과. [native-smoke.js](../prototype/native-smoke.js)의 합성 원격 이벤트 시험에서 최초 오류 객체 처리 실패를 수정 후 재통과했다. 워커 갱신·전체 다시 그리기·앞선 요청 해소·응답 대상·연결 중단·재접속·권한 철회·기록 이동과 기존 도킹 및 입력 검사를 포함한다. 새 프로필 Chrome 예시 680×775, 800×530, 1360×860, 1366×820, 1440×900, 1920×1080, 2560×1440에서 주요 7개 영역의 가로 넘침 없음. Impeccable detect에서 Dusk 작업 중·대기, Paper, Slate의 이전 낮은 대비 경고가 사라졌다. 선택선·중첩 경계 경고는 남는다.
- 재현은 Windows에서 다른 빌드와 겹치지 않게 `./desktop.ps1 -Test -MeasureUI`를 실행한다. [ui-bench.js](../prototype/ui-bench.js)는 격리된 Tauri debug smoke 앱과 WebView2 6개 프로세스에서 각 기록 수별 3회 예열 후 20회씩 갱신과 강제 레이아웃을 측정한다. 1360×860에서 수정 전후 각각 새 프로필 3회, 각 실행 중앙값의 중앙값이다. 전용 메모리는 각 단계 직후 PrivateMemorySize64 합계이며 GPU 전용 메모리·상시 데몬·외부 CLI는 포함하지 않는다. 기록은 각각 파일 1개가 변경된 합성 응답이며 이전 기록은 닫힌 상태다.

| 기록 | 프로세스 전용 메모리(MiB) | 작업 패널 요소 수 | 같은 패널 갱신(ms) | 전체 render(ms) |
|---|---:|---:|---:|---:|
| 10건 | 324.7 → 318.1 | 113 → 12 | 1.15 → 0.30 | 10.45 → 10.90 |
| 250건 | 500.4 → 393.6 | 2513 → 12 | 7.95 → 0.20 | 30.60 → 25.45 |

- 한계와 다음 확인. 250건 전체 render의 실행별 중앙값은 변경 전 30.30~32.95ms, 이후 21.30~36.35ms로 변동이 크다. 패널 갱신은 데이터가 그대로인 반복 호출이다. 장시간 실제 스트리밍이나 릴리스 속도로 일반화하지 않는다. 상시 앱·데몬은 유지했고 테스트용 Skiff·격리 WebView2와 예시 서버는 종료했다. 다음 검증은 최신 데몬 양쪽 교체 후 실제 Tailscale 연결 중단·응답 전송, macOS, 공급자 혼합 장기 실행, 실제 IME와 혼합 DPI다.

### C1 고정 작업 패널 · main / bb5e9de 이후 미커밋

- [화면 기준](09-ui-ux.md) · [컴포넌트](design/COMPONENT_GUIDELINES.md). [projects.js](../prototype/projects.js), [workspace.js](../prototype/workspace.js), [codex.js](../prototype/codex.js), [style.css](../prototype/style.css)에 B형 두 줄 세션 목록·입력창과 하단 실행 정보, 대화 보관함을 적용했다. 프로젝트가 없는 대화와 예시는 삭제하지 않았다. 기존 그룹화·권한·테마·수동 너비를 유지한다.
- [panels.js](../prototype/panels.js), [team.js](../prototype/team.js), [remote.js](../prototype/remote.js)는 현재 작업과 실제 이벤트 흐름을 표시한다. 워커 상세는 수신자를 바꾸지 않는다. 공유 대화는 동기화된 기록만 사용한다. Git·브라우저·터미널·DB의 기존 예시 범위는 그대로다.
- [app.js](../prototype/app.js), [docking.js](../prototype/docking.js), [desktop.js](../prototype/desktop.js)는 과거 닫힘 설정을 무시하고 집중 모드에도 작업 패널을 유지한다. 760px 이하는 상하 배치다. 파일 탭은 등록 레포 기준이며 별도 창에서도 메인 창이 목록 조회와 선택을 담당한다. 선택 토큰은 전송하지 않는다. 에이전트 모드에서는 경로를 초안에 참조하고 제한 모드에서는 검증된 파일을 선택한다.
- 확인한 범위는 JS 테스트 6종, 번들 생성, Windows 네이티브 smoke, Chrome 예시 프로필 1366×820·1440×900·1628×860·1920×1080·2560×1440, 탐색기 195px 및 390×844 프레임이다. [native-smoke.js](../prototype/native-smoke.js)에 기존 닫힘 배치, 워커 상세와 초안, 파일 탭 분리·경로 참조·재도킹, 도구 전체 분리 시 작업 요약 유지 검사를 추가했다. Windows 릴리스는 실행 중이던 빌드와 분리해 `out/Skiff-C1/Skiff.exe`와 `out/Skiff-C1.zip`에 생성했다. 테스트 전부터 실행 중이던 일반 데몬 두 개 외에 남은 Skiff 테스트 프로세스는 없었다. 합성 세션과 파일 목록을 사용하므로 실제 공급자 및 파일 조회를 검증한 것은 아니다.
- 다음 검증은 Windows·macOS 실연결에서 권한 전환과 파일 선택, 원격 공유 승인·대화 갱신, 물리 다중 모니터와 혼합 DPI, 실제 한글 IME다. 이번 작업에서 기존 데몬은 종료하지 않았다. 아래 macOS 봇 갱신 지연은 미해결이다.

### C1 프로젝트 통합 탐색기 · main / bb5e9de 이후 미커밋

- [화면](09-ui-ux.md) · [표시 기준](19-remote.md) · [도구](08-workspace-tools.md). [project-groups.js](../prototype/project-groups.js)는 동일한 전체 origin 구성을 호스트 간 자동 그룹화한다. 부분 일치 추천, 컴퓨터 필터, 개별 연결 및 분리 설정을 지원한다. [project.rs](../src-tauri/src/project.rs)와 [remote.rs](../src-tauri/src/host/remote.rs)가 비교용 값을 전달한다. 기기별 기존 데몬이 실행 중이면 새 바이너리를 실행해도 이전 프로토콜을 쓸 수 있다. 양쪽 앱과 데몬을 함께 업데이트해야 한다.
- [connections.js](../prototype/connections.js)에서 기본 저장 범위를 설치 및 등록 프로젝트로 분리했다. 예시 프로젝트 키는 유지한다. 새 도구 탭과 SQL·SSH 승인, 창 분리 복귀는 탐색기 그룹을 실행 대상으로 사용하지 않는다. SSH·터미널은 모의, SQL은 예제 SQLite다. 공유 방에서 로컬 도구로 우회하지 않는다. 원격 DB/SSH 실행, 원격 임의 세션 신설 및 개인 세션 자동 공유는 미구현이다.
- 검증은 node prototype/project-groups.test.cjs, node prototype/tool-scope.test.cjs, 기존 JS 4종, Windows ./desktop.ps1 -Test, Windows·macOS cargo test --locked --offline (각 84 통과, Windows 16개·macOS 18개 제외). Chrome 예시 데이터에서 1366×820, 1440×900, 1920×1080, 2560×1440, 195px 탐색기 폭을 확인했다. 실제 혼합 DPI·다중 모니터는 미검증이다. Windows 일반 빌드는 기존 데몬을 유지하기 위해 ./desktop.ps1 -SideBySide로 생성했다.
- 별도 `node remote-test.cjs claude groups` 실기기 검사에서 두 기기 모두 SSH/HTTPS origin 통합, 호스트 도구 분리, 수동 분리·재연결, 필터 전환, 기기별 제외와 권한 철회를 통과했다. 양쪽 테스트 프로세스 종료와 일반 번들 복원을 확인했다. 기존 Windows 사용자 데몬은 유지했다.
- Windows ↔ macOS Tailscale Claude Code project 검사는 하나의 프로젝트 표시, 양방향 승인과 공유 대화 재동기화를 확인했다. 두 데몬에서 봇 응답이 저장됐지만 macOS의 봇 화면 완료 검사에서 제한 시간을 초과했다. 맥 임시 빌드의 backgroundThrottling 변경도 해결하지 못했고 원복했다. 다음 작업은 macOS 봇 화면 갱신 및 테스트 종료 지연 원인 분리다.

### 2-4 원격 메인 문맥 분리 · main / bb5e9de 이후 미커밋

- [remote.rs](../src-tauri/src/host/remote.rs)에서 공유 이후 동일 공급자의 메인 실행만 재개하고 후속 일반 원격 메시지에 최근 위임 요약을 제한적으로 전달한다. [범위](19-remote.md). 기존 저장소를 마이그레이션할 필요가 없다.
- [remote-smoke.js](../prototype/remote-smoke.js)로 Windows → Tailscale → macOS(호스트 창 종료) 검증. 메인 Claude Code + Claude Code·Codex 워커, Codex 전용, AGY 전용 모두 사전에 메인에만 전달한 임의 문자열 회상, 순차 실행 12, 승인 2건, 기기 제외와 철회 통과. host:: 각 27건, Windows client/scheduler/runs/store 통과. 양쪽 일반 번들 복원, 테스트 프로세스 잔류 없음. 기존 Windows 일반 데몬은 유지했다.
- 역방향 후속 턴과 요약 내용의 모델 회상은 실측하지 않았다. 요약 선택은 DB 단위 테스트로 확인했다. 릴리스 실행 파일에는 재빌드 후 적용된다. 패널 UI는 별도 작업으로 보류했다.

### 혼합 공급자 복구 재검증 · main / bb5e9de 이후 미커밋

- Windows와 macOS 각각 독립 프로필에서 `node multi-host-test.cjs codex --crash` 통과. Codex 검증·종합, Claude Code와 AGY 워커. [크래시용 과제](../prototype/multi-host-smoke.js)에서 지연 명령 실행 요구를 제외하고 실제 파일 내용과 Git 상태로 검증한다.
- 앱 종료 후 첫 레포 반영 직후와 두 레포 반영 후 첫 정리 직후, 각각 DB 기록 전에 데몬을 강제 종료하고 테스트가 같은 프로필로 재기동했다. 부분 병합에서만 통합 테스트 1회 재실행(총 2회, 최종 종료 코드 0), HEAD 중복 변경 없음, 임시 워크트리 정리, 총 5턴, 최종 요약 및 앱 복원 확인. OS 자동 재기동과 작업 중 워커 자체의 복구는 이 테스트 범위 밖이다.
- 양쪽 host:: 테스트 각 26개, Windows client/store/scheduler/runs JS 테스트 통과. 일반 번들 복원 및 양쪽 테스트 잔류 프로세스 없음.


**2026-12-20 인계 시점 (Antigravity / Gemini)** · `main` 기준 커밋 `bb5e9de` 위의 미커밋 변경(기존 멀티 레포 데몬·부분 병합 복구 + 이번 세션의 호스트 공유 체크아웃 잠금·3단계 실패 전파·원격 메인 위임·실연결 검증 추가)을 보존한 상태다. 미추적 파일 `src-tauri/src/host/multi.rs`, `prototype/multi-host-smoke.js`, `multi-host-test.cjs` 포함. **로드맵 2-4(무인 오케스트레이션) 통과 기준 1~4번을 구현하고 오프라인·실연결 검증을 마쳤다.** [다음 작업](#next)을 확인한다.

### 2-4 통과 기준 완료 · 호스트 잠금·부분 병합 복구·무창 5워커·원격 메인 위임 (2026-12-20)

- **공유 체크아웃 잠금 호스트 이전 및 3단계+ 후속 작업**: [host.rs](../src-tauri/src/host.rs)에 프로젝트별 `checkout_locks`를 두고 `turn`·`follow`·`advance`에서 공유 체크아웃 쓰기를 호스트가 직렬화한다. `follow`는 공유 체크아웃 쓰기 잠금이 있을 때 `after: []`(무순서 독립 쓰기) 등록을 허용한다. 선행 실패·중단 또는 동기 실패로 `skipped`가 발생하면 `advance()`를 재진입해 3단계 이상 후속 작업과 대기 `finale`가 멈추지 않게 했다. `cancel`은 대기 중 `follows`도 취소·전파하고, `resume`은 `waiting` 상태를 반환해 [client.js](../prototype/client.js)·[codex.js](../prototype/codex.js)가 대기 중 워커를 조기 중단 처리하지 않게 했다. [team.js](../prototype/team.js)는 순서가 없는 공유 체크아웃 워커도 호스트 `follow`로 넘기고, 대기 중 `stopMember` 취소 시 호스트 `cancel`을 함께 보낸다.
- **데몬 기반 멀티 레포 부분 병합 복구**: [multi.rs](../src-tauri/src/host/multi.rs)·[daemon.rs](../src-tauri/src/host/daemon.rs)·[host.rs](../src-tauri/src/host.rs)의 `recovering` → `recover_multi()` → `commit_multi(..., true)` 경로에 3개 시나리오(`after-advance`, `after-finish` 정리 전용 재테스트 생략, `drift-holds` 외부 변경 보류) Rust 단위 테스트를 추가했다.
- **다른 PC에서의 메인 지시(원격 메인 위임)**: [remote.rs](../src-tauri/src/host/remote.rs)가 공유 프로젝트 방(`workspace.agent == true`, `tier == 2`)의 위임 의도 지시를 호스트 데몬에서 직접 계획(도구 끔, JSON 검증, 의존성 DAG 위상 정렬, 공급자·모델 환각 차단) → `tier: 2`(승인 요청)·`worktree: false`·동일 프로젝트 범위 고정 워커 순차 실행(`checkout_locks` 직렬화) → 결과 종합까지 창 없이 수행한다. 봇 방(`b:`, `workspace: null`)·제외 범위·미페어링 기기는 기존과 동일하게 차단되고 `git`·`finale`·권한 상향(`acceptForSession` 등)은 거부된다. `active_turns`의 세션당 1개 제약을 유지하면서 `delegated_active`로 자식 `worker_run`의 원격 `answer`·`cancel`을 부모 `(main_run, sid)`와 공유 시작점(`seq > start`) 범위로 검증하고, `recover_turns()`가 데몬 강제 종료 시 미종료 원격 워커도 `host_interrupted`로 닫는다. [remote.js](../prototype/remote.js)는 원격 워커 노드를 왼쪽 타임라인으로 표시하고 `sync()`가 256건 초과 이벤트를 `seq` 기준으로 끝까지 페이징하게 수정했다.
- **실연결 검증 (별도 테스트 프로필·임시 레포, 2026-12-20)**:
  - **1·3번 (공유 체크아웃 3단계 체인 + 무순서 독립 쓰기 무창 실행)**: Windows에서 `node chain-test.cjs claude --shared` 통과 (`claude` `haiku`). `w1` 실행 중 창 종료 → `w2(→w1)`·`w3(→w2)`·`w4(무순서 공유 잠금)`가 창 없이 완료, SQLite `events` `seq` 구간 완전 비중첩 및 `step1.txt=s1`, `step2.txt=s1+s2`, `step3.txt=s1+s2+s3`, `indep.txt=w4` 확인, 재열기 후 중복 실행 0건(`follow` 턴 3회).
  - **2번 (멀티 레포 부분 병합 크래시 복구)**: Windows에서 `node multi-host-test.cjs claude --crash` 통과 (`claude` + `antigravity` 혼합). 첫 레포 `advance` 직후와 `finish` 정리 도중 데몬 `SIGKILL`·재시작 2회 → 적용된 두 레포 HEAD 불변(중복 병합 없음), `recoveries === 2`, `testRuns === 2`(정리 단계 재시작 시 재테스트 생략), 워크트리 4개 정리, 재열기 복원 통과.
  - **4번-A (창 닫은 워커 5개 시나리오)**: Windows에서 `node chain-test.cjs claude --five` 통과 (`claude` `haiku` + `antigravity` `gemini-4-neon-high` 혼합). 1차에서 `w1` 실행 중·`w4` 실패·`w5` 중단 상태에서 창 종료 → 데몬이 `w1~w3` 완료 후 병합 보류. 2차 재열기에서 `w4` 수정 후 재개 직후 창 종료 → 데몬이 창 없이 `w4·w5` 완료→5개 워크트리 통합→메인 검증 1회→`main` 병합→워크트리 6개 정리 완료. 3차 재열기에서 `w1~w3` 1회·`w4~w5` 2회 실행 및 병합 보고 1건 복원 확인.
  - **4번-B (다른 PC에서의 메인 지시)**: Windows ↔ macOS 실기기 Tailscale 구간에서 `node remote-test.cjs claude delegate` 통과 (`claude` `haiku`). Mac 창을 페어링 직후 닫은 상태에서 Windows가 Mac 공유 프로젝트에 2-워커 순차 지시 전송 → 중복 `commandId` 차단, 금지 명령(`put`/`enable`/`share`/`git`/`finale`/비공유 세션) 차단, Mac 헤드리스 데몬이 워커 1·2를 `tier: 2`로 생성, 재접속 후 워커 1 승인 카드 복원 및 워커 1·2 원격 승인 → Mac 디스크 `order === "12"`, `workers === 2`, `approvals === 2`, 기기 범위 제외 및 키 철회 확인.
- **오프라인 회귀 검증**: Windows·macOS 양쪽에서 `bundle.cjs`, `client`/`store`/`runs`/`scheduler` JS 단위 테스트, Rust `cargo test`(Windows 82 통과·16 제외, macOS 82 통과·18 제외; 신규 4건 추가), Windows `./desktop.ps1 -Test`·`./desktop.ps1 -ExitTest` 2회, 일반 번들 복구, `git diff --check` 통과. 테스트 전후 양쪽 `skiff`/`skiffd` 프로세스와 TCP 45463 리스너 잔류 없음. 릴리스 패키지는 갱신하지 않았다.
- **미검증 범위**:
  - 이 세션 중 Codex CLI 구독 한도가 소진 상태(5시간 100.0%, 주간 98.0%)여서 신규 실연결 4종은 `claude`·`antigravity` 조합으로 검증했다. Codex 한도 회복 후 `chain-test.cjs codex --shared/--five`, `multi-host-test.cjs codex --crash`(3공급자 혼합), `remote-test.cjs codex delegate` 재확인 여지가 남아 있다.
  - macOS는 오프라인 전체(JS + Rust 82건)와 원격 메인 위임의 헤드리스 호스트 역할을 실연결로 검증했다. macOS 쪽 `chain-test.cjs --shared/--five`, `multi-host-test.cjs --crash`, `desktop.ps1 -Test` 단독 재실행 및 릴리스 빌드는 이번에 생략했다.
  - 원격 메인 위임은 현재 공유된 단일 프로젝트의 공유 체크아웃·`tier: 2`(승인 요청) 범위다. 원격에서 멀티 레포 팀 생성이나 `tier: 4` 자동 워크트리 병합은 의도적으로 열지 않았다.

### 2-4 멀티 레포 무인 진행

- [실행 안내](../desktop-guide.md) · [구현 및 검사](19-remote.md#멀티-레포-실행). 계획과 Git 배치 준비, 최초 테스트 명령 승인은 창에서 완료한다. 다음으로 [team.js](../prototype/team.js)가 로컬 multi 요청을 저장하고 [multi.rs](../src-tauri/src/host/multi.rs)가 의존성에 따라 워커를 시작한다. 변경 검증, 실제 통합 테스트, 레포별 적용·정리, 결과 종합까지 skiffd가 진행한다. 다시 열면 app.js와 codex.js가 창의 재분배를 막고 기존 실행과 보고를 복원한다.
- 실연결 범위는 Windows와 macOS 각각 Codex·Claude Code·Antigravity, 임시 레포 2개, 같은 공급자 워커 2개다. 첫 워커 실행 직후 실제 창을 닫았다. 창 없이 후속 워커, 레포별 검증 2회, node probe.js의 contract passed와 종료 코드 0, 두 HEAD 파일, 최종 요약까지 확인했다. 재접속 후 실행은 총 5회 그대로였고 병합 보고 2건, 테스트·종합 각 1건과 워크트리 4개 정리를 검사했다. 첫 점검에서 요약 대화와 Git 작업 소유자 ID를 혼동한 등록 오류를 수정했다.
- 추가 검증: Windows와 맥 모두 Claude Code --fail에서 실제 계약 검사 종료 코드 1, 두 원본 브랜치 미변경, 다시 열어 보류와 로그 복원 확인. 이어서 양쪽 성공 경로 재통과. Rust 각각 78건 통과(Windows 16건, 맥 18건 제외), JS runs·client·store·scheduler 및 Windows Native·ExitTest 2회 통과. 맥 일반 Native는 처음 두 SSH 실행에서 빌드 후 상세 오류 없이 코드 1, 별도 로그를 남긴 재실행 두 번은 Native checks passed(마지막 프로세스 코드 0). 초기 실패 원인은 미확인. 일반 번들 복구, 양쪽 PID 전후 비교에서 테스트 관련 잔류 프로세스와 TCP 45463 리스너 없음. 릴리스 패키지 갱신은 하지 않았다.
- 주의: 최초 계획 생성과 워크트리 준비 전 종료, 실제 업무용 승인 창 조작, 사용자 입력 대기, 멀티 레포 실행 중 데몬 강제 종료 및 일부 병합 후 복구는 이 실연결 검사에 포함되지 않는다. 기존 partial smoke는 창 기반 복구 경로만 검사한다. 실연결은 별도 임시 프로필의 고정된 테스트 스크립트로 수행한다. 기기 간 원격 팀 생성은 후속이다.

### 2-4 후속 등록과 검증 턴 재접속

- [team.js](../prototype/team.js)와 [scheduler.js](../prototype/scheduler.js)에서 후속 실행 ID를 저장하되 데몬이 등록을 확인하기 전에는 다음 워커나 통합에 넘기지 않는다. 등록 요청은 동일 ID로 최대 3회 재시도한다. 선행 작업이 끝나면 창에서 같은 ID로 실행을 이어받을 수 있다. 통합 등록 응답이 없으면 원래 ID로 조회하고 통신 오류만으로 새 통합을 만들지 않는다. 같은 체크아웃에 순서가 없는 쓰기가 있으면 창의 잠금을 유지한다.
- [chain-test.cjs](../chain-test.cjs)와 [chain-smoke.js](../prototype/chain-smoke.js)의 `--rejoin`은 첫 follow 거절, 저장 뒤 follow·finale 응답 유실을 앱에서 주입한다. [빌드·실행](19-remote.md#2-4-진행-상태). 임시 단일 레포·독립 워크트리에서 W1 실행 도중 실제 앱을 닫고 W2 완료 후 검증 도중 다시 열어 이어가기 지시를 보낸다. 데몬 DB의 등록 수, 실행 수, Git 파일, 검증 요청·응답 한 쌍, 병합 보고 한 건과 워크트리 세 개 정리를 검사한다.
- 최종 검증: Windows와 macOS에서 각각 Codex·Claude Code·Antigravity로 `node chain-test.cjs <provider> --rejoin` 6개 조합 통과. Windows·맥 Native, Windows ExitTest 2회, JS scheduler·client·store·runs, 일반 번들 재생성과 git diff --check 통과. 테스트 전후 PID 비교에서 양쪽에 새로 남은 관련 프로세스와 TCP 45463 리스너 없음. 릴리스 패키지는 갱신하지 않았다.
- 한계: 3단계 이상 의존성과 공유 체크아웃의 선후 관계는 JS 단위 검사 범위다. 실연결은 독립 워크트리 워커 2개다. 영구 단절, 등록 도중 데몬 강제 종료, 여러 레포 무인 병합, 원격 기기에서 팀 지시는 이번 실연결 범위 밖이다.


### 2-4 통합·병합 데몬 이전 (Claude Code, 2026-12-20)

- 팀 Git 단계를 Tauri 명령 `team_git`에서 호스트 `git` 명령으로 옮겼다([team.rs](../src-tauri/src/project/team.rs) `step`). 배치는 데몬 한 곳에만 있고, 다시 연 창은 데몬 메모리에 남은 자기 배치를 이어 받는다. `team_git` Tauri 명령은 지웠다.
- 레포 하나인 독립 워크트리 팀은 호스트 `finale`가 워커 완료 → 통합 → 메인 검증 턴 → 병합을 창 없이 진행한다([host.rs](../src-tauri/src/host.rs)). 실패·미통과·충돌은 held로 창에 넘기고, 충돌은 기존 해결 흐름, 나머지는 이어가기 때 새 기록으로 재시도한다. 데몬 재시작 중이던 통합은 held가 된다. 창은 상태를 읽고 검증 턴을 통합 대화에 붙인다([team.js](../prototype/team.js) `armFinale`·`awaitFinale`, [codex.js](../prototype/codex.js) `attachRun`). 원격 기기는 `git`·`finale`을 보낼 수 없다. [설계](19-remote.md#2-4-진행-상태)
- 검증: Windows·macOS Rust 각 76건 통과(통합 1건 추가: 변경 없으면 바로 병합, 변경 있으면 검증 턴 1회 후 미통과 보류, 워커 실패 시 Git 전 보류, 재시작 시 보류, 원격 기기 거부), JS client·store·runs·scheduler, 양쪽 Native, Windows ExitTest 2회 통과.
- 실연결(임시 레포·테스트 프로필): `node chain-test.cjs claude`가 Windows·macOS 모두 통과했다. w1 실행 중 앱 종료 → 창 없이 w2 시작·완료 → 검증 턴 1회 → main 병합까지 다시 열기 전에 확인했고, 다시 연 창에서 워커 재실행 없이 병합 보고 1건, 워크트리 3개 정리. 회귀: macOS `five-test.ps1` 통과(실패·중단 → 보류 → 재개 → 호스트 병합 1회, 워크트리 6개 정리). Codex 한도가 풀린 뒤 Windows `five-test.ps1`, Windows·macOS `node chain-test.cjs codex`, macOS `node chain-test.cjs antigravity`도 통과했다.
- 실패와 수정: 첫 맥 실행은 통합 기록이 없었다. 창이 후속 워커 등록 직전에 통합을 확인해 그 워커를 놓쳤고 앱이 다음 주기 전에 닫혔다. 등록 순서를 바꾸고 테스트가 호스트 확인을 기다리게 했다. Windows Codex는 이번 작업 중 사용 한도에 도달해(w1 오류 "사용 한도에 도달했습니다") Codex 실연결과 Windows `five-test.ps1`은 다시 돌리지 못했고 chain-test에 공급자 인수를 추가해 Claude Code로 검증했다.
- 관찰: Windows에서 호스트 단위 테스트를 병렬로 돌릴 때 테스트의 준비용 git이 간헐적으로 STATUS_CONTROL_C_EXIT(0xC000013A)로 끝났다. 코드에서 Ctrl+C를 보내는 곳은 찾지 못했다. 준비 단계만 재시도하게 했고 이후 5회 연속 통과. 배포 데몬은 콘솔이 없는 프로세스라 같은 경로는 아니지만 원인은 미확인이다.
- 당시 미검증(최신 검증은 상단 참조): Windows AGY chain-test, 창 없는 충돌 해결, 여러 레포 팀의 창 없는 교차 테스트·병합, 창 없는 최종 종합, 검증 턴 도중 창을 열어 붙는 경로의 실연결, 다른 PC에서 메인 지시.

### 2-4 최소 경로 · 창 없이 다음 워커 시작 (Claude Code)

- 호스트 [host.rs](../src-tauri/src/host.rs)의 `follows` 테이블과 `follow` 명령, `advance`가 선행 실행이 모두 결과로 끝나면 후속 워커 턴을 한 번만 시작한다. 선행 턴 종료와 데몬 시작 때 판단한다. 선행 실패·중단이면 실행하지 않고 그 실행에 오류 `done`을 남긴다. [team.js](../prototype/team.js)는 쓰기 잠금이 없는 워커(독립 워크트리)만, 선행이 모두 호스트 턴을 받은 뒤 등록한다. 창이 떠 있으면 같은 `follow`를 보내 그 실행에 붙으므로 JS가 따로 분배하지 않는다. [codex.js](../prototype/codex.js) `attachFollow`가 다시 연 창에 데몬이 시작한 실행을 복원한다. [설계](19-remote.md#2-4-진행-상태)
- 같이 고친 문제: 창이 닫힌 동안 끝난 워커의 배치 실행을 다시 연 창이 복원하면 워커 보고(`assignmentReport`)가 비어 통합 검증이 HOLD했다. 복원 전에 배치 표시를 기억해 보고를 남긴다.
- 원격 smoke와 양방향 테스트는 공급자와 공유 방식을 따로 받는다(`node remote-test.cjs codex project`). 인수가 없으면 이전처럼 Codex는 개별 공유, 나머지는 컴퓨터 공유다.
- 검증: Windows·macOS Rust 각 75건 통과(16·18건 제외, 후속 워커 1건 추가: 한 번 시작, 모든 선행 대기, 실패 시 건너뜀, 재시작 후 시작), JS client·store·runs·scheduler, 양쪽 Native, Windows ExitTest 2회 통과.
- 실연결(임시 레포·테스트 프로필): Codex 컴퓨터 공유 경로 Windows ↔ macOS 양방향 통과(일회용 코드, 접근 제한, 승인 대기 중 재접속 후 승인 1회, 명령 1회, 양쪽 기록 일치, 공유 봇, 기기별 제외, 해제 후 거부). [chain-test.cjs](../chain-test.cjs) Windows·macOS 통과: w1 실행 중 앱 종료 시 w2는 대기, 창 없이 데몬이 w2를 시작·완료, 다시 연 창에서 w2 대화 1회 복원, 이어가기로 재실행 없이 병합 1회, w2 세션 실행 1개. Windows 첫 실행은 위 보고 문제로 병합 검증에서 멈췄고 수정 후 통과했다. 회귀: Windows `five-test.ps1` 통과, Windows·macOS `daemon-test.cjs codex` 6단계 통과. 테스트 뒤 양쪽 모두 테스트 앱·데몬·WebView 잔류와 TCP 45463 리스너가 없었다. 사용자 배포본 데몬(out/Skiff-Daemon)은 건드리지 않았다. 이번 작업 시간대의 skiff-restart-* 임시 폴더는 Windows 휴지통과 맥 휴지통으로 옮겼다.
- 화면 경로 주의: 메인 분배(`dispatchMain`)는 같은 레포 안의 의존 작업을 공유 체크아웃(쓰기 잠금)으로 돌리므로, 화면에서 후속 시작이 적용되는 경우는 레포가 다른 의존 작업(독립 워크트리)뿐이다. chain-test는 같은 레포에 독립 워크트리와 의존을 직접 지정해 이 경로만 검사한다.
- 미검증: Claude Code·AGY 워커의 후속 시작, 선행 여러 개와 실패 전파의 실연결, 공유 체크아웃(쓰기 잠금) 워커, 창 없는 통합 검증·병합·재시도, 다른 PC에서 메인 지시. 기존 개별 공유 기본 경로(`remote-test.cjs codex`)는 이번에 다시 돌리지 않았다.

### 2-3 데스크톱 원격 작업과 페어링

- 컴퓨터 공유 빌드 검증은 Windows·macOS Rust 각 74건 통과(16·18건 제외), 양쪽 Native, Windows ExitTest 2회, JS client·store·runs·scheduler 통과. 테스트 후 새로 남은 관련 프로세스와 45463 리스너 없음. 기존 앱이 사용 중인 배포 폴더는 그대로 두고 Windows는 out/Skiff-Computer.zip에 패키징했다. 맥 빌드는 별도 테스트 복사본 out/Skiff.app에 있다. 실사용 프로필의 실행 중인 앱과 데몬은 교체하지 않았다.

- main 작업 트리의 src-tauri/src/host/remote.rs, host.rs, prototype/remote.js, client.js, projects.js, app.js가 대상이다. [연결 방법](../desktop-guide.md)과 [설계·검사 절차](19-remote.md)를 먼저 읽는다. 이전 데몬을 사용 중이면 작업 완료 후 새 바이너리로 교체한다.
- 컴퓨터 단위 공유(기본 꺼짐)로 변경했다. 왼쪽 호스트에서 공유 후 상대편은 컴퓨터 추가에 일회용 코드만 붙여 넣는다. 프로젝트와 봇은 기존 탐색기에서 컴퓨터 이름으로 구별한다. 프로젝트는 승인 요청 이상 레포별, 봇은 프로필 지침을 사용하는 대화 전용이다. 로컬 개인 세션과 공유 세션은 별개다. 컴퓨터 전체에서 제외한 항목은 기기별 설정으로 다시 열 수 없다. 이전 개별 대화 공유는 별도로 해제한다. 수신 의사는 저장하며 기기 해제는 이미 실행 중인 명령을 중단하지 않는다.
- 실제 Windows ↔ macOS 양방향으로 Claude Code·AGY는 새 프로젝트 공유 대화에서, Codex는 기존 개별 공유에서 명령을 실행했다. 세 공급자 모두 공유 봇 답변을 양쪽에서 확인했다. Claude Code 첫 봇 검사는 맥 화면 확인이 시간 초과됐고 이벤트와 UI 단언을 분리한 재검사에서 통과했다. 마지막 Claude Code 검사에서 기기별 봇 제외 후 목록·직접 sync 차단과 프로젝트 유지를 검증했다. Chrome 샘플 390·600·980·1440px 공유 설정·저장 전환과 프로젝트·봇 입력 영역에 가로 넘침이 없었다.
- 별도 Skiff 계정 없이 호스트 공급자 로그인을 사용한다. 미검증은 실제 Tailscale 인터페이스가 늦게 올라오는 재부팅과 장시간 네트워크 전환이다. 자동 기기 탐색, 프로젝트·봇별 여러 공유 스레드, 원격 봇 루틴 및 실제 레포 도구 연동은 후속이다. 기존 로컬 봇 예시 대화는 그대로다.
- remote-test.cjs와 prototype/remote-smoke.js에서 실제 Windows ↔ macOS 양방향으로 Codex, Claude Code, AGY 각각 검증했다. 두 앱의 공유 목록, 원격 입력창 전송, 같은 명령 ID 중복 방지, 승인 대기 중 대화 재열기, 원격 승인, 호스트와 원격 화면의 결과, 명령 1회 실행을 확인했다. 잘못된 코드·코드 재사용·비공유 세션·설정 변경·해제한 키의 접근은 거부됐다. 테스트 프로필과 임시 레포를 사용했다. SSH는 실행 및 초대 코드 전달에만 쓰고 서비스 데이터는 Tailscale로 전달했다.
- 390·600·980·1440px Chrome 샘플에서 호스트 목록과 대화·승인 영역의 가로 넘침이 없음을 확인했다. 실기기 QR 스캔, 모바일, WAN 장기 단절, 대용량 이력 및 실제 업무용 레포는 미검증이다. 기기 키는 사용자 호스트 DB에 있어 OS 키체인 이관 검토가 남아 있다. Tailscale Serve 대신 데스크톱 직접 연결을 적용했다.
- 이전 개별 공유 회귀 검사는 Windows와 macOS Rust 각 73건 통과(16건·18건 제외), 양쪽 Native, Windows ExitTest 2회, JS client·store·runs·scheduler 통과. 활성 세션 중복 방지 인덱스는 이전 작업 복구 뒤 생성한다. 기본 smoke에서는 새 WebView와 호스트 DB를 같은 임시 프로필에 둔다. 양쪽 릴리스 빌드 완료. 테스트 후 양쪽 모두 관련 잔류 프로세스와 TCP 45463 리스너가 없었고 Tailscale Serve 설정도 없었다.
- 다음은 2-4 무인 오케스트레이션이다. 원격에서 워커를 지시하는 기능과 모든 창이 닫힌 상태의 분배·통합·재시도를 분리해 검증한다.

### 2-2 후속 · 데몬 재시작과 충돌 처리

- src-tauri/src/host.rs의 active_turns와 host/daemon.rs가 데몬 재연결과 중단 처리를 담당한다. 재시작 시 완료 기록이 있는 작업은 유지하고 미완료 작업은 한 번만 종료한다. 대기 승인은 만료한다. 프로세스를 그대로 되살리거나 과거 명령을 재전송하지 않는다.
- prototype/codex.js, workspace.js, app.js는 부분 답변과 활동을 복원하고 이어가기 초안을 제공한다. 직접 검토·전송하면 같은 공급자 세션에서 새 턴으로 이어간다. 기존 초안과 참조는 보존한다.
- prototype/store.js가 IndexedDB의 마지막 공통 값으로 독립적인 변경을 병합한다. 양쪽의 같은 항목 변경은 선택 전까지 보류하고 호스트는 오래된 쓰기·삭제를 묶음 단위로 거부한다. [복구 원리와 검증 절차](19-remote.md)
- 새 검사 경로는 daemon-test.cjs, prototype/daemon-smoke.js, prototype/store.test.cjs다. 이전 4회 실행 절차에 재시작 후 대화 연속성 및 작업 사본 충돌, 앱을 유지한 채 승인 중 데몬 강제 종료 검사를 추가했다.

- Windows·macOS에서 Codex, Claude Code, AGY 각각 6회 앱 실행 통과. 데몬 강제 종료 후 동일 공급자 세션에서 테스트용 후속 답변을 받았고 hold 명령은 1회만 실행됐다. 승인 대기 중 재시작 시 이전 승인이 만료되고 대상 명령이 실행되지 않았다. 실연결은 임시 프로젝트에서 수행했으며 실제 업무의 의미적 완결성까지 검증하지 않았다.
- 각 조합에서 초안 동시 변경, 오래된 삭제 거부, 앱 버전 선택, 호스트 단독 변경 반영을 확인했다. 이후 선택 도중 값 변경 방어를 보완해 JS 및 Chrome 예시 1440·980·600px에서 재확인했다. Rust 각 70건 통과(Windows 16·macOS 18 제외), 양쪽 Native 및 릴리스 빌드, Windows ExitTest, JS client·runs·scheduler·store 통과. 테스트 잔류 없음.
- 남은 범위는 대형 문서와 저장 용량 부족, 장기 오프라인, 실제 원격 기기 간 편집, 전원 차단, 멀티 레포 무인 병합이다. 앱이 닫혀 있을 때 다음 워커 분배는 진행되지 않는다.

### 2-2 로컬 데몬과 대화 복원 이전 검증

- 앱과 같은 폴더에 skiffd를 배포한다. 구현은 src-tauri/src/skiffd.rs, host/daemon.rs, host.rs, reaper*.rs에 있다. 앱만 닫으면 진행 중인 턴은 계속된다. 데몬 자체를 종료하면 추적 중인 자식을 정리한다. [구조와 재현 절차](19-remote.md)
- prototype/client.js와 codex.js는 기존 실행에 재접속한다. workspace.js, markdown.js, projects.js는 실제 답변과 작업 상태를 분리하고 실패한 명령을 기본으로 펼친다. 재접속 후 실제 완료 시각이 없으면 소요 시간을 생략한다. Codex 프로젝트 답변 스트리밍과 숨김 WebView 시간 갱신을 수정했다.
- Windows와 macOS에서 Codex, Claude Code, AGY 각각 네 번 앱을 실행해 부분 답변, 시간 갱신, 중복 데몬 거부, 기존 대화와 승인 복원, 창이 닫힌 동안 완료된 결과를 확인했다. macOS는 별도 작업 사본에서 숨김 WebView DOM을 확인했다. Chrome 샘플은 1440×850, 980×850에서 확인했다.
- Windows Codex의 notConfigured는 사용자 설정에 이미 준비된 샌드박스를 지정해 해결했다. 테스트 전용 옵션 제거 후 기본 설정으로 부분 답변 25개, 시간 값 8개 및 재접속 검사를 통과했다. Windows 배포본을 다시 빌드했다.
- 양쪽 Rust 각 68건 통과(Windows 16건, macOS 18건 제외), 양쪽 Native, Windows ExitTest, JS client·runs·scheduler 통과. Claude 자식 잔류 보완 후 양쪽에서 두 번 연속 정리 통과. macOS 세 공급자 SIGKILL 포함, 최종 테스트 잔류 없음.
- 창이 없을 때 다음 워커 분배·통합·병합은 진행되지 않는다. 데몬 자체 종료 후 턴 복구, 장시간 연결, 대형 이력, 감시 간격보다 빠른 자식 분리는 추가 검증이 필요하다.

### 프로젝트 실행 정책

- 새 레포의 기본값은 **자동 승인**이다. 승인 요청·자동 승인·전체 액세스와 별도 계획 토글을 사용한다. 기존 상한, 파일 선택 작업과 대화 ID는 유지한다. 공급자 정책을 따르며 추가 안내나 외부 경로 제한 설정은 넣지 않는다. [권한과 저장](13-permissions.md)
- AGY는 같은 전용 프로필에서 모드를 전환한다. 이전 Skiff 설정과 일치할 때만 일괄 명령 확인 규칙을 제거한다. 사용자 규칙과 대화 DB를 보존한다. 구형 기본 프로필 대화는 자동 승인·전체 액세스로만 재개 가능하다.
- 중단한 독립 워크트리 작업은 메인에서 재개한다. 완료된 워커와 이미 반영한 레포를 재사용하고 통합 검증을 다시 수행한다. [복구 조건](05-agent.md)

### 검증과 한계

- 커밋 전 재검사에서 번들, runs, scheduler, Rust 51건(기본 제외 15건), Windows 두 화면의 desktop.ps1 -Test 및 -ExitTest 두 차례 종료 검사를 통과했다.
- 이전 실연결에서 세 공급자의 모드 전환과 앱 종료 후 대화 복원, 일반 편집·명령 9개 조합, 경계 동작 27건을 확인했다. AGY 보완 후 세 모드에서 다시 확인했다. [명령과 결과표](17-agent-connections.md)
- 경계 검사 중 전체 액세스 첫 시도는 선택 세션 변경으로 무효 처리하고 새 프로필로 재실행했다. 이후 모드별 WebView 경로 분리는 문법만 확인했다. 기존 AGY 기본 프로필 재개, 사용자별 권한 규칙 실연결, 보호 경로와 대량 삭제는 미검증이다.

## 다른 에이전트에서 이어가기

[Claude Code](../CLAUDE.md)와 [Antigravity / Gemini](../GEMINI.md)에서 같은 저장소를 연다. 시작 지침이 자동으로 로드되지 않으면 다음 요청을 전달한다.

> AGENTS.md와 docs/HANDOFF.md를 읽고 Git 상태를 확인해 줘. HANDOFF의 "다음 작업"을 위에서부터 진행하고, 항목마다 검증 결과와 미검증 범위를 기록해 줘.

Skiff 안에서 실연결된 공급자는 Codex(App Server), Claude Code(공식 Agent SDK 연결 파일), Antigravity(`agy acp`) 셋이다(2026-12-18). 각 CLI의 설치·로그인과 tools 폴더 준비는 [연결 문서](17-agent-connections.md)에 있다. 다른 PC에서는 설정 › 에이전트에서 로그인 상태를 먼저 확인한다. Git으로 프로젝트 등록 정보, CLI 로그인, 대화 세션, 대기 중인 제안을 옮기지 않는다.

<a id="next"></a>
### 다음 작업

[앱 로드맵](10-roadmap.md)과 [도구별 요구사항](08-workspace-tools.md)에 따라 Phase 5의 남은 DB 드라이버부터 검토한다. [Lab](20-lab-validation.md)의 별도 레포를 사용한다. UI 조작과 메인·워커의 도구 호출은 한 호스트와 같은 권한 판정을 사용하고, 에이전트는 사용자 탭을 닫은 상태에서도 작업할 수 있어야 한다.

1. **Phase 5 DB 후속**. PostgreSQL의 외부 서버 TLS와 인증 관리, MySQL·MariaDB, 분리 창 지원을 검토한다. 변경과 DDL은 별도 정책을 적용한다.
2. **Phase 6 브라우저**. 화면 마킹과 첨부를 보존한다. 메인·워커에는 독립된 페이지와 세션으로 이동·입력·검사·캡처를 제공한다. 사용자 로그인과 입력 제어는 명시적 인계가 필요하다.

#### 이전 단계에서 남은 별도 작업

1. **2-5 모바일 PWA ([설계](19-remote.md#모바일-구조-pwa로-시작-iosandroid로-옮길-수-있게), [15 모바일](15-mobile.md))**: 데몬이 내려주는 모바일 웹 클라이언트(세션 목록, 대화 보기, 기존 세션 지시·원격 메인 위임, 승인·거절·질문 답, 중단)와 HTTPS(`tailscale serve`)·WebCrypto 기기 키·푸시 요약 알림 경로를 설계·구현한다.
2. **선택적 보강** 두 OS에서 Codex 공유 체크아웃 및 5워커 교차 검증, macOS → Windows 원격 후속 대화 검증.
3. **릴리스 패키징**: 사용자 요청 시 Windows·macOS 일반 릴리스 빌드(`desktop.ps1`)와 배포 데몬(`out/Skiff-Daemon`) 갱신을 진행한다.

**기본 회귀 검사** · 저장소 루트에서 실행한다. smoke와 릴리스 빌드는 동시에 돌리지 않는다.

~~~powershell
node prototype/bundle.cjs
Get-ChildItem prototype -Filter '*.test.cjs' | ForEach-Object {
    node $_.FullName
    if ($LASTEXITCODE) { throw $_.Name }
}
node tests/native/report.test.cjs
cargo test --locked --manifest-path src-tauri/Cargo.toml
./desktop.ps1 -Test
./desktop.ps1 -ExitTest
node prototype/bundle.cjs
~~~

**2-4 실연결 실행 메모** (다음 세션용)

- Windows: 저장소 루트에서 `SKIFF_RESTART_TEST=1 SKIFF_CHAIN_TEST=1`로 `node prototype/bundle.cjs --smoke` 후 두 변수를 지우고 `cargo build --locked --manifest-path src-tauri/Cargo.toml --features smoke`. `CARGO_TARGET_DIR`를 빌드와 같게 두고 `node chain-test.cjs codex`(claude, antigravity도 가능). 테스트가 실행 때 데몬 모드를 켠다. 원격 양방향은 `node remote-test.cjs <공급자> [room|project]`.
- 맥: 미커밋 소스는 Git push로 가지 않는다. Windows에서 `git ls-files -co --exclude-standard -z`로 고른 파일을 tar로 묶어 SSH로 맥의 별도 테스트 사본(`~/project/skiff22-test`, Git 저장소 아님)에 풀고, 같은 방식으로 빌드한 뒤 `./mac-gui.sh "node chain-test.cjs <공급자>"`로 실행한다(agy 키체인 때문). `CARGO_TARGET_DIR`는 `~/project/skiff/src-tauri/target`.
- 이 PC에서는 사용자 배포본 `out/Skiff-Daemon`의 skiffd가 실행 중일 수 있다. 테스트는 별도 프로필과 smoke 빌드로만 하고 그 프로세스는 건드리지 않는다. 끝나면 일반 번들(`node prototype/bundle.cjs`)로 되돌리고 양쪽 테스트 앱·데몬·45463 리스너 잔류를 확인한다.
- Codex 실연결은 구독 한도에 닿을 수 있다(2026-12-20 한 번 도달). 결과에 "사용 한도에 도달했습니다"가 보이면 코드 문제가 아니다.

실연결은 별도 테스트 프로필과 임시 레포로만 진행한다. 양쪽에서 테스트 전후 PID와 TCP 45463 리스너를 비교하고 기존 앱·데몬을 보존한다. 맥은 [macOS 절차](18-macos.md)를 참고한다. 변경 후 이 문서 상단에 실제 검증 범위와 미검증 항목을 갱신한다.

### 완료한 설계 결정과 검증 이력

1. ~~Git 명령 실행 중과 최종 정리 도중 종료된 작업의 복구를 검증한다.~~ 2026-12-19 보완, 오프라인과 실연결 검증(아래 "Git 단계 직후 종료 복구").
2. ~~AGY 기본 프로필의 공식 세션 이전 지원 여부를 조사한다.~~ 2026-12-19 조사 완료(아래 "AGY 세션 이전 조사"). 공식 이전 기능은 없다. 대신 `agy acp --cli_dir_name`으로 설정만 분리하면 기존 대화를 옮기지 않고 모든 모드에서 이어갈 수 있음을 실연결로 확인했다.
3. ~~`--cli_dir_name` 전환 여부를 결정한다.~~ 2026-12-19 사용자 결정: AGY는 지금 방식(`--app-data-dir skiff-review-v1`)을 유지한다. 이전 기본 프로필 대화는 자동 승인·전체 액세스에서만 이어진다. 다시 검토할 때는 아래 조사와 다른 ADE 비교를 참고한다.
4. ~~**로드맵 1단계(Windows·macOS 로컬 작업) 완료.**~~ 2026-12-19 완료. Windows와 맥 모두 메인 1개와 워커 5개 실연결을 통과했다(아래 "워커 5개 실연결", "macOS 실기기 검증"). 맥 원격 테스트 방법과 1~6단계 기록은 [macOS 문서](18-macos.md)에 있다. 맥 실연결은 `mac-gui.sh`로 실행한다. 남은 맥 미검증은 창 세부(분리 창 상단, 사이드바 접기, 전체 화면, 라이트 테마)와 Finder에서 연 `Skiff.app`으로 한 실연결 대화다.
5. 2-1 호스트 코어, 2-2 독립 데몬, 2-3 데스크톱 페어링을 구현했다. 초기 Serve 제안과 달리 데스크톱은 Tailscale IPv4에 직접 바인딩한다. [현재 연결 방식](19-remote.md)을 기준으로 한다. 별도 Skiff 계정은 도입하지 않았다.

## 이전 작업 기록

### 2026-12-19 · 호스트 코어 2-1 뒤 절반 (Claude Code)

- 변경: 호스트 `docs` 테이블과 `put`·`docs` 명령(키별 최신 값, 리비전, `doc` 이벤트). [store.js](../prototype/store.js)가 메인 창과 분리 창의 저장 항목(작업 공간 스냅샷, 초안, 대기열)을 약 1초 단위로 호스트에 보내고, 시작할 때 호스트와 다른 항목을 모두 보낸다(첫 실행 이전 겸 누락 복구). `localStorage`는 그대로 둔다. 이전 Tauri 명령 `agent_chat`·`agent_answer`·`agent_cancel`을 지우고 `native-smoke.js` 실연결 검사도 호스트 경로로 바꿨다. smoke에 호스트 저장 확인을 더했다.
- 계획과 달라진 점: 창은 동기 `localStorage` 작업 사본과 분리 창 3자 병합을 계속 쓴다. 호스트는 복제본을 가진다. 호스트→창 방향은 2-2 후속에서 추가했다([설계](19-remote.md#진행-순서)).
- 검증: Windows Rust 67 통과(저장 항목 1건 추가), bundle·runs·scheduler, `desktop.ps1 -Test`·`-ExitTest` 통과.
- 실연결(Windows, 임시 샘플): `restart-test.ps1` 4·5·6단계 세 공급자 통과(호스트 경로로 같은 대화 ID 재개·기억, 편집·명령). `five-test.ps1`는 처음 두 번 메인의 통합 검증이 HOLD했다. Antigravity 워커가 `w3.txt`에 CRLF를 붙여 "only w3" 요구와 달랐기 때문이다(호스트 변경과 무관, 모델 출력 차이). 과제 문구에 끝 줄바꿈 허용을 넣고 실패 시 검증 답을 오류에 붙이게 한 뒤 통과했다. 임시 폴더는 휴지통으로 옮겼고 남은 Skiff 프로세스는 없다.
- 맥: Rust 67 통과·18 제외, bundle·runs·scheduler, `desktop.ps1 -Test` 통과(처음엔 SSH 시간 초과로 닿지 않았고 깨운 뒤 실행).
- 미검증: 맥 실연결(호스트 경로).

### 2026-12-19 · 호스트 코어 2-1 앞 절반 (Claude Code)

- 변경: [host.rs](../src-tauri/src/host.rs)·[host/ws.rs](../src-tauri/src/host/ws.rs) 신규(`rusqlite` 번들, `tungstenite`). SQLite `host.db`에 이벤트(`seq`), 명령 기록(`commandId`), 승인(먼저 온 하나, 기기), 호스트 ID. `agent.rs`의 턴 실행을 `agent::chat`(등록 경로만 필요)과 `answer`·`cancel`로 나눴고 `project.rs`에 `registry_path`를 뒀다. 로컬 창은 Tauri IPC `host_connect`(이벤트 채널)·`host_command`로 붙는다. [client.js](../prototype/client.js) 클라이언트 코어(전송 교체 가능, 재접속 시 같은 ID로 재전송, `seq` 이어 받기)로 `codex.js`·`team.js`·`projects.js`·`app.js`의 턴·승인·중단을 바꿨다. `native-smoke.js`에 호스트 턴 `done`·중단 검사를 넣었다.
- 확인한 것: WebView2는 앱 페이지(`http://tauri.localhost`)에서 `ws://127.0.0.1`로의 WebSocket을 연결 전에 막는다. 서버에 접속이 오지 않았다. 그래서 로컬은 IPC, 원격은 WebSocket으로 나눴다([설계](19-remote.md#목표-구조)).
- 검증: Windows Rust 66 통과(호스트 10건 추가: 명령 1회 실행, 재접속 이어 받기, 먼저 온 승인, 재시작 시 승인 만료, 턴 `done`, 토큰, Origin, 소켓 재생), bundle·runs·scheduler, `desktop.ps1 -Test`·`-ExitTest` 통과. 맥 Rust 66 통과·18 제외, bundle·runs·scheduler, `desktop.ps1 -Test` 통과.
- 실연결(Windows, 임시 샘플, Codex만): `restart-test.ps1 -Permissions 4 -Provider codex` 통과(편집·명령, 거절 대상 보존). `-Permissions 2 -Provider codex` 통과(파일·명령 승인 거절 후 미실행, 승인 후 실행). 테스트의 `host-test.db`에 턴 3, 응답 4(거절 2·승인 2, 기기 local), 끝나지 않은 명령 0이 남았다. 임시 폴더는 휴지통으로 옮겼다.
- 미검증: Claude Code·Antigravity의 호스트 경로 턴, 앱 종료 후 복원(`restart-test.ps1` 기본 4·5·6단계), 맥 실연결. 디버깅 중 내가 띄운 smoke 인스턴스의 WebView2 하위 프로세스 3개가 남아 프로필을 잡고 있어 그것만 종료했다.

### 2026-12-19 · 원격 연결 설계 (Claude Code)

- 변경: [19-remote.md](19-remote.md) 신규. 지금 구조(실행은 Rust, 상태 원본과 팀 진행은 메인 창 JS·`localStorage`), T3 Code·Paseo·Orca·Codex·Claude Code의 원격 방식 비교, 목표 구조, 프로토콜(`commandId`, `seq`, 먼저 온 승인 하나), 노출과 페어링, 원격 금지 동작, 저장소, 데몬 수명, 2-1~2-5 순서와 통과 근거, 미정 4개, 위험. 문서 지도·로드맵·아키텍처에서 연결했다.
- 검증: 문서만 바꿨다. 코드와 테스트는 그대로다. 다른 ADE 내용은 검색 요약과 공식 문서 링크 기준이며 각 제품을 직접 실행해 보지 않았다.

### 2026-12-19 · macOS 실기기 검증 (Claude Code)

- 변경: [mac-gui.sh](../mac-gui.sh)가 SSH에서 맥 데스크톱 세션(launchd `gui/<uid>`)으로 명령을 실행한다. SSH 세션은 키체인을 열지 못해 agy가 로그아웃 상태로 보였다. `five-test.ps1`·`restart-test.ps1`의 Windows 전용 경로를 나눴고, smoke 빌드는 맥에서 `WEBVIEW2_USER_DATA_FOLDER`로 WebKit 저장소(`profile_identifier`)를 실행마다 나눈다([main.rs](../src-tauri/src/main.rs)).
- AGY 1.6.1: 계획 모드 답을 텍스트 대신 `~/.gemini/<프로필>/brain/<대화 ID>/*.md`에 쓰려 해서 계획이 빈 답으로 끝났다(Windows도 같았다). [antigravity.rs](../src-tauri/src/antigravity.rs) `plan_note`가 그 대화의 노트 파일 쓰기만 허용하고 답이 비면 노트 내용을 답으로 쓴다. 프로젝트 파일 쓰기는 계속 거절한다.
- 검증(맥, 임시 샘플): `live_claude`, `live_antigravity`, `live_review_files`, Codex `live_chat`·`live_project`·`live_create_delete`·`live_agent_approvals_and_sandbox` 통과. `five-test.ps1` 통과(최대 5개 동시, 실패·중단 후 이어서 진행, 병합 1회, 워크트리 6개 정리). `restart-test.ps1` 4·5·6단계 세 공급자 통과. 맥 Rust 56 통과·18 제외.
- 검증(Windows): `live_antigravity` 수정 전 같은 실패, 수정 후 통과. Rust 56 통과·16 제외, bundle·runs·scheduler, `desktop.ps1 -Test`·`-ExitTest` 통과.
- 미검증: 맥 창 세부(분리 창 상단, 사이드바 접기, 전체 화면, 라이트 테마), Finder에서 연 `Skiff.app`의 실연결 대화, Windows에서 `five-test.ps1`·`restart-test.ps1` 수정 후 재실행(경로 처리만 바뀜, 문법 확인).

### 2026-12-19 · AGY 자동 업데이트 창 (Claude Code)

- 증상: Windows 검사(`desktop.ps1 -Test`) 중 Windows 터미널 창에 `agy.exe --version` 시작 오류(0x800700e8)가 떴다. agy의 백그라운드 업데이트가 내려받은 파일을 검증하려고 띄운 창이다.
- 수정: [antigravity.rs](../src-tauri/src/antigravity.rs)의 모든 agy 실행과 [agent.rs](../src-tauri/src/agent.rs)의 AGY 로그인 상태·로그인에 `AGY_CLI_DISABLE_AUTO_UPDATE=true`. 다른 ADE 비교와 단점은 [연결 문서](17-agent-connections.md)에 있다.
- 검증: Rust 54 통과. 이 설정으로 `agy usage --json`을 실행하는 동안 `--bg-updater`·`--version` 하위 프로세스가 생기지 않았다. 다만 그 전에 원인 조사로 설정 없이 `agy --version`, `--help`, `update --help`를 실행하면서 대기 중이던 업데이트가 적용돼 이 PC의 agy가 1.6.0에서 1.6.1로 바뀌었다(이전 파일은 `agy.exe.*.old`로 남음). 그래서 설정 없이 실행했을 때와의 비교는 하지 못했다.

### 2026-12-19 · 워커 5개 실연결 (Claude Code)

- 추가: [five-test.ps1](../five-test.ps1), [five-smoke.js](../prototype/five-smoke.js). 임시 Git 저장소 하나에 Codex 메인과 워커 5개(Claude Haiku 2, AGY Neon High 2, Codex 1)를 독립 워크트리로 실행한다. w4는 없는 모델로 실패시키고 w5는 실행 중 중단한다.
- 1차 결과: 동시 실행 최대 5개, 완료 3·실패 1·중단 1, 병합 보류. 그러나 팀이 `failed`로 끝나 재개할 수 없었다. 첫 실행에서 워커 실패로 병합을 보류하면 재개 불가 상태가 되던 버그다.
- 수정: [team.js](../prototype/team.js)에서 워커 실패·중단으로 병합을 보류하면 `interrupted`로 남겨 재개할 수 있게 했다. 워크트리는 보존된다. [05-agent.md](05-agent.md) 재개 조건에 반영.
- 2차 결과 통과: 실패 워커 모델을 고치고 "이어서 진행해줘"로 재개했다. 완료한 3개는 다시 실행하지 않았고 실패·중단 2개만 다시 실행됐다. 병합 보고 1건, 워크트리 6개 정리, main에 w1~w5 반영, 통합 기록 삭제.
- bundle·runs·scheduler, `./desktop.ps1 -Test` 통과. 임시 폴더는 휴지통으로 옮겼다.
- 미검증: 여러 레포에 워커 5개, 의존 관계가 있는 5개, 실행 중 앱 종료 후 5개 재개.

아래 기록은 당시 빌드 기준이다. 현재 정책과 검사 결과는 문서 상단을 우선한다.

### 2026-12-19 · AGY 세션 이전 조사 (Claude Code)

- 공식 이전 기능: 없음. `agy conversations`는 list·clean·compact뿐이다. 공식 문서(ACP, CLI conversations·reference·resume, settings, permissions)에도 프로필이나 app data 디렉터리 사이의 내보내기·가져오기·복사가 없다. `/fork`와 ACP 포크는 같은 저장소 안에서 새 세션을 만드는 기능이다. `--app-data-dir`과 `--cli_dir_name`은 문서에 없고 `agy acp --help`에만 있다.
- 대안 확인: `agy acp --cli_dir_name <이름>`은 app data(대화 DB)를 기본 `~/.gemini/antigravity-cli`에 두고, 설정은 `~/.gemini/antigravity-cli/<이름>/settings.json`에서만 읽는다(ACP 로그의 app data·cliDir 줄과 설정 로드 경로로 확인). 기본 위치의 settings.json은 읽지 않는다.
- 실연결(agy 1.6.0, Neon High, 임시 폴더, 코드는 커밋하지 않은 임시 분기): Skiff 검토 설정을 이 방식으로 넣고 `live_review_files` 통과(폴더 안팎 편집 요청, 거절 시 원본 유지, 승인 시 반영). `agy -p`로 기본 프로필에 만든 대화를 승인 요청(2)과 계획 모드로 재개: 같은 ID, 대화에만 넣은 키 회상, 편집 승인 요청 수신, 거절 후 원본 유지.
- 다른 ADE 공개 코드(2026-12-19 GitHub 확인):
  | 방식 | 사용처 | 대화·로그인 |
  |---|---|---|
  | `agy acp`만 | Paseo(전체 액세스 기본, CLI 세션 가져오기) | 사용자 기본 프로필과 설정을 그대로 씀 |
  | `--cli_dir_name <자체 이름>` | Ghostex, Rho, AgentHerd | 설정만 분리, 로그인과 대화는 기본 프로필 공유. Ghostex는 사용자 `always-proceed` 설정과 분리해 자체 승인 단계를 지키려는 목적이라고 주석에 적었다 |
  | `--gemini-dir <계정별> --app-data-dir antigravity-acp` | T3 Code | 계정별 완전 분리(로그인·대화). 다중 Google 계정 지원 목적, 사용자 스킬·설정은 링크·복사로 동기화 |
  | `--app-data-dir <자체 이름>`(기본 gemini-dir) | 현재 Skiff | 로그인 공유, 대화 분리 |
  compozy, kandev, VelaTerm, persona는 사용자가 준 인자에서 위 플래그를 해석만 한다. Skiff와 목적(자체 권한 규칙 + 기존 대화 공유)이 같은 쪽은 `--cli_dir_name` 계열이다.
- 판단할 점: 문서화되지 않은 플래그라 agy 업데이트에서 바뀔 수 있다(위 세 도구도 같은 위험). 전환하면 Skiff 대화가 기본 프로필에 저장되어 사용자 agy 대화 목록에 보인다(전용 프로필 도입 전과 같음). 2026-12-19 사용자가 지금 방식 유지로 결정했다([다음 작업](#next) 3번).
- 남은 흔적: 시험 대화 4개(기본 프로필, `agy -p` 1개와 `live_review_files` 3개)는 지우지 않았다. `~/.gemini/antigravity-cli/skiff-review-qa-7354`(이전 Codex 확인 흔적으로 보임)도 그대로 두었다.

### 2026-12-19 · Git 단계 직후 종료 복구 (Claude Code)

- 앱을 강제 종료해도 `git` 하위 프로세스는 Job Object 밖이라 대개 끝까지 실행된다. 위험 구간은 Git이 끝난 뒤 Skiff가 체크포인트를 쓰기 전이다. Rust 임시 Git으로 재현하니 네 구간 모두 재개가 거부됐다(작업은 보존): 통합 병합 완료 후, 충돌로 멈춘 병합 후, 남은 `index.lock`, 단일 레포 최종 fast-forward 후. 다중 레포에서 한 레포의 최종 정리를 마친 뒤 종료하면 기록이 이미 지워져 나머지 레포의 재개까지 막혔다.
- [team.rs](../src-tauri/src/project/team.rs): 재개 시 통합 브랜치 HEAD가 기록된 tip과 다음 워커 HEAD를 정확히 두 부모로 가진 병합이면 한 단계씩 따라잡는다. 같은 두 커밋 사이에서 충돌로 멈춘 병합이면 충돌 상태를 다시 만든다. 조상 관계만으로는 추정하지 않는다. `index.lock`이 남아 있으면 지우지 않고 재개를 보류한다(이전 Git이 아직 끝나는 중일 수 있음). 최종 fast-forward 전 `merging` 기록을 단일 레포에도 남긴다. 기록은 워크트리 정리가 끝난 뒤 지운다. 정리 도중 종료됐으면 재개 때 남은 워크트리만 정리하고 병합 결과를 돌려준다(`done`).
- [team.js](../prototype/team.js): 재개 시 이미 병합·정리된 레포는 건너뛰고, `done` 응답은 일반 병합 결과와 같은 메시지로 남긴다. 한 레포라도 끝났으면 모든 레포가 통합 테스트와 반영을 지난 상태이므로 교차 테스트를 다시 돌리지 않는다. 이미 원본에 반영된 레포는 메인 검증 턴을 반복하지 않는다.
- 검증: `restart_after_git::resumes_steps_git_finished` 7개 경우(병합 완료, 충돌 중, 잠금 파일, Skiff가 만들지 않은 추가 커밋은 거부, 단일 레포 fast-forward 후, 다중 레포 반영 후 재테스트 없이 마무리, 정리 일부 후)가 재개부터 최종 병합·워크트리 3개 정리·기록 삭제까지 통과. 번들, runs·scheduler, Rust 52건(기본 제외 15건), `./desktop.ps1 -Test`와 `-ExitTest` 통과.
- 실연결 보완(같은 날): 백엔드가 최종 병합·정리를 끝낸 직후 기록을 지우면 화면이 결과를 저장하기 전에 종료됐을 때 재개가 막힌다. 기록은 정리 뒤에도 남기고(`finished`), 화면이 병합 결과를 저장한 다음 `forget`으로 지운다. 실연결 첫 실행에서 둘째 레포가 재시작 후 "통합 테스트가 통과하지 않았습니다"로 최종 병합을 거부했다(`tested`는 저장하지 않음). 원본이 이미 통합 tip으로 fast-forward된(`merging`) 레포는 `advance` 전에 테스트를 통과한 것이므로 다시 요구하지 않는다. 기존 `parallel_merge_and_drift`의 "반영 후 재시작이면 재테스트 필요" 단정도 이 규칙으로 바꿨다.
- 실연결: [partial-test.ps1](../partial-test.ps1)에 `-Point finish`를 추가했다(첫 레포의 `finish`가 돌아온 직후, 화면 저장 전 강제 종료). Claude Code Haiku·AGY Neon High 워커, Codex 메인으로 `finish` 통과: 재개에서 첫 레포는 `done`으로 결과만 기록, 둘째 레포는 재테스트·재병합 없이 마무리, 두 레포 깨끗한 main·워크트리 1개·통합 기록 0개. 기존 `-Point advance`도 다시 통과. 스크립트 종료 후 `%TEMP%`의 skiff-restart 폴더 3개와 `*-chat` 폴더 3개가 남아 휴지통으로 옮겼다.
- 미검증: 정리 도중(워크트리 일부만 삭제된 순간) 실제 강제 종료(오프라인 `cleanup` 경우로만 확인), 워커 커밋 도중 `git` 자체가 죽은 경우(잠금 파일 보류 메시지만 확인), 화면에서 병합 결과 메시지의 시각 확인(스모크는 메시지 2개 존재만 확인).

### 2026-12-19 · 부분 병합 강제 종료와 AGY 프로필 전환

- Windows 네이티브 smoke 앱에서 Claude Code Haiku와 AGY Neon High가 두 임시 저장소를 수정하고 Codex가 검증했다. 첫 레포의 main이 바뀌고 둘째 레포가 초기 커밋인 것을 외부 PowerShell에서 확인한 다음, 첫 advance 직후 프런트가 결과를 저장하기 전에 테스트 앱 프로세스를 강제 종료했다. 새 프로세스에서 메인 모드 0을 확인하고 4단계로 전환해 “이어서 진행해줘”를 전송했다. 완료 워커 두 개의 실행 ID와 첫 레포 HEAD가 유지됐고, 실제 node probe.js 성공 기록이 1건에서 2건이 됐다. 나머지 병합, 워크트리 4개 정리, 두 원본의 깨끗한 상태와 결과 종합까지 통과했다. Git 명령 자체의 실행 중이나 정리 도중 강제 종료는 별도다.
- AGY 1.6.0 실연결에서 기본 프로필(4)과 검토 프로필(2)의 세션을 서로 열 수 없었다. 양쪽 모두 session/resume 실패 후 같은 프로필의 session/load에서도 Session not found가 발생했다. 원래 모드로 돌아오면 양쪽 모두 같은 ID와 대화에만 넣은 무작위 키를 복원했다. 기존 대화 데이터 복사, 원래 권한으로의 자동 전환이나 새 대화 자동 생성은 하지 않는다. 해당 오류에 원래 모드 복귀 또는 새 대화 시작 방법을 표시한다. 실험은 기존 사용자 대화가 아닌 각 프로필에 새로 만든 검사 세션을 사용했다.
- [partial-test.ps1](../partial-test.ps1)은 새 PowerShell에서, AGY 모드 전환 검사는 `cargo test --locked --manifest-path src-tauri/Cargo.toml live_mode_switch -- --ignored`로 실행한다. 실제 구독을 사용한다. 첫 강제 종료 검증 후 PowerShell 환경 복원·정리 처리를 추가하고 문법을 확인했다. 번들·runs·scheduler·Windows 기본 네이티브 검사, Rust 49건 통과(14건 기본 제외). AGY 격리 검사는 별도 실연결 통과. 프로세스 ID와 생성 시각을 시작 전 목록과 대조해 잔류 후보 0건을 확인했다. 이번 테스트용 임시 폴더 한 개는 자동 승인 검토에서 재귀 삭제가 차단돼 남았다.


### 2026-12-19 · AGY 승인과 메인 주도 재개

- [AGY 승인과 재현](17-agent-connections.md) · agy 1.6.0에서 inline settings만으로 통제되지 않던 파일 변경을 전용 app-data-dir 규칙으로 제어했다. 사용자 원본 설정을 유지하고 자동 허용 규칙은 가져오지 않는다. 사용자 승인 없이 파일이 달라지지 않음을 확인했다. 승인한 셸 명령의 부작용까지 차단하는 OS 샌드박스는 아니다.
- [사용 방법과 한계](05-agent.md) · 앱 재시작 시 임의로 권한을 되살리지 않는다. 독립 워크트리 작업을 시작한 메인에서 자동 승인 또는 전체 액세스로 전환하고 “이어서 진행해줘”, /resume 또는 재개 후 검증·병합을 선택한다. prototype/team.js, scheduler.js, codex.js와 src-tauri/src/project/team.rs 및 team/suite.rs가 담당한다. 원본·소유자·구성·충돌 인덱스·브랜치 상태를 확인하고 검증을 다시 실행한다. 새 체크포인트 없이 이전 버전에서 중단된 작업은 자동으로 병합하지 않는다.
- 실연결 interrupt-test.ps1 6단계 통과. Codex·Claude Haiku·AGY Neon High의 명령 및 파일 승인 대기 종료, AGY 상위 임시 파일 요청 만료, 워커 3개 종료·동일 세션과 대화 키 복원, 메인 검증·로컬 병합·표식 파일 6개와 깨끗한 main, 작업 폴더 4개 정리, 일반 대화까지 확인했다. AGY live_review_files 별도 통과(내부·외부 거절 및 내부 승인). 혼합 3레포 의존성 실연결도 실제 명령 테스트 후 반영·정리까지 통과했다.
- Chrome 모의 IPC에서 메인 재개 문구, 완료 워커 건너뛰기와 선행 결과 전달, 종료 0 통과·7 병합 차단 확인. Rust 실제 임시 Git에서 메모리 상태 폐기 후 통합 재개, 반영한 커밋 중복 방지, 다른 소유자·변경된 원본 차단을 확인했다. 여러 레포 일부 반영 시점의 실제 앱 강제 종료는 미검증이다.
- 번들, runs·scheduler, Rust 49건 통과(기본 제외 13건), Windows 2화면 -Test와 -ExitTest 통과. 실연결 검사 종료 후 테스트용 프로세스 잔류 없음. 별도 검사용 AGY 프로필과 일부 테스트 캐시가 남을 수 있다. 아래 항목은 수정 전 기록이다.

### 2026-12-19 · 실제 공급자 3종 종료 및 재개

interrupt-test.ps1, prototype/interrupt-smoke.js, prototype/bundle.cjs에 구독형 실측 경로 추가. 열린 승인 5건 종료 복원, 세 워커 동시 종료 및 기존 워크트리 재개, 첫 응답 이벤트 실측 완료. AGY 파일 승인은 실패했다. Git 병합 명령 도중 강제 종료는 별도 미검증이다. 기본 번들, runs, scheduler, PowerShell 및 JS 문법 확인. 시작 전후 프로세스와 앱 PID 6개, 표식 PID 6개를 대조해 잔류 후보 0건. 임시 skiff-restart 테스트 폴더 1개는 자동 승인 검토가 삭제를 차단해 남아 있다.

### 2026-12-19 · 종료 복구와 실행 표시 검증

- prototype/codex.js는 running·retrying·waiting 실행을 중단 처리한다. projects.js는 백그라운드 워커 또는 모달에서 승인·질문·응답 이벤트가 렌더링 없이도 저장되게 한다. 새 [종료 테스트](../prototype/exit-smoke.js)에서 Windows 메인 창을 닫고 프로필을 다시 열어 명령·파일 변경 승인 만료, working·integrating·crosscheck 중단, 대기 워커와 실행 워커 상태, 초안 및 세션 ID 보존을 확인했다. 승인과 워커는 모의 데이터다. 별도 Rust 임시 Git 검사에서 분배 후와 중간 통합 직후 메모리 상태를 버리면 main은 그대로이고 워커·통합 브랜치와 작업물이 남았다. Git 명령 도중 강제 종료나 자동 복구를 검증한 것은 아니다.
- [테스트 명령과 이벤트](17-agent-connections.md) 참고. Rust 공급자 어댑터가 전달하는 도구 종류만 첫 답변 전 표시한다. Chrome 모의 IPC에서 동시 명령·파일 변경, 재렌더링, 종료, 첫 답변 이후 유지 확인. 실제 공급자가 시작 이벤트를 보내지 않는 구간은 변화가 없다.
- 번들, runs·scheduler, Rust 48건 통과(12건 제외), Windows -Test 및 -ExitTest 통과. 기본 모니터 2560×1440에서 보조 1920×1080으로 DB·터미널·Git 및 내부 탭을 분리하고 재도킹했다. 보조 화면에 작업 창을 둔 채 메인 종료 확인. 프로그램으로 지정한 좌표이며 실제 드래그와 혼합 DPI는 미검증이다. 입력창·검색·이름 변경의 합성 isComposing 및 229 이벤트 통과. 실물 키보드·한글 IME·스크린 리더는 미검증이다.
- Chrome 폭 375·800·1100·1280·1440·1920px에서 비교 비율 66·55·45·27%로 전환해 문서 및 비교 영역의 가로 넘침 없이 W3 입력 초점과 초안 유지. 네이티브 최소 폭은 메인 800, 도구 510으로 375는 웹 전용이다. Slate·오로라·페이퍼의 사용자 강조색 3종과 배경 효과에서 저대비 강조색 대체 확인. 이미지 위 픽셀 대비는 미검증이다.
- 기존 테스트용 임시 WebView 폴더 3개는 자동 승인 검토가 삭제를 차단했다. 이후 종료 테스트는 WebView 파일 잠금 해제를 기다려 정리한다. 제품 실행 파일은 이번에 릴리스 빌드하지 않았다.

### 이전 인계 (2026-12-19 · Claude Code)

기준 커밋 `a10291f`. Codex가 이어받아 아래 1~5번을 진행했다(위 2026-12-19 기록). 남은 범위만 각 항목 끝에 적는다.

1. ✅ **종료 미검증 범위.** [실행 중 종료와 재시작 복원](#실행-중-종료와-재시작-복원-2026-12-19-claude-code)에서 다루지 않은 경우를 확인한다.
   - 명령·파일 변경 승인 대기 중 종료: 재시작 후 승인 카드가 "응답 없음 · 실행 종료"로 닫히고 아무것도 실행되지 않았는지 확인한다.
   - 워커 분배·통합 실행 중 종료: [codex.js](../prototype/codex.js) `recoverCodex`의 `team.phase='interrupted'` 경로, 워커 세션 상태, 워크트리와 브랜치가 남는 모양을 확인한다.
   - 도구 창을 분리해 둔 상태(창 두 개 이상)에서 메인 창을 닫았을 때.
   - 결과: 세 공급자의 승인 대기 중 종료와 워커 종료·재개는 실연결(interrupt-test.ps1), 분리 창이 열린 상태의 메인 종료는 -ExitTest로 확인. Git 명령 실행 중·최종 정리 도중 종료는 [다음 작업](#next) 1번으로 넘겼다.
2. ✅ **첫 글자 전 공백.** 긴 답변에서 Codex와 Antigravity는 첫 글자까지 20초 넘게 걸렸고, 그 사이에는 "작업 중이에요…"만 보인다. 그 시간에 받을 수 있는 이벤트(추론 요약, 작업 항목 시작 등)가 있는지 [codex.rs](../src-tauri/src/codex.rs)와 [antigravity.rs](../src-tauri/src/antigravity.rs)에서 조사하고, 있으면 기존 작업 표시 방식으로 보여 줄지 판단한다. 설명 문구를 새로 붙이지 않는다.
   - 결과: 어댑터가 전달하는 도구 종류를 첫 답변 전에 표시한다. 공급자가 시작 이벤트를 보내지 않는 구간은 그대로다.
3. 🔶 **Windows 한글 IME.** 입력창, 검색, 이름 바꾸기에서 조합 중 Enter가 전송·확정을 잘못 일으키지 않는지(`isComposing`) 확인한다. 실제 IME 입력은 사용자 확인이 필요할 수 있다.
   - 결과: 입력창·검색·이름 변경에서 합성 `isComposing`과 keyCode 229 이벤트 통과. 실물 키보드의 한글 IME는 미검증.
4. 🔶 **두 모니터 분리·도킹과 창 닫기.** 사용자의 모니터 구성에서만 확인할 수 있다. 실패하면 재현 조건을 기록한다. 마우스로 창 밖에 끌어 분리하는 조작도 아직 미확인이다.
   - 결과: 2560×1440 기본 화면과 1920×1080 보조 화면에서 프로그램 좌표로 분리·재도킹, 보조 화면에 창을 둔 채 메인 종료 확인. 실제 마우스 드래그와 혼합 DPI는 미검증.
5. 🔶 **작은 미검증 항목.** 실제 창 최소 폭(375px급), 스크린 리더 낭독, 스크립트가 아닌 실제 키보드 입력, 비교 분할을 66%보다 좁힌 경계, 사용자 정의 강조색·배경 이미지 상태의 대비.
   - 결과: 네이티브 최소 폭은 메인 800px·도구 510px(375px는 웹 전용). Chrome 375~1920px에서 비교 비율 전환과 초안 유지, 사용자 강조색 3종의 저대비 대체 확인. 스크린 리더, 실물 키보드, 이미지 위 픽셀 대비는 미검증.

진행 방법:
- 실연결은 구독 한도를 쓴다. 저장소 밖 `%TEMP%` 임시 샘플 폴더만 쓰고, 기본 회귀 테스트는 오프라인으로 실행한다.
- 실제 창 확인은 릴리스 빌드를 새 WebView 프로필(`WEBVIEW2_USER_DATA_FOLDER`)과 127.0.0.1 전용 원격 디버깅 포트로 띄워 CDP로 잰다.
- `projects.json`(`%LOCALAPPDATA%\local.skiff.workspace`)은 프로필과 무관하게 공유된다. 임시 폴더를 등록하기 전에 백업하고 끝나면 되돌린다. 에이전트 실행에는 폴더 상한과 실행 모드 2 이상이 필요하고, 재시작하면 전체 액세스는 자동 승인으로 돌아온다.
- 앱을 직접 띄운 경우 끝나면 그 프로세스와 임시 폴더를 정리한다.

<a id="explorer-next"></a>
### C1 Explorer 다음 작업

멀티 레포 구현과 Explorer 평가 문서는 main의 4a48755 이후 변경에 포함된다. 다른 PC에서는 원격과 비교한 뒤 prototype/team.js, prototype/scheduler.js, src-tauri/src/project/team/suite.rs와 docs/c1/explorer/review.md가 있는지 확인한다. 두 도구를 교대로 쓰면 완료한 항목을 아래에 체크하고 다음 도구가 이어받게 한다.

인계 전 재검증에서 번들 생성, 실행 상태·스케줄러 검사, Rust 47건과 Windows 기본 네이티브 검사가 통과했다. Rust 기본 제외 12건과 실제 구독 연결은 이번에 다시 실행하지 않았다.

[재평가](c1/explorer/recheck.md) · [최근 평가와 재현 조건](c1/explorer/review.md) · [이전 평가](c1/adaptive/review.md) · [디자인](design/DESIGN_SYSTEM.md) · [컴포넌트](design/COMPONENT_GUIDELINES.md) · [권한](13-permissions.md)

아래는 평가에서 제안한 후속 UI 작업이다. 2026-12-19에 Claude Code가 1~8번을 모두 구현했다(각 항목 아래 기록). 같은 날 Windows 실제 창 확인과 [재평가](c1/explorer/recheck.md)(Audit 16/20, Critique 30/40)도 마쳤다. 재평가에서 나온 9~12번과 `--fg3` 토큰 대비 조정(12번 아래)도 마쳤다. C1 탐색기의 여백, 물결, 선택선, 사용자 메시지 우측 배치와 기존 권한 판정은 유지한다.

- 실제 창 확인(2026-12-19, 릴리스 빌드, 새 WebView 프로필, `%TEMP%` 임시 샘플 폴더 2개 · 끝난 뒤 등록 목록 원복과 폴더 삭제):
  - 1·6번: 상한 4 폴더의 새 대화에서 '읽기 전용 상한 4' → 편집 허용 선택 시 입력창 '편집 허용 상한 4', 요약 '실행 편집 허용 · 상한 대신 승인', 펼친 목록 '3 · 편집 허용 · 이 대화'. 두 번째 대화에서 전체 액세스 선택 시 올림 대화상자에 '이 폴더의 다른 대화 1개는 지금 모드를 유지' 표시(취소). 상한 2로 낮추면 두 대화 모두 승인 요청·상한 2로 내려가고 목록 펼침 유지.
  - 2·7번: 닫힌 예시 그룹 요약에 현재 대화 이름, 로컬 프로젝트를 접어도 현재 대화 행 유지, 탐색기 아이콘 크기 확대 확인.
  - 3번: 입력창 '컨텍스트 미확인' 표시.
  - 4번: 도구 패널 약 320px에서 활성 탭만 이름, 목록 버튼으로 DB 선택. 분리 버튼으로 새 창 분리 후 도킹 복귀. 마우스로 창 밖에 끌어 분리하는 조작은 확인 도구가 바탕화면 조작을 막아 미확인.
  - 5번: Harbor 타임라인의 W2 '재시도 중' 옆 중단·로그 보기, 오류 카드의 로그 버튼. 중단 범위에서 W2만 중단하자 W2 '중단', W3·W4 그대로, 중단 버튼 사라짐.
  - 8번: 워커 보기 두 명 비교에서 창 1376px 좌우 비교·탐색기 자동 접힘, W3 초안 입력 후 창을 1280 → 1100 → 1159 → 1160px로 바꿔도 초안·커서 유지. 1100~1160px에서는 도구 패널이 720px 미만이라 상하 비교로 바뀌고 탐색기가 다시 보인다. 즉 1160px 경계의 자동 접힘은 패널이 720px 이상일 때만 드러난다(재평가 때 두 경계를 함께 볼 것). 탐색기 열기 버튼의 툴팁 문구는 실제 창에서 뜨지 않아 모의 확인 결과에 의존한다.
  - 미확인: 멀티 레포 그룹, 스크린 리더, 다중 도킹 패널의 목록, 끌어서 분리.

- [x] 1 P1 · prototype/projects.js의 modeOf, levelPicker와 workspace.js 입력창에서 이번 실행 권한과 폴더 상한을 함께 표시한다. 실행 3·상한 4, 상한 하향, 세션 및 레포 전환을 확인한다. 상향이 다른 대화에 미치는 영향을 선택 전에 알린다.
  - 2026-12-19 완료(Claude Code). 입력창 실행 모드 알약에 '상한 N', 모드 목록에 '폴더 상한'·'상한 올림' 표시, 검사기 권한 상한 목록에 '이 대화' 표시와 요약 줄 '실행 X · 상한 Y'. 상한 올림 대화상자가 이 대화의 실행 단계와 같은 폴더 다른 대화 수(지금 모드 유지)를 알린다.
  - 함께 고친 문제: 한 대화에서 모드를 고르면 자기 선택이 없던 같은 폴더의 다른 대화도 그 모드로 바뀌었다(`projectModes` 대체값). `setMode`가 다른 대화의 현재 모드를 먼저 고정하고, 새 대화만 마지막 선택으로 시작한다.
  - 검증: 번들, runs·scheduler 테스트, `./desktop.ps1 -Test` 통과. 모의 IPC(Chrome, 1024×768·980×720)에서 실행 3·상한 4 표시, 5로 올림 시 다른 대화 0 유지, 상한 2로 내림 시 3→2, 다른 대화로 전환 시 그 대화의 모드·상한 표시, 대화상자 문구, 입력창 가로 넘침·콘솔 오류 없음. 멀티 레포 그룹의 레포 전환과 프로젝트 설정의 레포별 올림, Windows 실제 창은 미검증.
- [x] 2 P2 · projects.js에서 등록 프로젝트와 예시 프로젝트가 공존할 때 접힌 그룹에도 현재 경로를 남긴다. 선택 버튼에 aria-current를 적용하고 수동 접힘을 보존한다.
  - 2026-12-19 완료(Claude Code). 닫힌 '예시 프로젝트'·'기타 대화' 머리줄에 현재 대화 경로(`· Harbor · 대화명`, 말줄임과 전체 경로 툴팁)를 붙이고 열면 숨긴다(projects.js `localTree`, style.css `.foldCurrent`). 현재 프로젝트를 접어도 현재 대화 한 줄은 남긴다(로컬은 projects.js, 예시는 workspace.js `projectNode`). 로컬 대화 행(team.js `liveTreeRow`)에도 `aria-current`. 접힘 상태는 자동으로 펼치지 않는다.
  - 검증: 번들, runs·scheduler, `./desktop.ps1 -Test` 통과. 모의 IPC(Chrome 1366×820)에서 닫힌 예시 그룹 경로 표시와 열면 숨김, 로컬·예시 프로젝트 접힘 시 현재 행과 `aria-current`, 탐색기 195px에서 가로 넘침 없음(말줄임), 콘솔 오류 없음. 스크린 리더 실기기와 Windows 실제 창은 미검증.
- [x] 3 P2 · workspace.js의 contextGauge에서 컨텍스트 미확인을 명시한다. 실측값과 75% 경고 표시도 확인한다.
  - 2026-12-19 완료(Claude Code). 값이 없으면 '컨텍스트 미확인'으로 표시한다. 입력창 폭 440px 이하에서는 '미확인', 405px 이하에서는 기존처럼 링과 툴팁·aria-label만 남긴다(375px 예시 입력창이 4px 넘쳐 유지). 추정값은 계속 표시하지 않는다.
  - 검증: 번들, runs·scheduler, `./desktop.ps1 -Test` 통과. 모의 IPC(Chrome)에서 실연결 대화의 첫 응답 전·예시 대화의 미확인 문구와 툴팁, 50%·74%는 기본색, 75%부터 경고색, 1366×820·980×720·375×812에서 입력창·문서 가로 넘침 없음, 콘솔 오류 없음. 실제 공급자 응답의 실측값은 이번에 다시 확인하지 않았다.
- [x] 4 P2 · panels.js와 style.css에서 좁은 도구 패널에 활성 탭 이름을 유지한다. 나머지 탭은 이름으로 찾을 수 있게 하고 드래그 분리와 재도킹을 확인한다.
  - 2026-12-19 완료(Claude Code). 탭이 아이콘으로 줄어드는 폭(네이티브 340px 이하, 일반 315px 이하, 터치)에서만 '탭 목록' 버튼(LayoutList)이 나타나 그 패널의 탭을 이름으로 고르는 목록(`#pop`, 화살표·Enter·Esc)을 연다(panels.js `toolMenu`, app.js `toolList`). 탭 줄이 넘쳐도 활성 탭을 보이는 위치로 스크롤한다(app.js `render`).
  - 검증: 번들, runs·scheduler, `./desktop.ps1 -Test`(탭 분리·재도킹·합치기 포함) 통과. 모의 IPC(Chrome)에서 도구 패널 460·326·280·240px의 활성 탭 이름 유지와 가시성, 목록 버튼 표시 조건, 목록 선택·키보드 선택 후 닫힘, 헤더 가로 넘침 없음, 콘솔 오류 없음. 실제 창에서 마우스로 끌어 분리하는 조작과 다중 도킹(좌·하단) 패널의 목록은 직접 확인하지 않았다.
- [x] 5 P2 · panels.js에서 재시도 옆에 로그와 해당 워커 중단 경로를 제공한다. W2 중단 시 메인과 W3가 계속 실행되는지 확인한다.
  - 2026-12-19 완료(Claude Code). 메인 타임라인의 워커 줄(workspace.js)에 '재시도 중' 옆 '중단'과 '로그 보기', 작업 패널 재시도 카드(panels.js `failurePanel`)에 '로그', 워커 화면 머리줄(`peerHead`)에 재시도 중단 아이콘을 붙였다. 세 경로 모두 기존 `stopRetry` → 범위 확인 → `haltRetry`(실행 ID·순번 재확인)를 쓴다. 횟수를 모르면 기존처럼 '미확인'으로 표시한다.
  - 검증: 번들, runs·scheduler, `./desktop.ps1 -Test` 통과. 모의 화면(Chrome, 예시 데이터)에서 타임라인과 워커 화면 각각 W2만 중단, 메인과 W3는 실행 중 유지, 중단 후 버튼 사라짐, 머리줄 가로 넘침 없음, 콘솔 오류 없음. '로그'는 기존처럼 터미널 탭을 연다(워커별 로그 필터 없음). 실제 공급자 재시도는 예시 데이터라 미검증.
- [x] 6 P3 · projects.js에서 권한 상한과 적용 범위를 요약하고 여섯 단계는 펼쳐서 변경하게 한다. 1번 표시와 일치시킨다.
  - 2026-12-19 완료(Claude Code). 검사기 '권한 상한 · 폴더의 모든 대화' 아래에 요약 한 줄('4 · 대신 승인' / '이 대화 3 · 편집 허용')만 보이고, 누르면 여섯 단계와 설명이 펼쳐진다(`levelPicker`, 기존 `group` 접힘, 폴더별로 열림 상태 저장). 입력창 '상한 N'과 같은 값이다.
  - 검증: 번들, runs·scheduler, `./desktop.ps1 -Test` 통과. 모의 IPC(Chrome)에서 기본 접힘, 펼친 뒤 상한 2로 낮춤 시 요약·입력창 동시 갱신과 펼침 유지, 도구 패널 240px에서 요약 줄 넘침 없음, 콘솔 오류 없음. Windows 실제 창 미검증.
- [x] 7 P3 · style.css에서 탐색기 아이콘 클릭 영역을 넓힌다. 폭 195px에서도 버튼 영역과 텍스트가 겹치지 않아야 한다.
  - 2026-12-19 완료(Claude Code). 탐색기 뒤로·앞으로 19→24px, 머리줄 새 대화·탐색기 접기 22→26px, 프로젝트 행 설정·새 대화 23→26px(행 간격 4→2px). 아이콘 크기와 색은 그대로다.
  - 검증: 번들, runs·scheduler, `./desktop.ps1 -Test` 통과. 모의 화면(Chrome 1366×820)에서 탐색기 자동 폭·238·195px 모두 머리줄·프로젝트 행 버튼끼리와 이름 영역 겹침 0건, 가로 넘침 없음(프로젝트 이름은 말줄임), 콘솔 오류 없음. 혼합 DPI와 터치 실기기 미검증.
- [x] 8 P3 · app.js, panels.js에서 비교 화면 자동 전환과 수동 접힘을 구분한다. W3 입력 중 1280×720 → 1100×720 및 1159↔1160px에서 초점, 초안, W2 오류 원문 접근성을 확인한다.
  - 2026-12-19 완료(Claude Code). 탐색기가 접힌 이유를 탐색기 열기 버튼의 툴팁·aria-label로 구분한다: '좌우 비교 중 자동으로 접힘'(1160px 이상 좌우 비교, 비교를 끝내면 돌아옴)과 '직접 접음'(비교를 끝내도 유지). app.js `treeState`가 렌더와 창 크기 변경(50ms 타이머) 때 갱신한다. 동작 자체(자동 접힘, 드로어, 수동 접힘 보존)는 바꾸지 않았다.
  - 검증: 번들, runs·scheduler, `./desktop.ps1 -Test` 통과. 모의 화면(Chrome)에서 W3 작성 중 1280×720 → 1100×720 → 1159 → 1160px 모두 W3 입력창 초점·커서 위치·초안 유지(같은 DOM 노드), W2 오류 원문 링크가 보이거나 기록 스크롤로 닿음, 1160px에서 탐색기 0px와 '자동으로 접힘' 표시, 1100px에서 직접 접은 뒤 1280px 비교·비교 종료 시 '직접 접음'과 접힘 유지, 콘솔 오류 없음. 브라우저 창이 뒤에 있으면 focusin이 오지 않아 W3 작성 상태를 스크립트로 지정해 시험했다. Windows 실제 창 크기 조절은 미검증.

9. [x] 비교 화면의 탐색기 자동 접힘 경계(재평가 A1·F1, P2). 실제 창 폭 1160px는 innerWidth 1144px라 1200px에서 좌우 650px이던 비교가 1160px에서 상하 284px로 줄고 탐색기 238px가 돌아온다. app.js의 `innerWidth>=1160` 대신 탐색기를 접으면 비교 영역이 720px(`@container compare`)에 닿는지로 판단하거나 비교 중 접힘 폭을 낮춘다. 수동 접힘과 '자동으로 접힘' 라벨 구분은 유지한다.
  - 2026-12-19 완료(Claude Code). app.js `wideCompare()`가 탐색기를 접었을 때 비교 영역이 기본 66% 몫으로 720px에 닿는지를 `.pair`·`.tree` 실측으로 판단해 `body.wideCompare`를 켠다(1050px 이하는 서랍 모드라 제외). style.css의 `@media(min-width:1160px)` 자동 접힘 규칙을 이 클래스로 옮겼고, 비교 몫(`--compare-width`)은 1051px 이상이면 접힘과 상관없이 유지해 상하 비교가 단일 워커 폭으로 떨어지지 않게 했다. 비교 분할 드래그 저장(`compareRatio`)과 탐색기 서랍 조건도 같은 기준으로 바꿨다. 수동 접힘·자동 접힘 라벨은 그대로다.
  - 검증: 번들, runs·scheduler, `./desktop.ps1 -Test` 통과. 실제 창(릴리스, 새 WebView 프로필, 127.0.0.1 전용 CDP)에서 창 폭별 측정: 1600·1280·1200·1160·1150px 좌우 비교 1020·809·756·730·723px(탐색기 자동 접힘), 1140·1100·1070px 상하 비교 560·533·513px와 탐색기 238px(이전 284px), 1040px 서랍 모드. 모든 폭 가로 넘침 0. 1160px에서 탐색기 서랍 열기·닫기, W2 초안이 1160 → 1140 → 1100 → 1160 → 1280px에서 같은 DOM 노드로 유지. 1100px 화면 확인.
  - 미검증: 비교 분할을 직접 끌어 66%보다 좁힌 상태의 경계(사용자가 고른 몫이면 상하 비교가 된다), 다중 도킹·세로 분할 배치, 혼합 DPI.
10. [x] 의미 있는 상태 글자의 `--fg4` 사용(재평가 A2·F2, P2). 탐색기 워커 '대기'(workspace.js:82, 10px, 2.6:1), 단계 소요 시간, 파일 증감 '-0'을 `--fg3` 이상으로. `.alertSub`의 경고 배경 대비 4.3:1도 4.5:1 이상으로. 줄 번호·구분자는 디자인 시스템대로 `--fg4` 유지.
  - 2026-12-19 완료(Claude Code). `--fg4`를 쓰던 의미 있는 글자를 `--fg3`로: 탐색기 워커 '대기' 글자와 점, 워크트리 태그(workspace.js), 단계 소요 시간·오류 위치(workspace.js), 작업 기록 끝값(projects.js), 파일 증감 '-0' 세 곳(panels.js). 경고 카드의 `.alertSub`와 '직접 승인 불가'는 경고 배경에서 4.3:1이라 `--fg2`로 올렸다. 구분자 `·`와 코드 줄 번호는 디자인 시스템대로 `--fg4` 유지. 글자 크기는 11번에서 다룬다.
  - 검증: 번들, runs·scheduler, `./desktop.ps1 -Test` 통과. 실제 창 CDP에서 바꾼 글자의 대비(배경 반투명 합성 계산): Slate 4.72~4.99, Titanium 4.62~4.90, Dusk 4.48~4.74, Copper 4.48~4.73, 경고 보조줄 7.35~7.67(이전 `--fg4` 약 2.3~2.9). `detect --cdp`의 low-contrast는 코드 줄 번호 3건만 남았다. 탐색기 '대기' 표시를 화면으로 확인.
  - 남은 것: Paper 테마는 `--fg3`(#707A8C) 자체가 밝은 패널에서 3.94~4.33:1이고, Dusk·Copper의 단계 소요 시간은 4.48:1이다. 테마 토큰 값을 바꾸면 모든 메타 글자에 영향을 주므로 별도 결정으로 남겼다(11번 글자 크기와 함께 보는 것을 권장).
11. [x] 10.5px·10px 메타 글자(재평가 A3, P3). 디자인 시스템 기준 11~12px와 27곳이 어긋난다. 11px로 올리거나 10.5px의 근거와 대비 검증을 디자인 시스템에 적는다. 좁은 폭 넘침을 다시 확인한다.
  - 2026-12-19 완료(Claude Code). style.css 23곳과 panels.js·workspace.js 인라인 14곳의 10px·10.5px를 11px로 올렸다(시간, 실행 필, 환경 라벨, 파일 증감, 경고 태그·보조줄, 대기열 번호, 하단 상태 막대, 배지, 탐색기 메타 등). 예외는 레일 알림 점 숫자(9px, 12px 원 안)와 에이전트 로고 글리프(10px)로, 디자인 시스템 표에 적었다.
  - 검증: 번들, runs·scheduler, `./desktop.ps1 -Test` 통과. 실제 창 CDP에서 11px 이하 글자의 잘림(말줄임 없이 부모 밖으로 나감) 검사: 창 1920·1376·1160·1040·980·800·640px, 비교 화면 1376·1160·1100px, 탐색기 195px와 도구 패널 225·240·260px 모두 0건, 가로 넘침 0. 도구 패널 225px 화면 확인.
  - 미검증: 375px급 좁은 창(실제 창 최소 폭 미확인), `--fg3` 토큰 대비는 12번 아래에서 해결했다.
12. [x] 정리(재평가 F3·A4, P3). 상한 목록 아래 설명 문단(projects.js:400)과 비교 안내 `좌우 비교 · 패널 폭이…`(style.css:401)를 지운다. 탐색기 화살표 키 이동(roving tabindex)을 검토한다.
  - 2026-12-19 완료(Claude Code). 상한 목록 아래 설명 문단을 지웠다. 파일 전송 안내는 파일 선택 영역에, 적용 범위는 창 제목 '권한 상한 · 폴더의 모든 대화'에 이미 있다. 좌우 비교 안내 문구를 지우고, 좌우일 때 빈 안내 줄은 칩 제목 표시용으로 높이만 남겼다(상하 비교의 '입력할 워커를 선택하면 작성창이 열려요'는 작성창이 접히는 동작 안내라 유지). 탐색기에 ↑↓·Home·End 이동을 넣었다(app.js keydown, 보이는 버튼과 summary 순서, 닫힌 그룹 안은 `checkVisibility`로 제외, 입력 필드에서는 동작 안 함). Tab 정지 수는 그대로이며 roving tabindex는 `render()`가 트리를 다시 그려 포커스 위치 보존이 필요해 넣지 않았다.
  - 검증: 번들, runs·scheduler, `./desktop.ps1 -Test` 통과. 생성 번들에 두 문구 0건. 실제 창 CDP에서 예시 그룹 닫힘·열림 각각 ↓ 순회가 보이는 순서대로 이동하고 End는 마지막 '새 대화', Home은 첫 '새 대화'. 좌우 비교에서 빈 안내 줄의 `::after`가 none, 높이 16px 유지.
  - 미검증: 실제 키보드 입력(스크립트 keydown으로 확인), 스크린 리더 낭독, 로컬 프로젝트 등록 상태의 상한 목록 화면(코드와 번들로만 확인).

- [x] `--fg3` 토큰 대비(10번 남은 것, 2026-12-19 Claude Code). 11개 테마를 실제 창 CDP로 재어, 표면과 그 위 hover·elev 겹침(배지·카드·행 hover)에서 4.5:1이 안 되던 6개 테마의 `--fg3`를 색상 유지·명도만 조정했다. Slate `#788296`→`#7F889B`(style.css 기본값과 디자인 시스템 표도 갱신), Titanium `#7F848C`→`#888D94`, Dusk `#837A99`→`#8E86A2`, Copper `#897D71`→`#94897D`, Paper `#707A8C`→`#5C6573`(data.js `surfacePalettes`), 샌드는 `--fg3`가 `--dim`이라 테마 색 `736556`→`64584B`. 선택 배경(`--sel`) 위 메타는 어떤 단일 값으로도 양쪽을 맞출 수 없어 `.selected`·`.approvalResult`·메뉴 hover 안의 time·small·.small·.sub를 `--fg2`로 올렸다(단일 클래스 특이도라 gold·good·red 같은 색 유틸리티는 유지).
  - 검증: 번들, runs·scheduler, `./desktop.ps1 -Test` 통과. 실제 창 CDP에서 11개 테마 × 도구 탭 6개의 `--fg3` 글자(테마당 206~222개) 최저 대비: Slate 4.72(이전 3.85~4.35), Titanium 4.88, Dusk 4.79, Copper 4.76, Paper 5.07(이전 3.73), 샌드 5.01(이전 4.09), 나머지 5개 테마 6.43 이상(변경 없음). 계산상 각 테마 최악 표면 + hover 겹침에서도 4.6 이상. Git 탭 선택 커밋의 메타가 `--fg2`, 선택 행의 색 표시(good) 유지.
  - 미검증: 사용자 정의 강조색 조합, 배경 이미지·투명도 설정을 켠 상태, 실제 hover 상태의 픽셀 측정(합성 계산으로 대신함).
아래 검증 명령을 사용한다. 새 예시 프로필로 1366×820, 1440×900, 1920×1080, 2560×1440과 좁은 패널을 확인한다. 네이티브 검사와 릴리스 빌드는 순차 실행한다. 기존 out/Skiff-Explorer/Skiff.exe는 인계 시점 빌드이므로 수정 후 재빌드한다. 실연결과 모의 IPC 결과는 구분해 기록한다. 기능 후속 후보는 통합 테스트 허용 명령 관리와 부분 병합 복구다.

### 이전 로컬 프로젝트 작업 기록

1. ~~Windows 메인 창에서 임시 프로젝트 등록, 한글 파일, 취소·다른 루트 파일 선택·재시작 후 복원·등록 해제~~ 2026-12-18 확인(파일 선택 창의 한글 파일 고르기는 미검증).
2. ~~로컬 프로젝트 트리 탐색~~ 2026-12-18 완료(아래 기록). Windows 실기기 트리 펼치기·선택·전송도 2026-12-18 확인.
3. ~~수정 요청 승인 흐름 회귀 테스트~~ 2026-12-18 완료.
4. [명령 실행과 파일 생성·삭제 설계](13-permissions.md#설계-제안--로컬-프로젝트의-명령-실행과-파일-생성삭제)의 단계 1(생성·삭제 제안)과 구현 순서 2(권한 단계 저장)는 2026-12-18 완료. 구현 순서 3(단계 2: Codex 승인 요청 연결)도 2026-12-18 완료. 에이전트 단계는 2026-12-18 다른 ADE처럼 승인 요청·편집 허용·대신 승인·전체 액세스(2~5)로 재구성했다([에이전트 단계](13-permissions.md#에이전트-단계-2026-12-18-구현)). 사용자 Codex 하네스는 다른 ADE처럼 그대로 쓰기로 했다. 질문 도구(계획 먼저)와 작업 기록 압축, 추가 권한 요청 연결, Windows 실기기 1·2차 확인(승인·거절·질문·중단·앱 종료 중 대기, 생성·삭제 승인과 휴지통 복원, 등록·해제)도 2026-12-18 완료. 이후 공통 실행 계층과 세 공급자 연결, 사용량과 한도 소진 인계를 구현했다. 최신 검증 범위는 아래 현재 상태에 정리한다.

### 변경 경로와 검증

- [프로젝트 UI](../prototype/projects.js) → [네이티브 선택과 저장](../src-tauri/src/project.rs)에서 local_projects, list_tree, select_sources, pick_sources, review_source를 처리한다.
- [대화와 전송](../prototype/codex.js) → [에이전트 공통 계층](../src-tauri/src/agent.rs)의 agent_chat·agent_answer·agent_cancel·agent_models·agent_providers·agent_auth·agent_login·agent_usage가 공급자를 고르고, [Codex 어댑터](../src-tauri/src/codex.rs)(App Server), [Claude 어댑터](../src-tauri/src/claude.rs)와 [Node 연결 파일](../src-tauri/src/claude-bridge.mjs)(Agent SDK), [Antigravity 어댑터](../src-tauri/src/antigravity.rs)(ACP)가 공급자별 프로토콜을 처리한다. 실연결 테스트는 `codex::live_*`, `claude::tests::live_claude`, `antigravity::tests::live_antigravity`, `agent::tests::live_usage`(모두 `--ignored`, 임시 폴더)다. [IPC 등록](../src-tauri/src/main.rs)과 [스크립트 순서](../prototype/index.html)도 함께 확인한다.
- 기본 검증은 아래 순서로 실행한다. Cargo는 Rust 도구가 PATH에 있는 셸에서 실행한다. Windows 빌드 준비는 [데스크톱 가이드](../desktop-guide.md)를 참고한다.

~~~powershell
node prototype/bundle.cjs
node prototype/runs.test.cjs
node prototype/scheduler.test.cjs
cargo test --locked --manifest-path src-tauri/Cargo.toml
./desktop.ps1 -Test
~~~

실제 구독 검증은 별도다. 임시 파일의 읽기와 저장은 `cargo test --locked --manifest-path src-tauri/Cargo.toml project::tests::live_project -- --ignored`로 확인한다. 네이티브 대화 검증은 [연결 문서](17-agent-connections.md)를 따른다.

## 이전 탐색기 및 구현 기록

[Explorer 재평가 2](c1/explorer/recheck.md) · 2026-12-19 실제 창 CDP(127.0.0.1 전용 포트, 임시 프로필) 측정. Audit 16/20, Critique 30/40(단일 맥락). 이전 1~8번 지적은 모두 해결로 판정했고 다음 작업은 C1 목록 9~12번이다. 제품 코드는 변경하지 않았다.

[Explorer 재평가](c1/explorer/review.md) · Windows 릴리스 화면 및 Chrome 번들 검증. Audit 16/20, Critique 27/40. 이전 워커 비교보다 평가 범위가 넓다. 다음 작업은 실행 권한과 폴더 상한 구분, 접힌 프로젝트의 현재 위치 표시다. 네이티브 CDP는 정책으로 미실행. 이번 평가에서 제품 코드는 변경하지 않았다.

### C1 탐색기 시각 보완

- 기존 반응형 여백과 글자 크기를 유지하고 프로젝트 추가 위치, 아이콘, 세션 연결선과 선택 표시, 헤더 물결을 정리했다. prototype/projects.js, workspace.js, style.css 참고.
- 번들, runs, scheduler, Windows 네이티브 스모크 통과. 새 프로필 예시로 1366×820, 1440×900, 1920×1080, 2560×1440 및 폭 195px에서 가로 넘침 없음. 혼합 DPI와 다중 모니터 이동은 미검증이며 다음 실기기 점검에서 확인한다.

### 실제 명령 기반 통합 검증과 탐색기 가독성

- main 작업 트리의 src-tauri/src/project/team/suite.rs에서 명령 실행, 제한 시간과 중단, 출력 수집, 권한·커밋 재확인을 담당한다. project/team.rs가 테스트 미통과 시 멀티 레포 최종 병합을 차단한다. prototype/projects.js에서 기존 자연어 지침을 실행하지 않고 testCommand를 별도로 저장한다. team.js와 workspace.js는 종료 결과 및 로그를 표시한다. 최초 네이티브 명령 허용은 해당 레포 조합의 후속 실행에도 적용된다. 로컬 사용자 권한이므로 신뢰할 수 있는 코드만 허용한다.
- [혼합 실연결 검사](17-agent-connections.md) 통과. 실제 Codex → Claude Code Haiku → AGY Neon High를 고정 순서로 배정해 각 레포에서 무작위 확인값 전달, node probe.js 종료 코드 0 및 성공 로그, 세 레포 병합과 워크트리 여섯 개 정리를 확인했다. 테스트 프로세스 96개 종료 확인. 이후 smoke용 스크립트 원문 확인과 승인 대기 중 취소 처리를 보완했다. Rust 실제 프로세스로 0·7 종료 코드, stdout·stderr, 타임아웃·중단을 검사했다. 모의 IPC에서 성공 문구가 있어도 코드 7이면 양쪽 병합 호출이 없는지 확인했다.
- prototype/style.css와 app.js에서 기본 폭 238px을 창 폭에 맞춰 확장하고 상단 여백, 행 높이, 글자 크기를 키웠다. 수동 폭은 유지한다. 기존 238px 저장값은 기본값과 구별할 수 없어 자동 폭을 적용한다. Chrome 예시 데이터에서 1366×820, 1440×900, 1920×1080, 2560×1440 및 195px 패널에서 가로 넘침이 없었다. Windows 실기기 혼합 DPI와 최초 승인 창 직접 조작, 실제 공급자 자동 선택 조합은 미검증이다. 번들·실행 상태·스케줄러, Rust 47건(12건 제외), 기본 네이티브 검사와 릴리스 컴파일 통과. 실행 중인 Skiff-Tabs 파일 잠금으로 복사 단계만 실패하여 out/Skiff-Integration/Skiff.exe와 별도 ZIP을 만들고 빌드 원본과 해시 일치를 확인했다. 후속 후보는 허용 명령 관리 및 부분 병합 복구다.

### 프로젝트 관리, 메인 대화 및 의존성 실행

- main 작업 트리의 prototype/projects.js, style.css, app.js에서 레포별 역할·권한 설명, 기본 레포, 통합 테스트 지침과 마지막 상위 대화 복원을 정리했다. 메인 옆 워커 개수로 목록을 펼친다. 오른쪽 작업 패널에 레포와 선행 작업을 표시한다.
- prototype/data.js에서 서로 다른 레포의 워커를 독립 대화로 바꾸던 저장 처리를 수정했다. parentUid로 연결을 복원하며 실행 권한은 여전히 워커의 localId에서 확인한다. prototype/team.js, codex.js에서 분배 계획을 메인 타임라인에 남긴다. 실행·검증 중 메인 질문은 현재 문맥과 작업 상태를 포함한 별도 도구 없는 요청이다. 실행 중 지시를 자동 변경하지 않는다.
- prototype/scheduler.js, scheduler.test.cjs, index.html을 함께 유지한다. 작업 번호·순환 사전 검사, 선행 보고 전달, 동일 폴더 직렬화와 실패 전파를 담당한다. 레포 간 통합 테스트는 자동 병합 대상이 2개 이상일 때 통합 워크트리에서 검증 모델이 수행한다. 기본 레포에서 실행할 지침을 설정할 수 있다. 이후 명령 기반 통합 검증으로 교체했다.
- Windows 실제 Codex 임시 저장소 두 개로 병렬 검사 통과 후 교차 레포 부모 연결 오류를 수정하고 SKIFF_DEPENDENCY_TEST 검사도 통과했다. 백엔드 선행, 프론트엔드 대기, 메인에 질문, 모든 워커 보고, 통합 지침을 포함한 검증과 병합 및 정리까지 확인했다. 추적한 테스트 프로세스 각각 84개, 99개가 종료됐다. 이후 탐색기·작업 패널을 정리했다. 최종 번들, runs.test.cjs, scheduler.test.cjs, Rust 45개(12개 제외), 기본 네이티브 검사와 SideBySide 릴리스 빌드 통과.
- 모의 IPC에서 두 워커 결과와 새로고침 후 부모 복원, 진행 중 질문, 권한 차단, 후속 작업에 선행 결과 전달, 통합 검증 실패 시 양쪽 최종 병합 미호출을 확인했다. 등록 창 너비 검사는 1366×820, 1440×900, 1920×1080, 2560×1440, 860×740, 390×844에서 수행했다. 실제 혼합 공급자 의존성 작업, 외부 CI 연동, OS 다중 선택 및 혼합 DPI는 미검증이다. 후속 검증 범위는 위 항목 참조.

### 프로젝트 중심 멀티 레포

- main 작업 트리의 prototype/projects.js, workspace.js, app.js, codex.js, team.js와 src-tauri/src/project.rs, project/team.rs에 반영했다. 기존 폴더는 단일 프로젝트로 유지한다. 프로젝트 추가/설정에서 새 레포 다중 선택, 기존 등록 묶기, 역할·기본 레포·권한 설정을 제공한다. 기타 대화와 예시는 접어 두었다. 세션의 기존 실행 경로와 저장 기록은 유지한다.
- Windows SKIFF_MULTI_TEST 실연결 통과. 임시 레포 2개 등록 후 실제 Codex 메인이 역할별로 선택하고 워커 2개 병렬 실행, 각 레포 검증 및 로컬 병합, 파일 격리와 워크트리 4개 정리를 확인했다. 테스트 프로세스 61개 종료 확인. 이후 다중 폴더 선택기와 권한 조작을 보완했다. 최종 번들, runs.test.cjs, Rust 45개 통과(12개 제외), 기본 네이티브 검사와 Windows 릴리스 빌드 통과.
- Chrome 모의 IPC에서 다중 등록, 그룹 및 역할 복원, 레포 권한 상향 확인과 부족 시 실행 차단, @레포명 선택 및 잘못된 이름 거부, 등록 창 너비(1366·1440·1920·2560·860px)를 확인했다. 실제 OS 다중 선택 조작, 호스트 간 매핑, 다중 레포 혼합 공급자, 최종 병합 도중 일부 실패는 미검증이다. 프로젝트 구성은 로컬 프로필에 저장한다. 여러 레포의 최종 병합은 원자적이지 않다. 이후 의존성 실행과 통합 검증은 위 항목 참조.

### 정리 후 워커 재개 및 메인 보고 정돈

- [실연결 검사](17-agent-connections.md)의 SKIFF_WORKER_RESUME 경로를 prototype/native-smoke.js, bundle.cjs와 src-tauri/src/project.rs, project/team.rs에 추가했다. Windows 4단계 Codex, Claude Code Haiku, Antigravity Neon High가 임시 Git 작업 후 정리된 워크트리에서 직접 지시를 이어받았다. 이전 공급자 ID, 무작위 키 회상, 원본 파일, 워커 브랜치와 후속 파일 격리, 메인 보고가 모두 통과했다. 최초 검증은 파일 끝 줄바꿈으로 보류되어 LF·CRLF를 허용하도록 테스트 목표만 명확히 하고 재실행했다. 두 실연결 실행에서 추적한 테스트 자식 프로세스는 종료 후 남지 않았다. 정리와 앱 재시작을 한 번에 거치는 경우는 미검증이다.
- 이후 prototype/team.js, workspace.js에서 워커 내용을 접어 메인에 개별 지시·원문이 반복되지 않게 했다. 내역 및 결과 공유는 그대로 유지한다. Chrome 모의 IPC에서 성공 보고 접기, 워커 원문 이동, 실패 자동 펼침 및 진행 표시 너비를 1366×820, 1440×900, 1920×1080, 2560×1440, 860×740에서 확인했다. 실제 세 공급자 검사는 표시 변경 전 수행했다. 변경 후 번들, runs.test.cjs, 기본 네이티브 검사 및 Windows 별도 릴리스 빌드가 통과했다. 혼합 DPI와 다중 모니터는 미검증이다.

### 충돌 해결 및 완료된 워크트리 정리

- main 작업 트리의 prototype/team.js, src-tauri/src/project/team.rs에서 중간 통합 충돌 시 메인 모델이 같은 통합 세션에서 해결하고 남은 워커 병합을 계속한다. 근거가 부족한 판단만 메인 대화의 질문에 답하기에서 받는다. 취소, 실패, 앱 재시작 시 자동 재개하지 않는다.
- 성공 후 해당 배치의 최종 반영된 깨끗한 폴더만 git worktree remove로 정리한다. 정리에 실패한 경로의 브랜치와 사유를 메인에 보고한다. 브랜치는 유지하며 직접 지시 시 같은 위치에 다시 체크아웃한다. 후속 작업은 자동 재병합되지 않는다.
- 번들, runs.test.cjs, Rust 45개 통과(12개 제외), 기본 네이티브 검사, Windows 릴리스 빌드 및 SKIFF_TREE_TEST 통과. 임시 저장소에서 Codex 워커 두 개의 shared.txt 추가 충돌을 메인 모델이 두 줄로 합치고 검증, 최종 반영, 워크트리 세 개 정리를 완료했다. Chrome 모의 IPC에서 판단 질문과 답변 후 완료, 대기 중 중단을 확인했다. 실제 정책 충돌 질문, 바이너리·이름 변경 충돌 및 여러 공급자 간 충돌은 미검증이다. 다음 작업 후보는 보류된 통합 복구 및 브랜치 수명 관리다.
- 테스트 운영 주의. 임시 Chrome 모의 인증 응답 누락 시 설정 화면이 반복 렌더링된 사례가 있다. 모의 agent_auth에 유효한 응답을 제공하고, 테스트 타임아웃 시 해당 테스트가 생성한 브라우저 하위 프로세스까지 종료됐는지 확인한다. 이전 잔류 테스트 프로세스 정리 및 메모리 회복을 확인했다.

### 독립 워크트리와 자동 로컬 병합

- main 작업 트리의 prototype/team.js, codex.js, src-tauri/src/project/team.rs, project.rs, main.rs에서 분배 및 Git 실행을 연결했다. Git 루트에서 권한 4·5단계이며 메인이 독립적인 병렬 작업으로 판단한 배치에 적용한다. 시작 HEAD에서 분기하여 작업별 커밋, 중간 통합, Git diff 검사, 메인 모델의 검증 대화, 시작 브랜치에 fast-forward 순으로 실행한다. 최종 로컬 병합은 추가 승인 없이 진행한다. 푸시와 자동 삭제는 하지 않는다.
- Windows SKIFF_TREE_TEST 실연결 통과. 번들, runs.test.cjs, Rust 45개 통과(12개 제외), 기본 네이티브 검사 및 SideBySide 릴리스 빌드 통과. 임시 저장소에서 4단계 Codex 워커 두 개가 파일을 각각 작성하고 통합 검증 및 자동 최종 반영까지 확인했다. Rust 임시 Git 검사에서 정상 병합, 충돌, 원본 수정 및 대상 브랜치 전환 보류를 확인했다. [재현 방법](17-agent-connections.md).
- 워크트리는 커밋 기준이다. 미커밋 변경이나 의존성 복사는 지원하지 않는다. 워커의 무시되지 않은 새 파일도 커밋 대상이다. 작업 중단, 해결되지 않은 충돌 및 검증 실패 시 통합 경로를 보존하고 자동 병합은 재개하지 않는다. 재실행, 브랜치별 정책과 워크트리별 파일 탐색은 후속 작업이다. 테스트 명령은 검증 에이전트가 판단한다. 혼합 공급자·5단계·5명 동시 분리 실행은 미검증이다.

### 실제 멀티 에이전트 분배

- 자동 분배 변경 후 Windows SKIFF_TEAM_TEST=1 두 차례 통과. 두 모델을 모두 명시한 경우와 기본 Claude Code Haiku + 개별 지정 Antigravity gemini-4-neon-high를 조합한 경우 모두 병렬 분석, 결과 종합, 직접 대화, 순차 승인·중단을 확인했다. 번들 및 runs.test.cjs 통과. Chrome 모의 IPC에서 설정 저장과 새로고침 복원, 모델 누락 시 초안 유지와 실행 차단, 워커 없이 직접 처리 확인. 실제 한국어 모델 별칭 전체와 모든 자연어 표현은 미검증이다.

- main 작업 트리의 [팀 실행](../prototype/team.js), codex.js, projects.js와 [Rust 실행 관리](../src-tauri/src/agent.rs)를 연결했다. 실연결 메인 입력에서 자동 분배한다. 설정 → 에이전트에서 기본 워커 모델을 저장한다. 초기값은 메인과 동일하며 요청별 지정이 우선한다. [흐름과 범위](05-agent.md), [실연결 테스트](17-agent-connections.md)를 참조한다.
- Windows 네이티브 SKIFF_TEAM_TEST=1 통과. 이후 승인 상태 표시 갱신과 메인 입력 길이 검사를 보강하고 번들, runs.test.cjs, Rust 기본 44건(실연결 전용 12건 제외), 기본 네이티브 검사, Windows 릴리스 빌드와 실행을 확인했다. 임시 프로젝트에서 Codex 자동 분배 → Claude Code와 Antigravity 병렬 분석 → Codex 종합 → Claude Code 직접 지시와 동일 공급자 세션 재개 → 메인 결과 표시를 확인했다. 같은 폴더의 2단계 순차 실행에서 첫 워커 승인 대기 중 중단, 두 번째 워커 초안 보존·명령 거절과 결과 파일 부재를 확인했다. Chrome 모의 IPC에서 후속 결과를 메인 요청에 포함하고 페이지 재로드 후 부모 관계가 유지되는지 확인했다.
- 별도 워커 버튼이나 분배안 검토 없이 실행한다. 요청 패턴으로 계획 호출을 선별하고 메인 모델이 분배를 결정한다. 자연어 오분류 가능성이 있고 계획에는 현재 지시만 포함한다. 직접 처리하려면 “워커 없이”를 사용한다. 공급자별 구독을 사용하고 워커가 선택한 파일 또는 프로젝트 권한을 물려받는다. 공유 폴더 내 실행은 순차 처리하고 독립 워크트리는 병렬 처리한다. 앱 종료 후 진행 중인 팀을 자동 재시작하지 않는다. 실제 5개 워커 동시 부하, 동일 공급자 다중 로그인, 워크트리별 동시 편집과 병합은 미검증이다. 독립 워크트리 검증은 위 항목 참조.

### P1 · 대화와 파일 변경 확인

- main 작업 트리에서 [Markdown 렌더러](../prototype/markdown.js)를 기본 대화, 워커 비교, 봇 답변에 연결했다. markdown-it 15.1.0과 Highlight.js 11.13.0의 브라우저 배포 파일 및 라이선스는 prototype/에서 오프라인 번들에 포함한다. HTML 실행과 외부 리소스 로드는 비활성이다. 답변 256,000자 초과는 일반 텍스트, 코드 32,000자 초과는 구문 강조 없이 표시한다.
- [프로젝트 트리](../prototype/projects.js)는 파일 변경 이벤트와 종료·창 포커스·세션 전환에 반응한다. 활성 창에서 펼친 폴더도 주기적으로 확인한다. 대화 전체를 다시 그리지 않고 트리만 갱신한다.
- [Rust 비교](../src-tauri/src/project/changes.rs)와 agent.rs가 단계 2~5에서 실행 전후 차이를 수집한다. codex.js에서 실행별 답변에 저장하고 작업 패널과 대화에 표시한다. [한계와 제외 대상](17-agent-connections.md#프로젝트-실행-후-파일-확인)을 확인한다. 폴더 전체의 내용이나 Git diff를 읽지 않는다.
- 번들, runs.test.cjs, Rust 기본 43건(실연결 전용 12건 제외), Windows 기본 및 SKIFF_AGENT_TEST=1 네이티브 검사, -SideBySide 빌드 통과. 세 공급자가 각각 단계 3에서 만든 edit.txt가 실제 디스크, 해당 실행의 답변 요약과 탐색기에 나타났다. 첫 검사에서 다른 답변의 요약을 찾던 단언을 실행 ID로 제한하고 재검증했다. 기존 실행 중인 앱은 유지했고 새 빌드는 out/Skiff-Tabs/Skiff.exe다.
- Chrome에서 코드 복사와 원문 복사, 줄바꿈, 표, 긴 코드, 외부 리소스 차단, 경로 이스케이프와 390~2560px 너비를 확인했다. 모의 IPC로 하위 폴더 추가·삭제, 초안과 초점 유지, 스트리밍 후 중단 시 요약 유지를 확인했다. 실제 외부 동시 편집의 정확한 작성자 식별과 장시간 대형 저장소 측정은 미검증이다.

### 실행 중 종료와 재시작 복원 (2026-12-19 Claude Code)

- [codex.js](../prototype/codex.js): 에이전트 답변을 받는 동안 약 1초마다 저장한다. 실행 중 종료 후 재시작하면 받은 부분 답변을 남기고 끝에 "앱이 종료돼 응답이 여기서 끊겼어요."를 붙인다. 받은 글자가 없으면 기존 안내("이전 연결이 종료됐어요…")를 쓴다. 상태는 중단, 열린 승인은 "응답 없음 · 실행 종료", 공급자 세션 ID는 유지한다. [runs.test.cjs](../prototype/runs.test.cjs)에 이 복구 경로의 오프라인 검사를 추가했다.
- 검증: 번들, runs·scheduler, `./desktop.ps1 -Test` 통과. 릴리스 빌드, 임시 프로필, 저장소 밖 임시 샘플 폴더 3개(권한 2)로 실연결 확인. 세 공급자를 동시에 실행하던 중 앱 프로세스를 강제 종료했다. codex·claude·agy와 node 하위 프로세스 6개가 모두 종료됐다(실행별 Job Object). 재시작 후 세 대화 모두 중단 상태이며 Claude Code 부분 답변 7,429자, Antigravity 2,842자가 남았다. Codex는 첫 글자 전이라 안내 문구가 표시됐다. 같은 대화에 질문을 보내 세 공급자 모두 종료 전 기억 키를 회상했고 공급자 세션 ID가 같았다. 실행 모드는 0으로 돌아왔다. 창을 정상적으로 닫은 경우(Claude Code)도 하위 프로세스가 종료됐고 부분 답변 1,503자가 남았다.
- 관찰: 긴 답변에서 Claude Code는 바로 스트리밍한다. Codex와 Antigravity는 첫 글자까지 20초 이상 걸렸다. 그 사이 종료하면 답변이 남지 않는다.
- 미검증: 명령 승인 대기 중 종료, 워커·통합 실행 중 종료(`team.phase='interrupted'` 경로), 두 창 이상 열린 상태에서의 종료, 운영체제 종료·로그오프.

### Windows 네이티브 P0 · 단계 4·5 및 재시작 검증

- [재시작 검사](../restart-test.ps1)와 [WebView 시나리오](../prototype/restart-smoke.js)를 추가했다. main 작업 트리의 Windows 네이티브 테스트 빌드를 동일한 임시 프로필에서 서로 다른 프로세스로 3회 실행했다. Codex, Claude Code, Antigravity 모두 실제 구독으로 통과했다.
- 공급자별 단계 4와 단계 5에서 파일 작성 및 검증용 Node 명령 수행을 확인했다. 수동 승인 요청은 0건이었고 프로세스 종료 후 결과 파일 12개를 검사했다. 안전한 폴더 내부 작업에 대한 결과이며 모든 명령을 자동 승인한다는 의미는 아니다.
- 두 차례 종료 후 재개에서 대화 UID, 공급자 세션 ID, 이력 길이, 직전 단계의 임의 문자열 회상이 모두 일치했다. 프로젝트 권한 상한은 남고 실행 모드는 0으로 복귀한다. 5단계를 자동 재사용하지 않는다. 마지막 회상은 단계 2에서 진행했다.
- 실행 방법과 범위는 [연결 문서](17-agent-connections.md)를 참고한다. 일반 앱의 사용자 프로젝트, 권한, WebView 프로필을 사용하지 않는다. 실연결 후 번들, runs.test.cjs, Rust 기본 검사 41건, ./desktop.ps1 -Test를 다시 통과했다. 테스트 임시 폴더와 WebView 프로필은 OS 임시 디렉터리에 남는다.

### Windows 네이티브 P0 · 세 공급자 실행, 중단 및 재개

- main 작업 트리의 [공통 실행 계층](../src-tauri/src/agent.rs)은 중단 시 정리 완료까지 새 실행과 추가 승인 응답을 받지 않는다. Windows에서 CLI와 브리지 하위 프로세스를 실행별 Job Object로 정리한다. 이전 세션을 재개할 때 다른 ID를 받으면 대화 ID를 교체하지 않고 실패로 처리한다.
- [Codex](../src-tauri/src/codex.rs)는 독립 CLI로 실행할 때 부모 앱의 등록 정보가 샌드박스를 updateRequired로 오인하게 하던 문제를 해결했다. 단계 2~4의 ready 검사를 유지한다. 중단 후 최대 2초 동안 해당 턴의 종료를 기다린다. [Antigravity](../src-tauri/src/antigravity.rs)는 ACP 초기화·재개 응답을 기다릴 때도 중단을 감지한다.
- [공급자 표시](../prototype/codex.js)는 실제 대화의 provider를 기준으로 한다. 과거 model=2로 저장된 Claude Code·Antigravity 대화의 헤더, 답변 작성자, 빈 대화, 도구 패널, 첨부 안내에 Codex나 OpenAI가 표시되던 문제를 수정했다. 기존 대화 데이터를 일괄 변경하지 않는다. 예시 대화는 원래 모델 표기를 유지한다.
- 공급자 마크를 헤더, 답변 작성자, 입력창, 세션 목록, 새 대화 메뉴와 설정에 적용했다. [마크 원본](../prototype/marks/)은 번들에 포함된다. 세 공급자의 model=2 과거 대화에 대해 네이티브 테스트에서 마크와 이름을 확인했다. Chrome에서 Slate와 밝은 테마의 응답 작성자 마크를 캡처하고 SVG 디코딩을 확인했다.
- [실연결 검사 방법](17-agent-connections.md#windows-네이티브-실연결-회귀-검사)과 [테스트 코드](../prototype/native-smoke.js)를 참조한다. Windows WebView2에서 임시 폴더와 실제 구독을 사용했다. 세 공급자 모두 단계 2 명령 거절·승인 대기 중 중단 후 결과 파일 없음, 이전 세션 ID 유지와 임의 문자열 회상, 단계 3 편집 파일 기록을 확인했다. 상한 2에서 3·4·5로 직접 요청하면 거부됐고, 중단 후 만료된 응답도 거부됐다. SKIFF_AGENT_TEST=1과 SKIFF_LIVE_TEST=1을 함께 실행해 통과했다. 앱 종료 2초 후 샘플링한 하위 프로세스 중 PID와 생성 시각이 모두 일치하는 잔여 프로세스는 0개였다. 마크 추가 후에는 실제 모델 요청 없이 번들 생성, runs.test.cjs, 네이티브 회귀 검사, Windows 릴리스 빌드와 실행 응답을 확인했다.
- 오프라인 Rust 41건 통과, 실연결 전용 12건은 기본 실행에서 제외했다. Windows 하위 프로세스 종료, 초기화 대기 중 중단과 세션 ID 불일치 테스트가 포함된다. Chrome에서 너비 980·1366·1440·1920·2560px로 세 공급자의 과거 대화 표기를 확인했다.
- 이번 검증은 숨겨진 네이티브 테스트 창에서 수행했다. 사용자 저장소, 실행 중 강제 종료 복구, 혼합 DPI는 이번 범위에서 미검증이다. 중단 이전에 수행된 작업은 자동으로 되돌리지 않는다. 단계 2의 모든 작업을 묻는다고 가정하지 않는다. 각 CLI의 정책과 사용자 설정에 따라 일부 편집이나 도구가 자동 허용될 수 있다.
- 일반 데모 대화, 봇·루틴, 공용 승인함, Git과 SSH는 여전히 예시다. SQL은 로컬 SQLite다. 다음은 실행 도중 종료 복구와 대형 프로젝트의 변경 감지 성능 확인이다.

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

최신 순서는 [다음 작업](#next)에 있다. 아래는 이전 기록이다. [적응형 비교 재평가](c1/adaptive/review.md)에서 제안한 오류 원문 위치 유지와 좁은 워커 칩 안내는 이후 C1 작업(8번 등)에서 반영했다.

C1 후속 작업에서 prototype/app.js, panels.js, style.css에 재시도 워커 한정 중단 확인, 컨텍스트 미확인 대비, 전송 버튼 확대를 반영했다. 번들, 실행 상태 테스트와 Windows 네이티브 테스트 통과. Chrome에서 W2만 중단되고 현재 메인과 W3는 계속 실행되는 것을 확인했다. 실제 공급자 중단 및 실기기 터치 미검증. 비교 시안 중 B와 A를 채택했다.

1. 🔶 Windows 한글 IME 입력과 두 모니터에서 분리·도킹과 창 닫기를 검증하고 실패한 경우 재현 조건을 기록한다. 2026-12-19 합성 IME 이벤트와 프로그램 좌표 분리·재도킹까지 확인(위 "이전 인계" 3·4번). 실물 IME와 실제 드래그는 남았다.
2. ~~에이전트 실행 중 앱을 종료한 경우와 재시작 후 공급자별 대화 복원을 확인한다.~~ 2026-12-19 확인(아래 "실행 중 종료와 재시작 복원").

새 세션에서는 “AGENTS.md와 docs/HANDOFF.md를 읽고 현재 Git 상태를 확인한 뒤 이어서 작업해 줘”로 시작할 수 있다.
