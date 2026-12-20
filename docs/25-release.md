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

## 다음 릴리스 만들기

1. `src-tauri/Cargo.toml`의 skiff 패키지 버전과 `src-tauri/tauri.conf.json`의 버전을 같은 세 자리 숫자 형식으로 올린다. `cargo check --manifest-path src-tauri/Cargo.toml`로 잠금 파일을 동기화하고 변경 범위를 검토한다.
2. 플랫폼별 네이티브 검사를 마친 후 깨끗한 작업 폴더에서 PowerShell 7로 `./desktop.ps1 -Package`를 실행한다. Windows는 NSIS 3.13을 해시 검증 후 캐싱한다. `SKIFF_MAKENSIS`로 컴파일러 경로를 지정할 수 있다. 두 플랫폼의 결과물은 `out/release`에 생성된다.
3. 승인된 커밋에 `vX.Y.Z` 형식의 주석 태그를 달고 해당 태그를 푸시한다. 같은 태그에 다른 바이너리를 덮어쓰지 않는다.
4. 실기기에서 검증한 설치 파일과 해시를 GitHub Releases에 올린다. 또는 `gh workflow run release.yml --ref vX.Y.Z`로 해당 태그를 빌드해 비공개 초안을 만든다. 초안의 산출물도 직접 설치 검증한 뒤 공개한다. 자동 업데이트는 제공하지 않는다.
