# Skiff 설치와 업데이트

[GitHub Releases](https://github.com/vakhais/skiff/releases)에서 같은 버전의 설치 파일과 `.sha256`을 내려받는다. 개발 도구 없이 설치할 수 있다. 실제 작업에 사용할 Git과 에이전트 CLI, 해당 공급자의 로그인과 필요한 런타임은 별도다.

## Windows x64

1. Edge WebView2 런타임이 있는 Windows에서 `Skiff-버전-windows-x64-setup.exe`를 실행한다. 첫 공개판은 게시자 서명이 없어 경고가 표시될 수 있다.
2. 현재 사용자 계정의 `%LOCALAPPDATA%\Programs\Skiff`에 설치한다. 시작 메뉴에서 Skiff를 실행한다.
3. 제거할 때는 Windows 설정의 설치된 앱에서 Skiff를 선택한다. 대화와 프로젝트 설정은 유지된다.

## macOS Apple Silicon

1. `Skiff-버전-macos-arm64.dmg`를 열어 Skiff를 Applications에 드래그하고 디스크를 추출한다. 개인용 설치는 Finder의 `~/Applications`에 복사해도 된다. Intel 맥용 빌드는 제공하지 않는다.
2. 복사한 앱을 실행한다. 자체 서명된 미리보기 앱으로 Apple Developer ID 서명과 공증은 없다. macOS가 실행을 제한할 수 있다. 회사의 기기 정책을 따른다.

## 버전 교체

- 작업과 대기 중인 승인 처리를 마친 뒤 모든 창을 닫는다. 창을 닫아도 데몬은 실행될 수 있다. 작업 관리자 또는 활성 상태 보기에서 기존 Skiff의 `skiffd` 종료를 확인한다. 실행 중인 데몬을 강제로 종료하면 작업이 중단될 수 있다.
- Windows에서는 같은 설치 경로로 새 설치 파일을 실행하고, 맥에서는 기존 앱을 새 앱으로 교체한다. 이전 ZIP 버전이나 다른 위치의 앱과 동시에 실행하지 않는다. 앱과 데몬은 반드시 같은 버전을 사용한다.
- 설치 전 PowerShell의 `Get-FileHash .\파일명.exe -Algorithm SHA256` 또는 맥 터미널의 `shasum -a 256 -c 파일명.dmg.sha256`으로 배포한 해시와 대조한다.

## 앱 내 업데이트 (0.1.1부터)

0.1.0은 설치 파일로 한 번 교체해야 한다. 새 앱에서 **설정 → 업데이트**를 열면 현재 버전을 확인할 수 있다. 시작 약 5초 후와 실행 중 6시간마다 공개 GitHub Releases를 조회한다. 자동 확인을 꺼도 수동 확인은 가능하다. 새 버전이 있으면 설정 아이콘에 화살표가 표시된다.

**업데이트 후 재시작**을 누르면 현재 플랫폼의 ZIP과 서명을 내려받는다. 분리 창은 먼저 도킹하고 작업과 승인·터미널을 마친다. 보류된 경우 같은 창에서 다시 시도할 수 있다. 앱은 로컬 작업 상태를 저장하고 데몬 종료를 확인한 후 교체한다. 맥에서는 DMG에서 직접 실행하지 말고 사용자에게 쓰기 권한이 있는 응용 프로그램 폴더로 복사한다. 설치가 끝나면 설정에서 실제 버전을 다시 확인한다.

### 0.1.4 이상에서의 복구

- 짧은 데몬 요청이 설치와 겹치면 150ms, 400ms, 900ms 간격으로 다시 확인한다. 독점 잠금을 잡은 뒤 작업, 미결 승인, 터미널, 쿼리와 설치 위치를 다시 확인한다. 실제 작업 보류는 자동 설치 예약으로 바뀌지 않는다.
- GitHub 조회와 파일 수신은 시스템 curl이 일시 오류로 분류하는 경우에 최대 3회 재시도한다. 재시도 시작 시간은 15초로 제한한다. 서명 오류에는 재시도하지 않는다.
- 설치 전 임시 파일에는 설치 경로와 파일 잠금이 있는 `.skiff-preparing` 표시를 둔다. 정상 종료 시 준비 파일을 버리고, 비정상 종료 시 다음 실행에서 같은 경로의 잠금이 풀린 준비 폴더만 정리한다. 도우미로 인계된 폴더, 백업, 다른 설치본, 알 수 없는 파일 및 표시가 없는 구버전 폴더는 자동 정리 대상에서 제외한다.

### 0.1.5 업데이트 진단

- Windows는 `%LOCALAPPDATA%\local.skiff.workspace\update.jsonl`, 맥은 `~/Library/Application Support/local.skiff.workspace/update.jsonl`에 기록한다. 앱과 데몬이 같은 파일에 기록하며 약 256KiB가 되면 다음 기록 시 비운다. 로그를 쓸 수 없어도 설치를 막지 않는다.
- 각 줄에는 UTC 기준 Unix 밀리초, 기록한 버전과 PID, 이벤트 코드, 재시도 번호가 있다. 대화, 명령, 경로, 서버 주소, 오류 원문은 넣지 않는다. `retry: 0`은 첫 시도다. `network_retry`는 시스템 curl이 제공하는 경우에만 기록한다.
- `prepare`에서 `prepared`까지 다운로드와 검증 상황을 보고, `save_failed`와 `sync_failed`는 저장과 동기화 문제로 구분한다. `daemon_stop` 다음 `lock_busy`는 요청 경합이다. `lock_acquired`의 retry 값으로 획득까지의 재시도 횟수를 확인한다.
- `blocked_approval`은 승인 대기, `blocked_terminal`과 `blocked_query`는 사용 중인 도구, `blocked_path`는 설치 경로 문제다. 실행·워커·체크아웃·후속 작업·통합 단계도 각각 다른 코드로 기록한다. `helper_started` 이후 새 버전의 `restart_ack`가 있어야 시작을 확인할 수 있다. 도우미 자체가 중단되면 마지막 단계까지만 남을 수 있다.

### 0.3.0 브라우저 연동

양쪽 앱을 같은 버전으로 업데이트한다. 프로젝트의 **브라우저** 탭에서 웹 연결을 선택한다. 에이전트의 브라우저 조작과 원격 기기의 화면 보기는 별도 권한이며 자동으로 켜지지 않는다. 미전송 화면과 마킹은 작성한 기기에 저장된다. [지원 환경과 권한](29-phase6-remote.md)을 확인한다.

### 0.2.0 업데이트 후 DB 확인

1. **설정 → 업데이트**에서 양쪽 앱의 현재 버전이 0.2.0인지 확인한다. 설치를 시작하면 앱이 다운로드, 서명 검증과 재시작을 맡는다. 자동 확인 설정은 새 버전 알림을 제어한다.
2. 연결을 등록한 컴퓨터에서 **설정 → 연결 권한 → 이 PC 연결 · 에이전트 권한**을 연다. 기존 로컬 PostgreSQL은 등록된 주소·포트·DB 이름·계정에 맞는 `pgpass`를 계속 사용한다. 기존 연결을 다시 등록할 필요가 없다.
3. **DB 접속 확인**으로 인증과 읽기 전용 계정을 확인한다. 기존 레포의 DB 탭에서 `SELECT 1`을 실행한다. 연결 목록이 비어 있다면 현재 프로젝트의 실행 컴퓨터와 레포 범위를 먼저 확인한다.
4. 페어링은 다른 컴퓨터에 DB 연결이나 비밀번호를 복제하지 않는다. 원격 기기의 직접 조회는 [연결별 권한](23-phase5.md#연결-등록)을 따른다. 업데이트 확인을 위해 공유 범위를 넓힐 필요가 없다.

### 배포 규칙

- 최근 공개 릴리스 30개에서 `v숫자.숫자.숫자` 형식의 가장 높은 버전을 확인한다. 0.1.2부터 정식 릴리스만 확인한다. 0.1.1은 사전 릴리스도 포함한다. 해당 플랫폼에 ZIP과 같은 이름의 `.sig`가 모두 있어야 알림 대상이다. 초안과 설치 파일만 있는 버전은 건너뛴다.
- [업데이트 코드](../src-tauri/src/update.rs)는 GitHub의 고정 저장소 경로에서만 받고 [내장 공개 키](../src-tauri/update.pub)로 파일명과 SHA-256에 대한 Ed25519 서명을 확인한다. 이 서명은 Windows 게시자 서명이나 Apple 공증과 별개다.
- [서명 도구](../packaging/sign-update.cjs)에는 빌드 서버와 분리해 관리하는 기존 키를 쓴다. 개인 키는 Git, Actions 아티팩트, 릴리스에 포함하지 않는다. 현재 키를 잃으면 기존 설치본에 새 키를 전달할 때 수동 교체가 필요하다.
- 같은 버전의 앱과 데몬을 함께 실행한다. 시작 확인을 받지 못했을 때는 기존 설치 경로 옆의 `.skiff-update-*` 백업을 확인한다. 30초 안에 시작이 확인되지 않는 경우 실행 중인 새 프로세스를 강제로 종료하지 않는다.

## 다음 릴리스 만들기

1. `src-tauri/Cargo.toml`의 skiff 패키지 버전과 `src-tauri/tauri.conf.json`의 버전을 같은 세 자리 숫자 형식으로 올린다. `cargo check --manifest-path src-tauri/Cargo.toml`로 잠금 파일을 동기화하고 변경 범위를 검토한다.
2. 플랫폼별 네이티브 검사를 마친 후 깨끗한 작업 폴더에서 PowerShell 7로 `./desktop.ps1 -Package`를 실행한다. Windows는 NSIS 3.13을 해시 검증 후 캐싱한다. `SKIFF_MAKENSIS`로 컴파일러 경로를 지정할 수 있다. 두 플랫폼의 결과물은 `out/release`에 생성된다.
3. 승인된 커밋에 `vX.Y.Z` 형식의 주석 태그를 달고 해당 태그를 푸시한다. 같은 태그에 다른 바이너리를 덮어쓰지 않는다.
4. 실기기에서 검증한 설치 파일과 해시를 GitHub Releases에 올린다. 또는 `gh workflow run release.yml --ref vX.Y.Z`로 해당 태그를 빌드해 비공개 초안을 만든다. 초안의 산출물도 직접 설치 검증한 뒤 공개한다. 플랫폼별 ZIP도 초안에 포함된다.
5. Windows 서명 PC에서 검증한 ZIP을 한 폴더에 모은 뒤 아래 명령으로 서명한다. 생성된 두 `.zip.sig`를 같은 버전의 초안에 추가하고 버전, 설치 파일, ZIP, 체크섬, 서명을 대조한 뒤 공개한다.

```powershell
$version = (Get-Content -Raw src-tauri/tauri.conf.json | ConvertFrom-Json).version
$archives = @("out/release/Skiff-$version-windows-x64.zip","out/release/Skiff-$version-macos-arm64.zip")
node packaging/sign-update.cjs "$env:LOCALAPPDATA/SkiffRelease/update.pem" @archives
```

### 업데이트 검사 재현

실사용 키가 필요 없다. 로컬에 Cargo 의존성과 macOS의 경우 기존 `out/Skiff.app` 번들을 준비한다. `node packaging/update-test.cjs`로 임시 프로필에서 두 버전의 실제 네이티브 앱을 빌드하고 별도 테스트 키로 검증한다. 이 검사는 로컬 파일을 배포 목록과 다운로드 응답으로 사용한다. 프로덕션 앱에는 테스트용 경로가 포함되지 않는다.
