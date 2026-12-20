# Skiff Lab

Skiff의 에이전트, Git, 터미널과 브라우저를 한 프로젝트에서 검증하기 위한 로컬 웹 앱이다. 테스트 계정과 가상 데이터만 사용한다.

## 만들기

Skiff 폴더에서 `node lab/create.cjs`를 실행하면 상위 폴더의 `skiff-lab`에 복사한다. 경로를 인수로 넘겨 위치를 바꿀 수 있다. 대상은 새 폴더여야 한다. 부모 폴더는 미리 존재해야 한다. 각 레포에는 원격이 없으며 초기 커밋과 `lab-v1` 태그가 있다. Skiff 자체의 Git 기록에는 영향을 주지 않는다.

## 실행하기

생성된 폴더에서 Node 24, npm, Git을 사용한다. Docker Compose가 실행 중이면 PostgreSQL 18을 전용 볼륨에 만든다. Docker가 없으면 설치된 PostgreSQL의 `initdb`, `pg_ctl`로 별도 클러스터를 만든다. 최초 설치 때 `LAB_DB=local` 또는 `LAB_DB=docker`로 지정할 수 있다. 필요한 경우 `LAB_PG_BIN`을 PostgreSQL bin 폴더에 맞춘다. `LAB_PORT`, `LAB_API_PORT`, `LAB_PG_PORT`로 설치 전에 포트를 바꿀 수 있다.

```sh
npm run lab:setup
npm run lab:start
npm run lab:status
npm run lab:check
npm run lab:sql
npm run lab:sql -- "SELECT state, count(*) FROM tasks GROUP BY state"
npm run lab:build
npm run lab:stop
```

웹 기본 주소는 http://127.0.0.1:5179 이다. API는 4317, PostgreSQL은 55439를 쓴다. 계정은 화면에서 바로 선택한다. 브라우저 외부에서 DB에 직접 접속할 때는 DB와 사용자를 모두 `skiff_lab`으로 지정하고 스키마도 `skiff_lab`을 사용한다. 이 인스턴스의 임시 비밀번호는 `.skiff-lab/pg-pass`에 있다. 설정, 로그, 클러스터는 네 레포 바깥의 `.skiff-lab`에만 남긴다. 이 폴더를 공유하거나 커밋하지 않는다.

`lab:seed`는 마이그레이션과 최초 데이터 적용 여부를 확인하고 누락된 단계만 실행한다. `lab:reset`은 샘플 회원, 업무, 게시글, 활동과 요청 기록을 교체한다. 코드와 Git 변경은 유지한다. `npm run lab:reset -- --large`는 회원 1만 명과 업무 10만 건을 만든다. `lab:check`는 임시 회원, 업무, 게시글을 만들고 지운다. 활동과 요청 로그는 남는다. 항상 `npm run lab:stop`으로 마친다.

## 실제 PostgreSQL 편집기

[Phase 5](../docs/23-phase5.md)의 조회 전용 계정은 Lab을 실행하고 Skiff 저장소에서 `node lab/reader.mjs ../skiff-lab`으로 한 번 만든다. 기본 사용자 `skiff_lab`은 Lab 관리용이다. 앱에서는 `skiff_lab_reader`를 사용한다.

## Skiff 등록

1. 네이티브 앱 왼쪽의 **프로젝트 +**를 누르고 **구성 불러오기**를 선택한다.
2. 생성된 루트의 `skiff.project.json`을 연다. 기본 레포는 `lab.infra`이고 같은 프로젝트에 `lab.db`, `lab.api`, `lab.front`가 순서대로 표시된다.
3. 역할, 폴더와 통합 명령 `node verify.mjs`를 확인하고 **저장 후 새 대화**를 누른다. 미리보기만으로 폴더를 등록하거나 명령을 실행하지 않는다. 새 폴더의 기본 실행 모드는 자동 승인이다. 이미 등록된 폴더의 권한 상한은 그대로 유지한다.

