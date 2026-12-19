# 18. macOS 개발과 원격 테스트

로드맵 1단계는 Windows와 macOS에서 메인 1개와 워커 4~5개를 실행해야 끝난다. Windows는 2026-12-19 [워커 5개 실연결](HANDOFF.md#2026-12-19--워커-5개-실연결-claude-code)을 통과했다. 이 문서는 Windows PC에서 맥북을 원격으로 빌드·테스트하는 방법과 macOS 남은 작업을 정리한다. Claude Code, Codex, Antigravity 모두 같은 방법을 쓴다.

## 원격 테스트 흐름

```
Windows 작업 폴더 ──git push mac──▶ 맥 ~/project/skiff (작업 폴더 즉시 갱신)
        └──────── ssh skiff-mac "빌드·테스트" ────────▶ 출력을 읽고 다시 수정
```

- 맥과 Windows PC는 같은 Tailscale 계정에 연결돼 있다. 맥의 원격 로그인(SSH)이 켜져 있고 Windows의 테스트 전용 키만 허용한다.
- 맥 저장소는 테스트용 사본이다. 맥에서 직접 커밋하거나 원격 저장소로 푸시하지 않는다. `receive.denyCurrentBranch=updateInstead`라 푸시하면 체크아웃된 `main` 작업 폴더가 바로 바뀐다. 맥 작업 폴더에 수정이 남아 있으면 푸시가 거부된다.
- SSH 비로그인 셸의 PATH는 `/usr/bin:/bin:/usr/sbin:/sbin`뿐이다. 명령 앞에 `export PATH=/opt/homebrew/bin:$HOME/.local/bin:$PATH;`를 붙인다.
- 실연결 검증은 Windows와 같은 규칙을 따른다. 사용자 구독 한도를 쓰므로 요청받았을 때만 임시 샘플로 실행한다.

### 자주 쓰는 명령 (Windows PowerShell)

커밋한 현재 브랜치를 맥 `main`으로 보낸다. 로컬 브랜치를 고쳐 쓴 경우 `-f`를 붙인다. 맥 `main`은 원격 `main`과 달라도 된다.

```powershell
git push mac HEAD:main
```

커밋하지 않은 변경은 임시 커밋으로 만들어 보낸다. 로컬 브랜치와 작업 폴더는 바뀌지 않는다. 파일을 압축해 복사하면 Windows에서 실행 권한 비트가 바뀌어 맥에 가짜 변경이 생기므로 이 방법을 쓴다.

```powershell
git push -f mac "$(git stash create):refs/heads/main"
```

오프라인 검사:

```powershell
ssh skiff-mac 'export PATH=/opt/homebrew/bin:$HOME/.local/bin:$PATH; cd ~/project/skiff && node prototype/bundle.cjs && node prototype/runs.test.cjs && node prototype/scheduler.test.cjs && cargo test --locked --manifest-path src-tauri/Cargo.toml'
```

원격 `main`으로 되돌린다(맥 작업 폴더 수정이 없을 때만).

```powershell
ssh skiff-mac 'cd ~/project/skiff && git fetch -q origin && git status --porcelain | grep -q . || git reset -q --hard origin/main'
```

긴 빌드는 백그라운드로 실행하고 출력을 파일로 받는다. 화면 확인이 필요하면 `screencapture -x <파일>`로 찍어 `scp`로 가져온다. 이때 맥의 개인정보 보호 및 보안 → 화면 기록에서 SSH(`sshd-keygen-wrapper`)를 허용해야 한다. macOS WebView에는 Windows의 CDP 포트가 없으므로 smoke 빌드의 출력과 스크린샷으로 확인한다.

### 에이전트별 주의

- **Codex:** 샌드박스가 네트워크와 `~/.ssh` 접근을 막을 수 있다. `ssh`와 `git push mac`은 승인 요청으로 실행하거나 사용자가 허용한 권한에서 실행한다.
- **Antigravity:** 명령 확인 규칙에 따라 `ssh` 실행마다 승인이 필요할 수 있다. 터미널 명령으로 위 명령을 그대로 사용한다.
- **공통:** 맥 사용자 이름, Tailscale 주소, 기기 이름, 키는 각 PC의 `~/.ssh/config`에만 둔다. 문서와 커밋에 적지 않는다.

## 다른 Windows PC에서 설정하기

1. 테스트 전용 키를 만든다. `ssh-keygen -t ed25519 -f ~/.ssh/skiff_mac -N '' -C skiff-test`
2. `~/.ssh/config`에 별칭을 추가한다. 주소는 `tailscale status`에서 맥의 Tailscale IP를 확인한다.
   ```
   Host skiff-mac
       HostName <맥 Tailscale IP>
       User <맥 사용자>
       IdentityFile ~/.ssh/skiff_mac
       IdentitiesOnly yes
       ServerAliveInterval 30
   ```
3. 맥 사용자가 공개키 한 줄을 맥의 `~/.ssh/authorized_keys`에 추가한다.
4. 저장소에 원격을 추가한다. `git remote add mac skiff-mac:project/skiff`
5. `ssh skiff-mac 'sw_vers -productVersion'`으로 확인한다.

맥에 저장소가 없으면 `git clone https://github.com/vakhais/skiff.git ~/project/skiff` 후 `git config receive.denyCurrentBranch updateInstead`를 설정한다. 접속을 끊으려면 맥에서 원격 로그인을 끄거나 `authorized_keys`의 `skiff-test` 줄을 지운다.

## 맥 환경 (2026-12-19 확인)

| 항목 | 상태 |
|---|---|
| OS·칩 | macOS 26.4, Apple Silicon(arm64) |
| 빌드 도구 | Xcode, Homebrew Rust 1.95, Node 25, git 2.53, PowerShell 7.7 |
| 에이전트 CLI | Codex(`/opt/homebrew/bin`), Claude Code(`~/.local/bin`) 로그인됨. **agy CLI 미설치**, Antigravity 앱만 설치됨 |
| 첫 검사 | bundle·runs·scheduler 통과. Rust 컴파일 성공, 46 통과·5 실패·15 제외 |
| 경로 테스트 정리 후 | Rust 51 통과·0 실패·15 제외. Windows 전용 프로세스 정리 테스트 1건은 3단계에서 맥 판을 만든다. `agent.rs` `Process::spawn`의 `mut`가 맥에서 미사용 경고를 낸다(3단계에서 함께 정리) |

## macOS 남은 작업

순서대로 진행한다. 각 단계 후 맥에서 오프라인 검사를 다시 실행한다.

1. ~~**Windows 경로 테스트 5건.**~~ 2026-12-19 완료. 테스트 픽스처는 Windows 경로로 적고, `agent::os_path`가 다른 OS에서 같은 경로를 그 OS 방식(`C:\work` → `/Users/dev/work`, AGY `/C:/work`도 동일)으로 바꾼다. 같은 단언이 두 OS에서 모두 실행된다. 맥 실연결 때 임시 폴더의 `/var`와 `/private/var`처럼 심볼릭 링크로 경로가 달라지는 경우 승인 화면의 프로젝트 내부 판정을 확인한다.
2. **CLI 탐색.** Finder·Dock으로 실행한 앱은 셸 PATH를 받지 못한다. `codex`, `claude`, `agy`, `node`, `git`을 Homebrew(`/opt/homebrew/bin`, `/usr/local/bin`), `~/.local/bin` 등에서 찾거나 로그인 셸에서 PATH를 읽는다. 자식 프로세스에도 같은 PATH를 넘긴다.
3. **프로세스 정리.** Windows는 Job Object로 앱이 강제 종료돼도 자식이 남지 않는다. macOS는 프로세스 그룹을 만들고 종료 시 그룹 전체에 신호를 보낸다. `dropping_bridge_terminates_its_worker` 같은 Windows 전용 테스트의 macOS 판을 만든다.
4. **Windows 전용 경로.** `claude.rs`의 도구 폴더(`%LOCALAPPDATA%\Skiff\tools`), `codex.rs`의 win32 후보 경로, `antigravity.rs`의 `AppData/Local/agy/bin`을 macOS 위치로 나눈다.
5. **빌드와 창.** `desktop.ps1`의 Windows 전용 부분(SkiffBuild 캐시, MinGW)을 나누고 `.icns`와 번들 설정을 추가한다. 테두리 없는 창의 창 버튼 위치와 Cmd 단축키를 맞춘다.
6. **실기기 검증.** 세 공급자 대화·승인·재개, 워크트리, 앱 종료와 복원, 워커 5개(`five-test.ps1`)를 맥에서 실행한다. agy CLI 설치와 로그인은 사용자가 직접 한다.
