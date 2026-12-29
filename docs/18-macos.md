# 18. macOS 개발과 원격 테스트

[Phase 4 검증 절차](22-phase4.md)에서 macOS arm64의 zsh, OpenSSH, 세 에이전트 실행 결과를 확인한다. SSH 검사는 맥에서 별도 테스트 서버를 사용한다.

로드맵 1단계는 Windows와 macOS에서 메인 1개와 워커 4~5개를 실행해야 끝난다. 두 OS 모두 2026-12-19 워커 5개 실연결을 통과했다([Windows](HANDOFF.md#2026-12-19--워커-5개-실연결-claude-code), 맥은 아래 6단계). 이 문서는 Windows PC에서 맥북을 원격으로 빌드·테스트하는 방법과 macOS 작업 기록을 정리한다. Claude Code, Codex, Antigravity 모두 같은 방법을 쓴다.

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

```bash
t=$(mktemp); GIT_INDEX_FILE=$t git read-tree HEAD; GIT_INDEX_FILE=$t git add -A; tree=$(GIT_INDEX_FILE=$t git write-tree); rm -f $t
git push -f mac "$(git commit-tree $tree -p HEAD -m 'wip for mac'):refs/heads/main"
```

`git stash create`는 새 파일을 빼므로 쓰지 않는다. 위 방법은 별도 인덱스로 새 파일까지 담고 실제 인덱스는 건드리지 않는다(Git Bash).

오프라인 검사:

```powershell
ssh skiff-mac 'export PATH=/opt/homebrew/bin:$HOME/.local/bin:$PATH; cd ~/project/skiff && node prototype/bundle.cjs && node prototype/runs.test.cjs && node prototype/scheduler.test.cjs && cargo test --locked --manifest-path src-tauri/Cargo.toml'
```

Finder 실행처럼 최소 PATH에서 CLI 탐색을 확인한다. cargo는 PATH가 필요하므로 테스트 실행 파일을 직접 실행한다.

```powershell
ssh skiff-mac 'cd ~/project/skiff/src-tauri && export PATH=/opt/homebrew/bin:$PATH && bin=$(cargo test --locked --no-run 2>&1 | grep -oE "target/debug/deps/skiff-[0-9a-f]+" | head -1) && env -i HOME="$HOME" SHELL="$SHELL" USER="$USER" PATH=/usr/bin:/bin:/usr/sbin:/sbin "$bin" --ignored login_shell --nocapture'
```

### 실연결은 `mac-gui.sh`로

agy는 로그인 정보를 macOS 키체인에 둔다. SSH 세션은 로그인 키체인을 열 수 없어 agy가 `not signed in`으로 보인다. [mac-gui.sh](../mac-gui.sh)는 명령을 로그인한 사용자의 데스크톱 세션(launchd `gui/<uid>`)에서 실행하고 출력과 종료 코드를 그대로 돌려준다. 현재 폴더와 Homebrew·`~/.local/bin` PATH를 쓰며 SSH 환경 변수는 넘기지 않는다. 맥이 로그인 상태여야 한다.

```powershell
ssh skiff-mac 'cd ~/project/skiff && ./mac-gui.sh "SKIFF_REAL_PROVIDERS=1 cargo test --locked --manifest-path src-tauri/Cargo.toml -- --ignored --test-threads=1 live_claude live_antigravity live_chat live_project"'
ssh skiff-mac 'cd ~/project/skiff && ./mac-gui.sh "pwsh -NoProfile -File five-test.ps1"'
ssh skiff-mac 'cd ~/project/skiff && ./mac-gui.sh "pwsh -NoProfile -File restart-test.ps1"'
```

[대화 재개 실연결 검사](05-agent.md)는 앱을 세 차례 실행하며 같은 WebKit 프로필을 사용한다. SSH에서는 아래 두 작업을 한 번의 GUI 작업으로 묶어 실행한다.

```powershell
ssh skiff-mac 'cd ~/project/skiff && ./mac-gui.sh "node tests/native/build.cjs SESSION_RESUME && node tests/native/session-resume.cjs codex claude antigravity"'
```

smoke 빌드는 맥에서 `WEBVIEW2_USER_DATA_FOLDER` 값으로 WebKit 저장소(`profile_identifier`)를 실행마다 따로 만든다. Windows에서 이 변수가 WebView2 프로필을 나누는 것과 같다. 일반 빌드는 기본 저장소를 쓴다. 저장소는 `~/Library/WebKit/skiff/WebsiteDataStore/<id>`에 실행마다 약 650KB씩 남으므로 테스트 후 휴지통으로 옮긴다.

강제 종료 확인은 `holds_group_until_killed`를 백그라운드로 실행해 출력의 `GRANDCHILD` pid를 확인하고, 테스트 프로세스를 `kill -9`한 뒤 그 pid와 `skiff-reaper`가 사라졌는지 본다.

원격 `main`으로 되돌린다(맥 작업 폴더 수정이 없을 때만).

```powershell
ssh skiff-mac 'cd ~/project/skiff && git fetch -q origin && git status --porcelain | grep -q . || git reset -q --hard origin/main'
```

긴 빌드는 백그라운드로 실행하고 출력을 파일로 받는다. 화면 확인은 Skiff 창만 찍는다. 전체 화면(`screencapture -x`)은 사용자의 다른 창까지 담기므로 쓰지 않는다. CoreGraphics로 Skiff 창 번호를 찾아 `screencapture -x -o -l <창 번호>`로 찍고 `scp`로 가져온 뒤 바로 지운다. 다른 창 뒤에서 연(`open -g`) 창은 그려지지 않아 빈 화면이 나오므로, 사용자에게 묻고 앞으로 가져와 찍는다. 이때 맥의 개인정보 보호 및 보안 → 화면 기록에서 SSH(`sshd-keygen-wrapper`)를 허용해야 한다. macOS WebView에는 Windows의 CDP 포트가 없으므로 smoke 빌드의 출력과 스크린샷으로 확인한다.

### 두 기기 사이의 대기열

실제 Windows와 맥을 연결해 원격 대기열을 검사한다. 한쪽은 창 없이 데몬만, 다른 쪽은 창을 띄운다. 스크립트 공급자와 임시 저장소를 쓰므로 구독 한도를 쓰지 않는다. 실사용 앱과 다른 포트를 쓴다. 두 기기에 같은 소스를 두고 각각 `node tests/native/build.cjs QUEUE`로 빌드한 뒤 Windows에서 실행한다.

```powershell
$env:SKIFF_QA_MAC_ROOT = '<맥의 테스트 사본>'
node tests/native/queue-devices.cjs mac 10
node tests/native/queue-devices.cjs windows 10
```

첫 인자는 창을 띄우는 기기다. 맥의 SSH 이름은 `SKIFF_QA_MAC`(기본 `skiff-mac`), 단계 기록을 둘 폴더는 `SKIFF_QA_LOG`로 정한다. 실행마다 요청 10건, 취소 2건, 대화 2개를 만들고 데몬 기록으로 실행 횟수를 센다. 실패한 실행은 다시 시도하지 않고 그대로 출력한다. 기록에는 연결 상태, 명령 이름, 짧은 ID, 결과, 걸린 시간만 남는다. 메시지, 주소, 경로, 토큰은 남기지 않는다.

한 기기에서는 `queue-peer.cjs`로 같은 과정을, `queue-peer.cjs --cuts`로 [강제 종료 지점](45-request-ownership.md#임시-대화에서-실제-대화로)을, `queue-peer.cjs --unpair`로 [페어링 해제](45-request-ownership.md#페어링-해제)를 확인한다.

### 예약 중 승인과 질문

[4단계 도구 검사](06-bot-routine.md#4단계-검사)는 양쪽의 임시 데몬을 연결한다. Mac에서는 PostgreSQL 실행 파일과 Node용 `pg` 경로, `SKIFF_BOT_LIVE=1`을 `mac-gui.sh`에 전달하는 명령 안에서 지정한다. 실행 중인 DB 서비스에 연결하거나 기존 앱의 연결 프로필을 쓰지 않는다.

[3단계 검사](06-bot-routine.md#3단계-검사)는 두 기기의 격리 프로필에서 예약 직후 창이 실제로 종료됐는지 확인한다. 실연결은 위의 로그인 세션에서 실행한다. `--paired`에 두 기기에서 같은 교환 폴더와 포트를 지정한다. `--relay`에서는 맥 창만 다시 열어 두 기기의 질문에 답한 뒤 맥 창을 종료한다. 그다음 Windows 창만 열어 같은 실행의 명령을 승인한다.

기본 검사 빌드는 프로필에 전달 기록만 남긴다. OS 알림은 실사용 앱과 식별자가 다른 별도 테스트 번들로 검사한다. [주 실행 파일의 알림 모드](14-notifications.md#데몬만-실행-중일-때)를 사용해 알림 센터에서 각 요청의 등록과 회수를 대조한다. 임시 권한과 일반 권한을 구분하고 실제 클릭 이동과 배너 노출은 별도 항목으로 기록한다.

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
| 실기기 검증 후 | agy 1.6.1 설치·로그인. Windows·맥 Rust 56 통과, 맥 실연결 아래 6단계 모두 통과 |
| 빌드 도구 | Xcode, Homebrew Rust 1.95, Node 25, git 2.53, PowerShell 7.7 |
| 에이전트 CLI | Codex(`/opt/homebrew/bin`), Claude Code·agy(`~/.local/bin`) 로그인됨, Agent SDK는 도구 폴더에 설치 |
| 첫 검사 | bundle·runs·scheduler 통과. Rust 컴파일 성공, 46 통과·5 실패·15 제외 |
| 빌드와 창 후 | 맥 `desktop.ps1 -Test` 통과, `out/Skiff.app` 생성·실행. Windows `-Test`·`-ExitTest` 통과 |
| 경로 정리 후 | Windows Rust 55 통과, 맥 55 통과·18 제외. 맥 Agent SDK 설치, Claude Code 준비 완료 |
| 프로세스 정리 후 | Windows Rust 53 통과, 맥 53 통과·17 제외. 맥 미사용 `mut` 경고 해소 |
| CLI 탐색 후 | Windows Rust 53 통과, 맥 52 통과·16 제외(로그인 셸 실연결 1건 추가) |
| 경로 테스트 정리 후 | Rust 51 통과·0 실패·15 제외. Windows 전용 프로세스 정리 테스트 1건은 3단계에서 맥 판을 만든다. `agent.rs` `Process::spawn`의 `mut`가 맥에서 미사용 경고를 낸다(3단계에서 함께 정리) |

## macOS 작업 기록

### 2026-12-20 · Phase 3

[두 운영체제 검증 기록](21-phase3.md)에서 빌드별 실행 순서를 확인한다. 별도 임시 경로에서 Apple Silicon 릴리스, 독립 데몬 재시작, Git 및 연결 관리 창, Codex·Claude Code·AGY 도구 호출과 양방향 공유를 확인했다.

- SSH에서 띄운 WKWebView는 표시 요청 후에도 `document.hidden`이 참일 수 있다. 이전 Git 검사가 외부 변경을 기다리다 멈춘 원인이었다. 격리한 Git 테스트 번들만 가시성 조건을 우회하고 백그라운드 테스트 창에만 유휴 제한 예외를 적용한다. 일반 앱은 보이지 않을 때 조회를 멈춘다. 실제 전경 복귀 동작은 별도 확인이 필요하다.
- 맥에서 확인한 Codex CLI는 승인에 도구 이름을 생략하는 경우가 있었다. 어댑터가 실행 중인 구조화 이벤트 하나와 서버·인자가 일치할 때만 대상을 연결한다. 일치하지 않으면 별도 호스트 승인을 거친다.

### 이전 macOS 포팅

1~6단계를 모두 마쳤다. 각 단계 후 맥에서 오프라인 검사를 다시 실행했다.

1. ~~**Windows 경로 테스트 5건.**~~ 2026-12-19 완료. 테스트 픽스처는 Windows 경로로 적고, `agent::os_path`가 다른 OS에서 같은 경로를 그 OS 방식(`C:\work` → `/Users/dev/work`, AGY `/C:/work`도 동일)으로 바꾼다. 같은 단언이 두 OS에서 모두 실행된다. 맥 실연결 때 임시 폴더의 `/var`와 `/private/var`처럼 심볼릭 링크로 경로가 달라지는 경우 승인 화면의 프로젝트 내부 판정을 확인한다.
2. ~~**CLI 탐색.**~~ 2026-12-19 완료. [env_path.rs](../src-tauri/src/env_path.rs)가 시작 시 사용자 로그인 셸(`$SHELL -ilc`, fish 대응, 5초 제한)에서 PATH를 읽고 Homebrew·`~/.local/bin` 등 있는 설치 폴더를 더해 프로세스 PATH로 설정한다. 자식 프로세스도 같은 PATH를 받는다. Windows는 그대로다. Claude 탐색은 공통 `find_on_path`로 합쳤고 Codex의 win32 후보와 agy의 `AppData` 폴더는 Windows에서만 본다. 맥에서 최소 PATH로 실행하면 이전에는 하나도 찾지 못하던 git·node·codex·claude를 모두 찾았다(agy는 미설치). 셸 읽기에 약 0.6초가 걸려 맥 시작이 그만큼 늦어진다. 실제 Finder 실행은 5단계 번들 후 확인한다.
3. ~~**프로세스 정리.**~~ 2026-12-19 완료. Windows의 kill-on-close Job Object에 맞춰 macOS에서는 [agent.rs](../src-tauri/src/agent.rs) `Process`가 공급자·테스트 명령을 자체 프로세스 그룹으로 시작하고, 그룹 밖에 `/bin/sh` 감시 프로세스(`skiff-reaper`)를 둔다. 정상 종료 시 감시를 먼저 끝내고 그룹 전체를 종료한다. Skiff가 강제 종료되면 시스템이 감시의 stdin 파이프를 닫고 감시가 그룹을 종료한다. 감시도 자체 그룹이라 터미널의 Ctrl+C나 행업에 같이 끝나지 않는다. 맥에서 `group_is_killed_on_drop_and_when_skiff_dies`가 통과했고, 그룹을 가진 테스트 프로세스를 `kill -9`하자 손자 프로세스와 감시가 모두 종료됐다(`holds_group_until_killed`, 기본 제외). 한계: 하위 프로세스가 `setsid` 등으로 새 그룹을 만들면 따라가지 못한다. 맥 실연결에서 Codex 샌드박스 명령이 남는지 확인한다.
4. ~~**Windows 전용 경로.**~~ 2026-12-19 완료. 도구 폴더를 [agent.rs](../src-tauri/src/agent.rs) `tools_dir`로 합쳐 Windows `%LOCALAPPDATA%\Skiff\tools`, macOS `~/Library/Application Support/Skiff/tools`, 그 밖의 Unix `$XDG_DATA_HOME`(또는 `~/.local/share`)`/Skiff/tools`로 나눴다. Codex는 Windows에서 win32 실행 파일, 그 밖에서는 도구 폴더의 `node_modules/.bin/codex` 후보를 본다(agy 폴더는 2단계에서 정리). 맥 도구 폴더에 Agent SDK 0.3.352를 설치하고 `claude::ready_on_this_machine`(기본 제외)으로 Claude Code 준비 완료를 확인했다. 프론트엔드 단축키는 이미 Cmd를 Ctrl과 같이 받는다. 표시 문구와 `desktop.js`의 Ctrl 전용 처리는 5단계에서 본다. 등록 경로는 정규화(canonicalize)하므로 `/var`처럼 링크된 경로는 1단계 메모대로 실연결 때 확인한다.
5. ~~**빌드와 창.**~~ 2026-12-19 완료.
   - [desktop.ps1](../desktop.ps1)이 맥에서도 동작한다. Windows 전용 부분(SkiffBuild 캐시, 숨김 창, `.exe`)을 나눴다. `-Test`는 같은 smoke 검사를 실행한다. 일반 실행은 릴리스 빌드 후 `out/Skiff.app`(Info.plist, 빌드 때 `sips`·`iconutil`로 만든 `.icns`, ad-hoc 서명)과 `out/Skiff-macOS-<arch>.zip`을 만든다. 배포용 Developer ID 서명과 공증은 하지 않는다.
   - 창은 [tauri.macos.conf.json](../src-tauri/tauri.macos.conf.json)의 기본 제목 막대(Visible)를 사용한다. 분리 창도 AppKit 기본값을 유지한다. 전체 화면에서 macOS 버튼이 자동으로 숨겨져도 Skiff 상단 오른쪽에 전체 화면 종료 또는 확대·복원 버튼이 남는다.
   - 단축키: 표시는 이미 ⌘·⌥였다. 새로고침 막기와 도구 창 분리(`desktop.js`)를 맥에서 Cmd로 받는다.
   - 검증: 맥 `desktop.ps1 -Test` 통과, `Skiff.app`을 `open`으로 실행해 Skiff 창만 캡처했다. 창 버튼과 사이드바 제목이 겹치지 않고, 상태 표시줄에 Codex·Claude Code 사용량이 나와 Finder식 실행에서도 CLI를 찾는 것을 확인했다. Windows `-Test`·`-ExitTest` 통과.
   - 미검증: 분리 창과 도구 전체 화면 상단(`#nativeStrip`), 사이드바를 접은 상태, 전체 화면 모드, 라이트 테마. 창 버튼은 상단 바 중앙(y 18)에 있어 창 높이에 따라 사이드바 제목 줄보다 약간 위에 보인다.
6. ~~**실기기 검증.**~~ 2026-12-19 완료. 맥에서 임시 샘플로 실행했다. 모두 `mac-gui.sh` 경유.
   - 세 공급자: `live_claude`(대화·승인 2·3단계·계획 질문), `live_antigravity`, `live_review_files`, Codex `live_chat`·`live_project`·`live_create_delete`·`live_agent_approvals_and_sandbox`(macOS Seatbelt 샌드박스) 통과.
   - 워커 5개: `five-test.ps1` 통과. 동시 실행 최대 5, 실패·중단 워커 때문에 병합 보류 후 이어서 진행해 완료 워커는 다시 실행하지 않고 병합 1회, 워크트리 6개 정리.
   - 앱 종료와 복원: `restart-test.ps1` 4·5·6단계 통과. 세 공급자 모두 같은 대화 ID로 이어 가고 이전 내용을 기억했으며 디스크 수정과 명령 실행을 확인했다.
   - 테스트 스크립트: `five-test.ps1`·`restart-test.ps1`의 Windows 전용 경로(`\\?\`, `.exe`, 숨김 창)를 나눴다. 맥 등록 경로는 `realpath`(`/private/var/...`)로 적는다.
   - AGY 1.6.1 변화: 계획 모드 답을 텍스트로 보내지 않고 자기 대화 폴더(`~/.gemini/<프로필>/brain/<대화 ID>/*.md`)에 Markdown 파일로 쓰려 한다. 이전에는 계획 모드의 모든 쓰기 권한을 거절해 계획이 빈 답으로 끝났다(Windows도 같았다). [antigravity.rs](../src-tauri/src/antigravity.rs) `plan_note`가 그 대화의 노트 파일만 허용하고, 답 텍스트가 비면 그 파일 내용을 답으로 쓴다. 프로젝트 파일 쓰기는 그대로 거절한다.
   - 남은 프로세스: 테스트 후 Skiff·agy·감시 프로세스가 남지 않았다. 맥에 떠 있는 Codex `app-server` 데몬은 사용자의 Codex 앱 것이다.
   - 미검증: 5단계의 창 미검증 항목, 실제 Finder에서 연 `Skiff.app`으로 한 실연결 대화(테스트는 smoke 빌드).