수동으로 추가할 때도 첫 레포와 명령을 동일하게 지정한다. 매니페스트에는 경로·역할·통합 명령만 담는다. 구성 파일 옆에 있는 직접 하위 폴더를 읽으며 기기 간 호스트나 권한을 공유하지 않는다.

### 실행 환경 구분

- 웹과 API를 실행하는 위 명령은 운영체제 터미널에서 **Lab 루트**를 작업 폴더로 사용한다. Skiff 안에서도 그 호스트의 로컬 에이전트에 각 레포 범위의 작업을 요청할 수 있다.
- PostgreSQL은 전용 인스턴스다. `npm run lab:sql`은 `lab.db/workload.sql`을 실행한다. 예를 들어 `npm run lab:sql -- "SELECT count(*) FROM tasks"`로 건수를 확인한다. 실행기는 읽기 전용 트랜잭션에서 한 문장만 실행하고 첫 100행을 표시한다.
- 네이티브 메인 창에서 실제 터미널·SSH와 로컬 PostgreSQL을 지원한다. 내장 브라우저는 예시 환경이다. DB 탭의 SQLite 예제와 Lab의 PostgreSQL은 서로 다른 데이터다. 실제 화면은 개발 서버가 표시하는 주소를 브라우저에서 연다.

### 반복 가능한 시나리오

| 확인할 기능 | 요청이나 조작 | 확인할 결과 |
|---|---|---|
| 한 레포 작업 | `@lab.front`에서 완료한 업무도 검색할 수 있도록 변경해 줘. | Git에서 해당 레포만 선택하고 변경 파일과 diff 확인 |
| 레포 간 의존성 | `@lab.db`의 업무에 우선순위를 추가하고 `@lab.api`와 `@lab.front`에 같은 계약을 적용해 줘. `@lab.infra`에 계약 검사를 추가해 줘. | DB 작업의 계약을 후속 작업에 전달하고 검사 명령의 종료 코드가 0일 때만 통합 |
| 병렬 실행과 복원 | 독립 워크트리로 작업을 나눈 다음 워커가 실행될 때 창을 닫고 다시 연다. | 기존 대화에 작업 결과와 통합 보고가 각 한 번만 표시됨 |
| 워커 후속 지시 | 정리된 워커의 대화를 열어 앞서 고친 파일을 읽고 요약해 달라고 요청한다. | 기존 공급자 대화와 같은 워커로 이어지며 필요한 트리만 다시 생성 |
| 데이터 규모 | `npm run lab:reset -- --large` 실행 후 `npm run lab:sql`과 회원 검색을 시험한다. | 회원 10,000명, 업무 100,000건. 일반 `lab:reset`으로 24명, 96건 복원 |

### 검증과 복구

통합 테스트에는 `SKIFF_REPOS`로 참여 레포의 워크트리 경로가 전달된다. `node verify.mjs`는 `lab.infra`에서 실행하며 깨끗한 Git 체크아웃에서 설치 없이 동작한다. 기본 검사는 구조와 일부 계약을 확인한다. 추가 검증은 `lab.infra/*.check.mjs`에 기본 내보내기 함수로 작성한다. 인수는 레포명별 경로다. 실제 웹·API·DB 검사는 통합 후 Lab 루트에서 `lab:build`, `lab:start`, `lab:check`, `lab:sql`로 따로 수행한다.

`lab:reset`은 DB의 예시 데이터를 교체한다. 소스 변경과 기존 작업은 유지한다. 초기 소스와 비교할 때 각 레포에서 `git diff lab-v1`을 사용한다. 완전히 새 환경이 필요하면 기존 Lab을 중지하고 Skiff에서 `node lab/create.cjs ../skiff-lab-next`처럼 다른 새 경로로 생성한다. 테스트가 끝나면 `npm run lab:stop`과 `npm run lab:status`로 중지를 확인한다.

로컬 개발 전용이다. 테스트 로그인, 로그, DB와 개발 서버를 네트워크에 공개하지 않는다.
