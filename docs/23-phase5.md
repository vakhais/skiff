# 23. Phase 5 · PostgreSQL 조회

## 사용법

1. [Skiff Lab](../lab/README.md)을 실행하고 Skiff 저장소에서 `node lab/reader.mjs ../skiff-lab`을 한 번 실행한다. 신뢰하는 Lab 경로만 지정한다. 기존 역할이나 pgpass 파일은 덮어쓰지 않는다. 기본 포트는 55439다. 기존 파일이 있다면 별도의 절대 경로를 `PGPASSFILE`에 지정하고 데몬에도 같은 환경을 적용한다.
2. 이전 버전의 앱과 데몬은 진행 중인 작업이 끝난 후 함께 교체한다. 프로젝트 대화의 메인 창에서 **DB → DB 연결 관리 → 연결 등록**을 연다. PostgreSQL, 개발, `127.0.0.1`, 실제 포트, DB `skiff_lab`, 사용자 `skiff_lab_reader`를 입력한다. 조회할 레포를 확인한다.
3. 에이전트는 **메인** 또는 **워커**와 **에이전트 스키마·SQL 조회 허용**을 함께 켠다. 기존 연결은 조회가 기본 꺼짐이다. 스키마와 데이터 조회 정책을 각각 정할 수 있다. 개발·스테이징의 기본은 자동, 운영은 승인 요청이다. 공유 대화는 별도 허용이 필요하다.
4. **DB**에서 연결을 선택한다. 사용할 수 있는 DB가 하나이면 편집기만 먼저 열린다. 스키마를 확인하거나 SQL을 입력하고 Ctrl/Cmd+Enter로 실행한다. 선택한 부분이 있으면 그 부분만 실행한다. 행을 우클릭하면 수신자와 내용을 확인한 뒤 대화 초안에 추가할 수 있다. 실행 중인 탭은 중지한 뒤 닫는다. 최근 닫은 탭 5개는 연결별로 복원할 수 있다. [네이티브 화면과 회귀 검사](24-ux.md)를 참고한다.

```sql
SELECT m.id, count(t.id) AS pending
FROM skiff_lab.members m
LEFT JOIN skiff_lab.tasks t ON t.owner_id=m.id AND t.state <> 'done'
GROUP BY m.id
ORDER BY pending DESC, m.id
LIMIT 5;
```

대화에서 “Skiff 연결 도구로 Lab 스키마를 보고, 미완료 업무가 많은 회원 5명의 ID와 건수를 알려 줘. 동률은 ID 오름차순으로 정렬해 줘.”라고 요청할 수 있다.

## 실행 계약

- [SQL 편집기](../prototype/postgres.js)는 호스트·레포·연결·버전·탭별로 초안과 결과를 창 메모리에서 분리한다. 승인 화면은 선택된 SQL의 사본을 사용한다. 예제 SQLite, 분리 창 또는 다른 컴퓨터의 대화로 실제 연결을 넘기지 않는다.
- [MCP](../src-tauri/src/host/tools/bridge.rs)의 `postgres_schema`와 `query_postgres`는 실행에 발급된 짧은 연결 번호를 쓴다. 탭을 열 필요가 없다. 데몬에서 대상 버전과 역할, 공유 범위, 작업별 정책을 다시 확인한다. SQL 원문과 결과가 모델에 전달될 수 있다.
- [데몬](../src-tauri/src/host/tools/database.rs)은 로컬 IPv4 루프백 전용이다. Windows의 `%APPDATA%/postgresql/pgpass.conf`, macOS의 `~/.pgpass` 또는 `PGPASSFILE`에서 일치하는 항목만 읽는다. 맥 파일 권한은 0600이다. 관리자 역할은 거절한다. Lab의 별도 계정에 회원 일부 열과 업무·게시글 SELECT만 부여한다. 예를 들어 회원 이메일은 제외되므로 회원 테이블에서 `SELECT *`는 실패한다.
- 매번 새 읽기 전용 트랜잭션으로 실행하고 롤백한다. 직접 입력은 200행, 모델 조회는 50행, 스키마는 200행까지 반환한다. 최대 64열, 값당 1,024자, 행 데이터 약 48KB다. 값은 문자열 또는 NULL로 받는다. 문장 제한은 8초, 잠금 대기는 2초다. 선택문 하나만 받고 내부 세미콜론, 여러 문장, 직접 쓰기와 DDL은 거절한다. 읽기 전용 트랜잭션 자체는 함수의 모든 외부 효과를 격리하지 않는다. 신뢰하는 DB와 제한된 계정을 사용한다.
- 외부 DB용 TLS, MySQL·MariaDB 등 추가 드라이버, 쓰기·DDL, 장기 트랜잭션, 분리 창 PostgreSQL, 프로젝트 간 원격 재위임 실측은 후속 범위다. 탭 전환과 앱 종료를 구분한다. 현재 SQL 초안은 앱을 종료하면 사라진다.

## 2026-12-20 검증

[검사 코드](../tests/native/database.cjs)는 별도 Lab에서 임시 계정으로 실제 데몬을 호출한다. `node tests/native/build.cjs TOOLS` 후 `node tests/native/database.cjs <격리한 Lab 경로> ui codex claude antigravity`로 재현한다. Lab은 미리 setup을 마쳐야 한다. 맥에서는 [로그인 세션](18-macos.md)의 mac-gui.sh를 사용한다. 공급자 실행은 실제 구독을 사용한다.

- Windows와 macOS arm64에서 Codex·Claude Code·AGY 각각 메인과 워커로 실행했다. 총 12건 모두 스키마·SQL·호스트 승인 각 1회와 결과를 확인했다. 역할을 테스트에서 지정했고 모델에 같은 SQL을 제공했다. 자동 팀 구성이나 자유 질의 생성까지 시험한 결과는 아니다.
- 양쪽 네이티브 편집기와 공급자 결과가 Lab 원본 조회와 일치했다. 회원 ID/미완료 건수는 12/4, 1/3, 10/3, 11/3, 13/3이었다. 선택 영역 단축키, 탭과 대화 초안, 권한 차단, 계정에서 제외한 열, 다중 문장, 쓰기, 오래된 버전, 취소, 행 제한, NULL, 한글을 검사했다.
- 최초 취소 검사는 테스트 클라이언트가 같은 소켓에서 응답을 기다렸다. 실제 앱처럼 두 연결로 분리해 통과했다. 맥의 SSH 환경에서 Claude Code·AGY가 실패해 로그인 데스크톱 세션에서 재검증했다. Windows Git 완료 테스트는 5.14초가 걸려 기존 5초를 초과했다. 검사 대기를 최대 20초로 조정했다.
- 양쪽 JS 8개 묶음, Windows 네이티브 창 검사, 배포 데몬의 도구 목록과 PTY를 확인했다. Windows 배포 데몬에서 실제 로컬 Lab 조회와 이메일 열 거절도 확인했다. 이후 [데스크톱 사용성 점검](24-ux.md)에서 Windows 패널 너비별 SQL 검사를 추가했다. macOS 배포 앱의 수동 SQL 입력과 실기기 IME는 미검증이다.
