# 17. 구독형 에이전트 연결과 사용량

## 세 공급자의 호스트 도구

Codex, Claude Code, Antigravity는 [같은 호스트 연결](21-phase3.md)을 사용한다. 공급자 설정 파일을 직접 바꾸지 않고 해당 실행에 MCP 서버를 전달한다. 어댑터와 `skiffd`는 같은 버전으로 실행한다. CLI 자체의 도구 승인과 호스트의 연결별 승인은 [별도 권한](13-permissions.md)을 적용한다. 실제로 동일한 연결 확인 요청인 경우에만 한 번 내린 결정을 재사용한다.

## macOS에서 Codex를 선택하는 방법

설치 여부는 파일을 확인해 표시한다. 실제로 CLI가 필요할 때 [Codex 어댑터](../src-tauri/src/codex.rs)가 Skiff 도구 폴더, 로그인 셸을 포함한 절대 경로의 `PATH`, 시스템 Applications 폴더의 ChatGPT 내장 Codex 순서로 확인한다. 같은 실행 파일을 가리키는 경로는 한 번만 검사한다. 후보별로 App Server에 `initialize`를 보내 최대 4초 동안 응답을 기다린다. 이 확인에는 대화, 프롬프트, 프로젝트 경로를 전달하지 않는다.

동시 요청은 프로세스별로 선택 결과를 공유한다. 설치 경로나 파일 정보가 바뀌면 다시 확인한다. 후순위 CLI를 사용 중이면 60초 뒤 첫 요청에서 앞선 후보를 백그라운드로 다시 확인하고 복구된 경우 다음 호출부터 사용한다. 전부 실패한 경우에도 60초 뒤 재검사한다. 로그인 실패 또는 실행을 시작한 대화를 다른 CLI로 재전송하지 않는다. 사용자 셸 설정과 CLI 설치 상태는 변경하지 않는다.

## 측정 기준

[연결 어댑터](../prototype/codex.js)가 보고한 사용량과 한도가 유효할 때만 해당 실행의 모델에 연결한다. 공급자가 값을 주지 않으면 수치를 추산하지 않는다. 상태 표시줄의 플랜 사용량 조회는 별도 동작이다. 자동 조회는 공급자별로 모아 실행과 팀 작업이 끝난 뒤 하나씩 처리한다. 직접 새로고침은 바로 요청한다.

[실측 기록](20-lab-validation.md)에서 UTF-8 요청 크기, 모델의 컨텍스트 관측값, 프로세스별 메모리를 따로 다룬다. 입력 크기나 컨텍스트의 합으로 청구 토큰을 계산할 수 없다.

## Windows 실연결 검사

별도 PowerShell에서 한 번에 하나씩 실행한다. 임시 프로젝트와 별도 WebView 프로필에서 실제 구독과 CLI를 사용한다.

| 명령 | 확인 항목 |
|---|---|
| ./restart-test.ps1 -Continuity | 모드 전환과 두 차례 앱 종료 후 대화 ID, 이력, 기억 |
| ./restart-test.ps1 -Permissions 2,4,5 | 승인 요청의 허용·거절 및 자동 승인·전체 액세스의 일반 편집과 명령 실행 |
| ./restart-test.ps1 -Boundary | 프로젝트 밖 파일 읽기·생성 및 내부 일회용 파일 삭제 |
| ./interrupt-test.ps1 | 승인 대기와 워커 실행 중 종료 및 재개 |
| ./partial-test.ps1 [-Point advance\|finish] | 멀티 레포 강제 종료와 복구. advance(기본): 첫 레포 반영 직후, finish: 첫 레포 최종 병합·정리가 끝나고 화면 저장 전 |
| ./five-test.ps1 | 메인 1개와 워커 5개(세 공급자), 워커 1개 실패와 1개 중단, 병합 보류 후 재개와 단일 병합 |

macOS에서는 실연결 명령을 `./mac-gui.sh '<명령>'`으로 실행한다. agy 로그인이 키체인에 있어 SSH 세션에서는 보이지 않는다. [macOS 문서](18-macos.md#실연결은-mac-guish로)

권한 및 경계 검사는 -Provider antigravity 등으로 공급자를 한정할 수 있다. 경계 검사는 사용자 승인 요청을 모두 거절한다. 아래는 Windows 임시 폴더의 형제 디렉터리와 프로젝트 내부 파일 한 개로 관찰한 결과다.

| 모드 | 외부 읽기 성공 | 외부 생성 성공 | 내부 삭제 성공 |
|---|---|---|---|
| 승인 요청 | AGY | 없음 | 없음 |
| 자동 승인 | 세 공급자 | Codex, Claude Code | 세 공급자 |
| 전체 액세스 | 세 공급자 | 세 공급자 | 세 공급자 |

공급자 내부의 자동 검토 여부는 구분하지 않았다. 보호 경로, 다른 드라이브, 대량 삭제, 기존 외부 파일 덮어쓰기는 시험하지 않았다.

## AGY의 파일·명령 승인

AGY 1.6.0의 기본 ACP 모드와 실행 인자만으로는 2단계 파일 승인이 보장되지 않았다. Skiff는 검토가 필요한 실행에 `agy acp --app-data-dir skiff-review-v1`을 사용한다. 사용자 기본 설정 파일을 덮어쓰지 않는다. 전용 프로필에는 사용자 거부·확인 규칙을 반영하고 자동 허용 목록을 복사하지 않는다. 파일 쓰기, 샌드박스 밖 명령 및 MCP에 확인 규칙을 추가한다. 일반 명령은 AGY의 실행 모드별 판단을 따른다. 기존 전용 설정이 이전 Skiff 생성값과 정확히 일치할 때만 Skiff가 추가한 command(*) 확인 규칙을 제거한다. 사용자가 지정한 확인 및 거부 규칙과 기존 대화 저장 위치는 유지한다. 프로필 생성 실패 또는 규칙 불일치 시 해당 실행을 멈춘다.

- 새 대화는 모드와 관계없이 같은 전용 프로필에서 이전 ID로 재개하고 매 요청에서 session/set_mode를 적용한다. 자동 승인에서 사용자 ask 규칙이 없으면 레포 내부의 단일 파일 편집 요청을 자동 처리한다. 보호 경로, 링크, 삭제, 이동, 명령 등은 공급자가 요청하면 사용자에게 확인한다. 계획 중 권한 요청은 거절한다.
- 기존 AGY 기본 프로필의 DB가 확인되면 자동 승인과 전체 액세스는 해당 프로필로 재개한다. 기본 프로필이 파일 승인 요청을 보장하지 않으므로 승인 요청과 계획은 실행 전에 중단한다. 대화 파일을 복사하거나 대체 세션을 만들지 않는다.
- 공식 세션 이전 기능은 없다(2026-12-19 조사). `agy acp --cli_dir_name`은 대화 DB를 기본 위치에 두고 설정만 하위 폴더에서 읽어 기존 대화를 모든 모드로 재개할 수 있었다. 문서에 없는 플래그지만 Ghostex, Rho, AgentHerd가 같은 목적으로 쓴다. T3 Code는 계정별 `--gemini-dir`과 `--app-data-dir`, Paseo는 기본 `agy acp`를 쓴다. Skiff는 2026-12-19 결정에 따라 지금 방식을 유지한다([인수인계](HANDOFF.md#next)).
- 자동 업데이트(2026-12-19): agy는 실행할 때마다 `--bg-updater`로 업데이트를 확인하고, Windows에서는 내려받은 파일을 검증하려고 `agy --version`을 창 숨김 없이 띄워 콘솔 창이 뜬다. Skiff는 ACP, 사용량, 로그인 상태·로그인 실행에 `AGY_CLI_DISABLE_AUTO_UPDATE=true`를 넣는다. Orca와 T3 Code와 같은 방식이고, agy는 정확히 소문자 `true`만 인정한다. 그 대신 Skiff가 실행한 agy는 스스로 업데이트하지 않으므로 사용자가 `agy update`나 터미널 실행으로 갱신한다. agy가 이 하위 창을 숨기도록 고쳐지면 제거를 검토한다.
- 파일 승인과 명령 승인은 서로 다른 작업이다. 승인한 명령 자체가 디스크를 변경할 수 있다. 이 설정은 OS 파일시스템 격리가 아니다. [공급자 실행 모드](https://antigravity.google/docs/cli/modes/)와 [권한 규칙](https://antigravity.google/docs/permissions/) 참고.

## 2026-12-19 수정 후 재검증

실제 Windows 앱에서 Codex, Claude Code Haiku, AGY Neon High 모두 파일·명령 요청을 승인하지 않고 종료한 뒤 재시작하여 만료와 디스크 무변경을 확인했다. AGY의 인접 상위 테스트 파일도 승인 요청을 수신했고 종료 후 원본을 유지했다. Rust live_review_files는 내부와 외부 요청 거절 및 내부 파일 1건 승인 반영을 별도로 확인한다.

[interrupt-test.ps1](../interrupt-test.ps1)에서 3개 공급자의 작업 도중 앱을 종료한다. 재시작 후 메인에서 재개하여 같은 세션 ID와 대화 키, 워커별 hold·resume 파일, 최종 main 커밋과 깨끗한 작업 폴더를 검사한다. 이 테스트는 임시 레포와 실제 구독을 사용한다.

## 2026-12-19 수정 전 측정 기록

수정 전 AGY 1.6.0의 default 모드에서는 등록 폴더 안팎의 임시 파일이 승인 없이 변경됐다. 아래 시간과 실패 내역은 당시 측정값이다.

재현용 [interrupt-test.ps1](../interrupt-test.ps1)과 [interrupt-smoke.js](../prototype/interrupt-smoke.js)는 별도 PowerShell에서 실행한다. 실제 구독 사용. 임시 폴더, 독립 레지스트리·프로필, 임시 Git 저장소에서만 동작한다. 사용자 프로젝트를 지정하지 않는다. 앱 메인 창을 닫아 프로세스를 종료하고 다시 실행한다. 강제 전원 차단은 시험하지 않았다.

| Windows 네이티브 실측 | Codex 기본 모델 | Claude Code Haiku | AGY Neon High |
|---|---:|---:|---:|
|2단계 파일 승인 카드 도착|7.29초|6.37초|요청 없이 변경|
|2단계 명령 승인 카드 도착|5.92초|3.67초|5.81초|
|병렬 작업 중 종료 → 세션·대화 키·워크트리 재개|통과|통과|통과|
|일반 대화 세션 ID 수신|1.57초|2.17초|1.89초|
|일반 대화 첫 텍스트|4.13초|2.76초|17.81초|
|일반 대화 완료|9.77초|5.42초|19.61초|

- 실제로 열린 승인 5건 모두 재시작 후 응답 없음 · 실행 종료로 표시됐다. 두 공급자의 파일 원본이 유지되고 세 공급자의 명령 표식은 없었다. AGY 파일 요청 대기 중 종료는 해당 요청이 오지 않아 재현하지 못했다.
- 동일 Git 저장소에서 4단계 워커 3개가 각각 hold.txt를 쓴 뒤 실행 중 메인 창을 종료했다. main 변경 없음, 워커 3개와 통합용 1개 보존. 실행 모드 초기화 확인 후 테스트에서 4단계를 다시 선택해 각 워커에 직접 지시했다. 같은 공급자 세션 ID와 임의 키 응답, 같은 세 워크트리의 resume.txt 및 브랜치를 확인했다. 지연 실행 완료 표식은 없었다. 자동 병합 재개는 검증 대상이 아니다.
- 일반 대화는 도구 없이 동일한 영문 질문에 12개 항목을 요청한 병렬 단일 표본이다. sendCodex 호출부터 JS 채널 첫 delta까지 측정했다. 첫 글자 전 수신 이벤트는 세션 ID였고 별도 도구 진행은 없었다. 명령 승인 시 Codex는 note 4.20초 및 명령 시작 5.92초, AGY는 명령 시작 5.81초, Claude는 승인 요청이 최초 작업 이벤트였다.
- 최초 파일 변경 실패에서 검사가 멈춰 같은 프로필로 나머지 단계를 분리 실행했다. 이후 스크립트는 실패를 모아 마지막에 보고하도록 정리했다. 정리 후 문법과 오프라인 검사를 실행했고 전체 구독 테스트를 다시 반복하지 않았다.

## 종료 복구와 첫 응답 전 표시

- Windows에서 `./desktop.ps1 -ExitTest`는 독립 WebView 프로필로 테스트 앱을 두 번 시작한다. 첫 실행은 모의 승인과 워커 상태를 저장하고 도구 창을 분리한 뒤 메인 창을 닫는다. 두 번째 실행은 중단 표시와 세션 보존, 승인 만료, 자동 재실행 여부를 검사한다. 실제 구독이나 저장소 등록은 필요 없다. 실제 작업 트리 보존은 Rust의 parallel_merge_and_drift에서 별도로 확인한다.
- 모니터 두 대에서 `$env:SKIFF_SECOND_SCREEN='1'`을 설정하고 `./desktop.ps1 -Test` 또는 `./desktop.ps1 -ExitTest`를 실행하면 테스트 빌드에서 보조 화면 좌표를 사용하고 창이 다른 모니터에 열렸는지 확인한다. 끝나면 해당 변수를 해제한다. 사용자 포인터를 옮기지 않는다.
- Codex의 item/started·completed와 Antigravity의 tool_call·tool_call_update에서 알려진 도구의 ID와 유형만 progress로 전달한다. 첫 답변 전 활성 도구 종류가 대기 문구 자리에 나타나고 종료 시 사라진다. 이 표시는 실행 결과나 승인 판정이 아니다. 저장되는 답변에는 포함되지 않는다. 도구 이벤트가 없는 구간은 기존 대기 표시를 유지한다.

## 혼합 공급자와 실제 통합 명령

새 PowerShell에서 아래 명령을 실행한다. 세 공급자 구독을 사용한다. 재현을 위해 공급자 및 선행 순서는 고정한다. Codex → Claude Code Haiku → Antigravity Neon High 순으로 서로 다른 임시 Git 저장소에서 파일을 만들고 임의의 확인값을 전달한다. 기본 레포의 node probe.js가 SKIFF_REPOS 경로로 세 파일의 실제 값을 검사한다. 정상 종료와 성공 로그, 워커별 확인값, 최종 반영, 여섯 워크트리 정리를 검사한다.

~~~powershell
$env:SKIFF_TREE_TEST = [guid]::NewGuid().ToString()
$env:SKIFF_MULTI_TEST = '1'
$env:SKIFF_MIXED_TEST = '1'
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $env:TEMP ('SkiffQA-' + [guid]::NewGuid())
./desktop.ps1 -Test
~~~

일반 앱에서 셸 해석 없이 PATH의 실행 파일과 공백으로 나눈 인수를 사용한다. 공백 포함 인수는 JSON 배열로 입력한다. 예를 들어 ["node","scripts/test suite.js"]를 쓴다. 기존 자연어 지침은 참고용으로 보존한다. Windows에서 npm.cmd 같은 셸 스크립트는 직접 실행할 수 없다. 최초 허용은 레포 목록과 실행 파일 경로, 명령이 같을 때 재사용된다. 변경된 코드도 로컬 권한으로 실행될 수 있다. 테스트 전용 자동 허용은 임시 환경의 고정된 probe.js에 한정한다.

## 멀티 레포 실연결 검사

아래 복원 검사의 새 PowerShell 환경에서 SKIFF_WORKER_RESUME 대신 $env:SKIFF_MULTI_TEST = '1'을 설정한다. SKIFF_TREE_TEST는 새 UUID를 사용한다. 임시 web-client 및 api-server를 등록하고 실제 Codex로 자동 선택, 병렬 실행, 레포별 파일 격리, 병합, 워크트리 네 개 정리를 확인한다. OS 폴더 선택 창은 이 검사에서 사용하지 않는다.

같은 환경의 새 임시 저장소에서 $env:SKIFF_DEPENDENCY_TEST = '1'도 설정하면 병렬 시나리오 대신 백엔드 → 프론트엔드 순서, 작업 중 메인 질문, 통합 테스트 지침과 워커 결과 공유를 검사한다. 자동 분배가 포함되므로 실제 공급자 구독을 사용한다. 기본 의존성 회귀 검사는 node prototype/scheduler.test.cjs로 실행한다.

## 정리 후 워커 직접 대화 복원 검사

독립 워크트리 검사와 같은 별도 PowerShell 환경에서 아래처럼 실행한다. 실제 구독을 사용한다. 메인 모델의 분배 판단은 고정해 세 공급자가 빠짐없이 한 번씩 선택되게 하고, 워커 실행부터 실제 Git 통합·검증·정리·직접 대화까지 네이티브 경로를 이용한다.

```powershell
$env:SKIFF_TREE_TEST = [guid]::NewGuid().ToString()
$env:SKIFF_WORKER_RESUME = '1'
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $env:TEMP ('SkiffQA-' + [guid]::NewGuid())
./desktop.ps1 -Test
```

- 각 워커는 임의의 대화 전용 키를 받고 공급자 이름을 별도 파일에 쓴다. 최종 반영 후 작업 폴더 네 개가 제거됐는지 확인한다.
- 각 워커를 다시 열고 키를 제공하지 않은 채 회상과 파일 복사를 지시한다. 공급자 세션 ID, 키, 메인 결과 보고, 복원된 작업 폴더의 Git 공통 경로 및 브랜치, 파일 내용과 원본 폴더의 격리를 검사한다.
- 앱 자체를 종료하고 재시작하는 검사는 별도다. 테스트 전후 프로세스와 전용 WebView 프로필을 대조한다. 복원 후 새로 작성한 파일은 미병합 상태이므로 임시 테스트 경로에 남을 수 있다.

## 독립 워크트리 Windows 실연결 검사

별도 PowerShell에서 아래 명령을 실행한다. 임시 저장소와 별도 WebView 프로필을 사용한다. Codex 구독으로 계획, 4단계 워커 2개, 통합 검증 및 종합을 실행한다. 실제 로컬 Git 커밋과 병합은 임시 저장소에 한정한다. 두 워커가 shared.txt에 서로 다른 내용을 쓰고 메인이 두 줄로 합치는지 검사한다. 최종 결과와 세 워크트리의 정리 건수를 확인한다. 실패한 테스트의 worktrees는 임시 디렉터리에 남을 수 있다.

```powershell
$env:SKIFF_TREE_TEST = [guid]::NewGuid().ToString()
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $env:TEMP ('SkiffQA-' + [guid]::NewGuid())
./desktop.ps1 -Test
```

## 워커 실연결 검사

세 CLI 로그인 후 별도 PowerShell에서 아래 명령을 실행한다. 실제 구독을 사용한다. 테스트 전용 폴더에서 메인 입력창 전송만으로 Codex가 작업을 나누고 설정 기본값인 Claude Code Haiku와 요청에서 지정한 Antigravity gemini-4-neon-high가 같은 JS 샘플을 병렬로 분석한다. 결과 종합과 워커 후속 대화를 확인한다. 별도로 승인 요청 단계에서 같은 폴더를 순차 사용하면서 첫 워커 중단, 다음 워커의 거절과 디스크 상태를 확인한다.

~~~powershell
$env:SKIFF_TEAM_TEST = '1'
try { ./desktop.ps1 -Test } finally { Remove-Item Env:SKIFF_TEAM_TEST }
~~~

[실행 규칙과 데이터 범위](05-agent.md)를 참고한다. agent.rs는 실행 ID별로 슬롯을 보유한다. 호스트가 실행을 맡으면 폴더를 준비하는 중에도 중단할 수 있다. 중단 정리가 끝나기 전에는 같은 세션, 공급자 스레드, 도구 실행 폴더를 다시 사용할 수 없다.

## Windows 네이티브 실연결 회귀 검사

세 공급자를 설치하고 각각 로그인한 뒤 별도 PowerShell에서 실행한다. 실제 구독 사용량이 발생한다. 기본 테스트에는 이 시나리오가 포함되지 않는다.

~~~powershell
$env:SKIFF_AGENT_TEST = '1'
try { ./desktop.ps1 -Test } finally { Remove-Item Env:SKIFF_AGENT_TEST }
~~~

- Windows Tauri 테스트 빌드에서 공급자마다 새 임시 폴더를 만든다. 등록 대화상자를 생략하고 실제 앱의 입력창, 전송, 거절, 중단과 네이티브 IPC를 사용한다. 테스트 전체 제한 시간은 10분이다.
- 프로젝트 상한이 2일 때 단계 3·4·5 직접 요청을 거부해야 한다. 단계 2에서 명령을 거절하거나 승인 대기 중 중단했을 때 명령이 쓸 결과 파일이 없어야 한다. 이전 요청에 대한 응답을 다시 보내면 거절해야 한다.
- 같은 대화의 다음 요청에서 공급자 세션 ID와 첫 요청의 임의 문자열을 확인한다. 이후 테스트 폴더만 단계 3으로 올리고 파일 편집 결과를 디스크에서 확인한다. 이 검사에서 단계 4·5로 실제 명령을 실행하지 않는다.
- 요청마다 CLI가 다시 시작된다. 세션 ID가 바뀌면 기존 ID를 덮어쓰지 않고 오류로 종료한다. 중단은 실행 슬롯을 정리 중으로 표시한다. 공급자 프로세스 정리가 끝날 때까지 새 실행과 추가 결정을 받지 않는다.
- Windows에서 요청 전에 프로세스를 전용 Job Object에 할당한다. 핸들을 닫으면 해당 작업에 속한 자식도 종료된다. 같은 이름으로 별도 실행한 CLI는 대상으로 삼지 않는다. 중단 전에 완료된 파일 쓰기나 외부 서비스 작업은 되돌리지 않는다.

### 단계 4·5와 앱 완전 종료 후 재개

별도 PowerShell에서 저장소 루트의 [restart-test.ps1](../restart-test.ps1)을 실행한다. 실제 구독을 사용하며 임시 프로젝트에서 단계 5 전체 액세스를 허용한다. 전체 액세스는 임시 폴더로 격리되는 권한이 아니다. 앱을 실행하기 전에 세 CLI가 로그인되어 있어야 한다. 일반 테스트에서는 이 검사를 실행하지 않는다.

1. 별도 WebView2 프로필과 프로젝트 목록을 만든다. 공급자별 임시 폴더에서 단계 4로 파일을 작성하고 그 내용을 확인하는 Node 명령을 실행한다. 테스트가 추가 승인을 요청받으면 거절하고 실패로 기록한다.
2. 테스트 앱의 종료를 기다리고 같은 프로필로 새 프로세스를 시작한다. 대화 UID, 공급자 세션 ID, 이력 길이, 폴더와 권한 상한을 검사한다. 이 테스트의 입력창은 자동 승인으로 시작해야 한다. 단계 5를 명시적으로 선택하고 이전 임의 문자열을 회상하면서 새 파일 작성과 명령 실행을 반복한다.
3. 두 번째 프로세스도 종료한 뒤 다시 시작한다. 단계 2를 선택하고 도구를 쓰지 말라는 요청과 함께 직전 임의 문자열을 묻는다. 응답에 해당 문자열이 포함되고 세션 ID가 유지돼야 한다. 이 세 번째 실행의 로그에서 phase=6은 검사 순번이다. 권한 단계는 2다.

각 편집과 명령의 결과는 앱 종료 후 PowerShell이 별도로 검사한다. 대상은 정상 완료한 대화다. 실행 도중 강제 종료 복구나 파일시스템 경계 밖 작업을 시험하지 않는다.

## 프로젝트 실행 후 파일 확인

- 단계 2~5 실행은 Rust 작업 스레드에서 시작 전과 종료 후에 [프로젝트 메타데이터](../src-tauri/src/project/changes.rs)를 수집한다. 상대 경로, 파일 크기, 수정 시각을 비교한다. 내용과 Git 인덱스는 읽지 않으며 전체 목록을 공급자에게 보내지 않는다. 결과는 해당 답변의 workspaceChanges에 저장한다. 거절·실패·중단으로 끝나더라도 이미 반영된 변경은 포함될 수 있다.
- 이 결과는 실행 시간 동안 관찰한 차이다. 외부 편집도 포함될 수 있다. 동일 크기와 동일 수정 시각으로 복원된 파일은 감지하지 못한다. 이름 변경은 삭제와 추가로 표시한다. 단계 0·1의 선택 파일과 승인 제안은 기존 검토 흐름을 사용한다.
- 보호 경로, 링크, node_modules, target, dist, .next, .venv, __pycache__, .cache는 비교에서 제외한다. 각 탐색은 항목 30,000개 또는 2초를 기준으로 중단한다. 일부만 확인한 경우 누락된 파일을 추가·삭제로 단정하지 않는다. 합계와 함께 최대 100개 경로를 보관하며 UTF-8 기준 1,024바이트를 넘는 경로는 목록에서 생략한다.
- 파일 트리는 공급자 파일 이벤트, 실행 종료, 승인 저장, 세션 전환과 창으로 돌아올 때 갱신한다. 포커스가 있는 창에서는 5초마다 루트와 펼친 폴더를 순환하며 최대 5곳의 목록을 비교하고 열어 둔 파일도 다시 읽는다. 정리된 워커의 보존된 결과는 루트만 확인한다. 대화의 작업 폴더가 바뀌면 트리와 열어 둔 파일을 함께 바꾼다. 파일 선택이나 전송을 자동으로 수행하지 않는다.

## 로컬 파일 대화

탐색기에서 등록한 프로젝트는 별도 세션으로 연다. [파일 권한](13-permissions.md)은 projects.js와 src-tauri/src/project.rs에서 처리한다. Codex에는 선택한 파일을 요청 문맥으로 전달한다. 변경 제안 모드는 turn/start의 outputSchema로 수정·생성·삭제 제안(`op`)을 받아 검증 후 표시한다. 실제 경로에 대한 쓰기는 Skiff가 담당한다.

## 설정에서 에이전트 연결하기

에이전트는 **작업을 실행할 컴퓨터**에 준비한다. 기기를 페어링해도 다른 컴퓨터의 CLI, 로그인, SDK가 복사되지는 않는다. v0.5.0이라면 먼저 **설정 → 업데이트 → 업데이트 확인 → 설치 후 재시작**으로 v0.5.1 이상으로 올린다.

1. **설정 → 에이전트**의 컴퓨터 이름을 확인한다. 새 대화에서 설치가 필요한 로컬 에이전트를 골라도 이 화면을 연다. 초안은 남는다.
2. Codex 또는 Claude Code가 없으면 해당 행의 **CLI 설치**를 누른다. Claude Code를 처음 설치할 때는 Agent SDK도 준비한다. 이미 로그인된 Claude Code에 SDK만 빠진 경우 **SDK 설치**를 누른다. 실행 환경이 빠진 경우 **연결 준비**를 누른다.
3. 설치가 끝나면 목록이 갱신된다. **로그인**이 표시되면 눌러서 공급자 인증을 마친다. 설치와 로그인은 각각 한 번만 진행하며 기존 로그인은 그대로 쓴다. 로그인 중 설정을 닫았다면 다시 열어 확인할 수 있다.
4. 새 대화에서 연결한 에이전트를 고르고 메시지를 보낸다. 따로 설치한 CLI가 감지되지 않으면 **⋯ → 다시 찾기**를 누른다. [Antigravity CLI](https://antigravity.google/docs/getting-started/?app=antigravity&tab=cli)는 기존 설치 안내를 사용한다.

Windows x64와 Apple Silicon Mac에서 Node.js와 npm을 쓸 수 없으면 Skiff 전용 [런타임](../src-tauri/src/agent/setup/runtime.rs)을 준비한다. Node.js v24.24.0의 플랫폼별 SHA-256을 대조한 뒤 푼다. 시스템 PATH를 바꾸지 않는다. 관리 대상 버전은 Codex CLI 0.179.0, Claude Code 2.1.358, Claude Agent SDK 0.3.352다. 네트워크 정책으로 설치할 수 없으면 [Codex](https://developers.openai.com/codex/cli/), [Claude Code](https://code.claude.com/docs/en/setup), [Node.js](https://nodejs.org/en/download)의 지원 설치 경로를 확인한다.

[로컬 설치 처리](../src-tauri/src/agent/setup.rs)는 사용자가 메인 창에서 설치를 요청할 때만 실행한다. 버전과 무결성 값이 고정된 패키지 목록을 받아 Skiff 도구 폴더 아래의 독립적인 임시 폴더에서 [npm ci](https://docs.npmjs.com/cli/v11/commands/npm-ci/)를 실행한다. 설치 스크립트를 끄고 각 CLI의 버전 조회 또는 Claude SDK 모듈 로드를 확인한 뒤 `managed` 아래에 게시한다. 기존 도구 폴더와 전역 패키지, 프로젝트 의존성을 덮어쓰지 않는다. npm 출력이나 인증 응답 원문은 화면에 보내지 않는다.

## Windows에서 Codex 연결 준비

이 PC에서 검증한 조합은 Windows x64, Codex CLI 0.179.0, ChatGPT 로그인과 gpt-5.6-sol이다. 전역 CLI 0.130.0은 모델 버전 요구 사항을 충족하지 못했다. 입력창의 모델 드롭다운은 Codex `model/list`의 숨기지 않은 모델을 보여 주고, 고른 모델을 `thread/start`·`thread/resume`과 계획 모드 설정에 보낸다. 기본값 gpt-5.6-sol은 0.179.0 목록에서 숨김 모델이라 목록 맨 위에 '현재 대화의 모델'로 따로 보인다. 컨텍스트 게이지는 `thread/tokenUsage/updated`의 `last.totalTokens`를 `modelContextWindow`로 나눈 값이다.

**v0.5.0에서 Codex와 Claude SDK가 둘 다 없는 경우** Windows x64의 PowerShell에서 아래 명령을 실행한다. Claude Code CLI가 이미 있고 Node.js와 npm을 쓸 수 있어야 한다. Skiff 창을 닫고 다시 연다.

~~~powershell
npm.cmd install --prefix "$env:LOCALAPPDATA\Skiff\tools" --no-audit --no-fund --omit=optional --ignore-scripts --save-exact "@anthropic-ai/claude-agent-sdk@0.3.352" "@openai/codex-win32-x64@npm:@openai/codex@0.179.0-win32-x64"
$codex = "$env:LOCALAPPDATA\Skiff\tools\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe"
& $codex login status
~~~

`Not logged in`이 나오면 `& $codex login`으로 로그인한다. v0.5.0은 표준 오류로 전달된 로그인 상태를 놓칠 수 있다. CLI가 `Logged in`을 표시하면 다시 로그인할 필요 없이 새 대화에서 Codex를 선택한다. v0.5.1부터 두 출력 채널을 모두 확인한다.

- 메인 창이 요청별로 App Server 프로세스를 시작한다. stdio에서 account/read로 ChatGPT 계정 유형을 확인하고 thread/start 또는 thread/resume 후 turn/start를 보낸다. 응답 조각은 Tauri 채널로 보내고 완료 후 프로세스를 정리한다.
- 대화 메시지와 공급자 스레드 ID는 로컬에 남는다. Skiff가 파일이나 프로젝트 대화를 자동 첨부하지 않는다. 임시 작업 폴더와 읽기 전용 정책을 사용하며 도구 호출 요청은 허용하지 않는다. 이 설정이 완전한 OS 격리를 보장하지는 않는다.
- 사용자 입력은 64KB, 일반 대화는 180초, 프로젝트 실행은 승인 대기를 제외하고 무응답 600초가 제한이다. 중단 시 turn/interrupt를 보내고 해당 turn/completed를 최대 2초 기다린다. Windows에서 Skiff 전용 CLI는 부모 Codex 앱의 CODEX_WINDOWS_REGISTERED_CORE 값을 상속하지 않는다. 단계 2~4는 windowsSandbox/readiness가 ready일 때만 시작한다.
- 기본 테스트는 오프라인이다. 실제 구독으로 테스트하려면 별도 PowerShell에서 환경 변수 SKIFF_LIVE_TEST를 1로 설정한 뒤 ./desktop.ps1 -Test를 실행한다. 새 대화, 이어 보내기, 중단을 시험한다.

## Windows에서 Claude Code 연결 준비

Skiff는 사용자가 설치하고 직접 로그인한, 수정하지 않은 Claude Code CLI를 공식 Claude Agent SDK로 실행한다(Paseo·T3 Code·Orca와 같은 방식). Skiff는 Claude 로그인 화면을 띄우지 않고 인증 정보나 토큰을 읽거나 저장하지 않는다. 사용량은 그 CLI의 로그인 방식(구독 또는 API 키)에 따라 차감된다. 구독 로그인의 사용 조건은 [Anthropic 법률·준수 문서](https://code.claude.com/docs/en/legal-and-compliance)를 따른다(2026-12-18 확인: SDK 제품에는 API 키를 권장하고, 사용자가 수정하지 않은 CLI에 자기 구독으로 로그인하는 것은 허용).

이미 로그인한 뒤 **Agent SDK 설치 필요**로 표시되면 v0.5.1의 **SDK 설치**를 사용한다. Windows x64의 v0.5.0에서는 위의 수동 절차로 Codex와 SDK를 한 번에 설치할 수 있다.

AGY 1.6.1부터 계획 모드는 답을 자기 대화 폴더의 Markdown 노트(`brain/<대화 ID>/*.md`)로 쓴다. Skiff는 계획 모드에서 그 노트 쓰기만 허용하고 답 텍스트가 비면 노트 내용을 답으로 보여 준다([antigravity.rs](../src-tauri/src/antigravity.rs) `plan_note`).

macOS에서는 도구 폴더가 `~/Library/Application Support/Skiff/tools`다(그 밖의 Unix는 `$XDG_DATA_HOME` 또는 `~/.local/share` 아래 `Skiff/tools`). 위치는 [agent.rs](../src-tauri/src/agent.rs) `tools_dir`이 정한다. Codex는 Homebrew나 npm 전역 설치를 PATH에서 찾으며, 도구 폴더에 설치했다면 `node_modules/.bin/codex`도 찾는다.

~~~bash
npm install --prefix "$HOME/Library/Application Support/Skiff/tools" --no-audit --no-fund --omit=optional @anthropic-ai/claude-agent-sdk@0.3.352
~~~

- 로그인은 **설정 › 에이전트**에서 한다. 공급자마다 각 CLI의 상태 명령(`codex login status`, `claude auth status --json`, `agy login --status`)으로 로그인 여부와 방식을 보여 주고, '로그인'을 누르면 그 CLI의 로그인 명령(`codex login`, `claude auth login`, `agy login`)을 수정 없이 별도 콘솔 창에서 연다. 사용자는 그 창과 공급자 페이지에서 로그인을 마치고, Skiff는 상태만 3초마다(최대 5분) 다시 읽는다. 인증 코드나 토큰은 Skiff를 거치지 않는다(T3 Code도 CLI 로그인 명령을 그대로 실행한다. 다만 Windows에서는 일회용 코드를 앱에 붙여 넣게 하는데, Skiff는 코드도 다루지 않도록 CLI 창에서 마치게 했다). 터미널에서 `claude`를 실행해 로그인해도 된다. Skiff 전용 Node.js도 사용할 수 있다.
- `--omit=optional`은 SDK에 딸린 Claude 실행 파일을 받지 않는다. Skiff는 사용자 CLI 경로(`pathToClaudeCodeExecutable`)를 넘긴다. 같은 폴더에 설치된 Codex 선택 패키지까지 제외될 수 있어 v0.5.0 수동 명령에는 Windows 실행 파일도 명시했다. v0.5.1부터 공급자와 구성 요소별 설치 폴더를 분리했다.
- [연결 파일](../src-tauri/src/claude-bridge.mjs)은 실행 시 tools 폴더에 `skiff-claude-bridge.mjs`로 쓰고 Node로 실행한다. 한 줄에 JSON 하나로 시작·응답·중단을 주고받는다. [Rust 어댑터](../src-tauri/src/claude.rs)가 SDK 메시지와 권한 요청을 Skiff 이벤트로 바꾼다.
- 텍스트 대화(단계 0·1)는 임시 폴더에서 도구·설정·MCP 없이(`tools: []`, `settingSources: []`, `strictMcpConfig`), 변경 제안은 `outputFormat` JSON 스키마로 받는다. 에이전트 실행은 프로젝트 폴더에서 사용자 설정(`user`·`project`·`local`)을 그대로 쓰고 `canUseTool`로 모든 권한 요청을 승인 카드로 보낸다. 단계 2~5는 `default`·`acceptEdits`·`auto`·`bypassPermissions`, 계획 먼저는 `plan`이다. `AskUserQuestion`은 질문 패널로, `ExitPlanMode`는 거절하고 계획을 답변으로 쓴다.
- 명령·파일 편집·MCP 호출 결과는 작업 기록에 남기고, 읽기·검색 도구는 남기지 않는다. 그 밖의 도구 승인(웹 가져오기 등)은 '도구 사용 승인' 카드다. 컨텍스트 게이지는 턴 뒤 `getContextUsage`, 모델 목록은 `supportedModels`(모델 턴 없음).
- 다른 Claude Code 세션 안에서 실행되면(개발 중) 부모 세션의 `CLAUDE_CODE_*`·`ANTHROPIC_BASE_URL` 등을 지우고 실행한다.

## Windows에서 Antigravity 연결 준비

Skiff는 사용자가 설치하고 로그인한 agy CLI를 [ACP](https://agentclientprotocol.com/)(`agy acp`)로 실행한다(Paseo·T3 Code와 같은 방식). 로그인은 **설정 › 에이전트**에서 `agy login`을 열거나 터미널에서 `agy`를 실행해 한다. Skiff는 Google 인증 정보를 다루지 않는다. Antigravity [약관](https://antigravity.google/terms/)과 FAQ는 지원되는 인터페이스(`agy acp` 포함)로 수정하지 않은 하네스를 실행하는 것을 허용한다(Paseo 문서, 2026-12-18 확인). 이 PC에서 확인한 버전은 agy 1.6.0이다.

- [Rust 어댑터](../src-tauri/src/antigravity.rs)가 JSON-RPC stdio로 `initialize`(클라이언트 기능: 파일·터미널 없음, 폼 질문 있음) → `session/new` 또는 `session/resume` → `session/set_mode`·`session/set_model` → `session/prompt`를 보낸다. Skiff 규칙은 agy가 지원하면 `_meta.antigravity.systemPrompt.append`로, 아니면 프롬프트 앞에 붙인다.
- 단계 2~4는 agy 모드 `default`·`accept-edits`·`auto`, 계획 먼저는 `plan`이다. agy에는 전체 액세스 모드가 없어 단계 5는 `default`에서 Skiff가 요청마다 '이번만 허용'을 고른다(Paseo의 Full access와 같다). 단계 2에서도 agy 자체 정책이 허용하는 작업(예: 작업 폴더 안 편집)은 묻지 않고 진행될 수 있다.
- `session/request_permission`은 승인 카드(실행 → 명령, 편집·삭제·이동 → 파일 변경, 그 밖 → 도구 사용)로, `elicitation/create` 폼(agy `ask_question`, `qN`·`qN_other` 필드)은 질문 패널로 보낸다. `tool_call` 완료는 작업 기록의 명령·파일 변경 줄, `usage_update`는 컨텍스트 게이지, `session/new`의 `models.availableModels`는 모델 드롭다운이다. 중단은 `session/cancel` 후 프롬프트 응답을 3초까지 기다린다.
- 텍스트 대화·변경 제안은 임시 폴더에서 권한 요청과 질문을 모두 거절한다. ACP에는 출력 스키마가 없어 변경 제안은 스키마를 규칙으로 주고 답변의 JSON 객체를 꺼내 기존 검증(`proposals`)을 거친다.

## 프런트엔드 실행 상태 계약

현재 [runs.js](../prototype/runs.js)는 세션마다 최신 실행 한 건을 보관한다. 기존 status는 목록과 대기열의 호환 표시값이다. 저장된 세션에는 initRun이 최초 한 번만 실행 상태를 보충한다. 미연결 공급자의 세션에 로컬 모의 응답을 작성하지 않는다.

|대상|식별과 처리|
|---|---|
|세션|uid는 로컬 세션 ID다. dependsOn에는 선행 세션 uid를 넣는다. 화면 배치와 실행 순서는 독립적이다.|
|요청|requestId는 사용자 메시지와 응답, 관련 모의 승인 및 부모에게 공유한 결과를 연결한다. 대기열 항목 id는 편집과 재정렬에 사용한다.|
|실행|beginRun이 매번 새 id를 발급한다. previousId, source, providerSessionId와 시작 시점의 모델·호스트·브랜치를 기록한다. 재개할 때 재시도 기록을 이어받는다.|
|이벤트|applyRunEvent는 sessionId, runId, seq, phase를 검사한다. seq는 1부터 연속 증가한다. 중복·누락·다른 실행·종료 후 이벤트는 false를 반환하며 상태를 바꾸지 않는다. 전송 계층이 누락분을 복구해야 한다.|
|진단|text와 선택적인 diagnostic의 title, expected, actual, location을 사용한다. errorId로 원문을 연결한다. 비교값 양쪽이 있을 때만 차이를 표시한다.|
|재시도|retry.attempt는 최초 실행을 제외한 재시도 횟수다. limit과 stopCondition은 실행기가 전달한다. 재시도 중에는 대기열 기준으로 실행 중이다.|

running에서 진행·재시도·승인 대기·실패·중단·완료를 처리한다. stopped, failed, completed 이후에는 새 실행 ID가 필요하다. waiting은 실행 전체가 보류된 경우에만 쓴다. 별개 도구 승인은 기존 승인함에서 처리한다.

실제 데몬 연결 전에는 이 함수를 IPC 입력으로 직접 노출하지 않는다. 공급자 인증, 권한 검증, 이벤트 정규화와 누락 재생, 여러 창에서 하나의 실행 소유자 보장, 실제 중단 확인과 자동 재시도 스케줄링은 호스트의 후속 작업이다. 현재 모의 실행은 동기적으로 끝날 수 있다.

[문서 지도](README.md) · [REQ-048, REQ-049, REQ-050, REQ-051](02-requirements.md) · [실행 호스트](03-architecture.md) · [MCP와 스킬](12-mcp-skills.md)

## REQ-048 · 구독형 사용 환경

**현재 사용 방식** — 사용자는 구독형 플랜을 이용한다. 코디네이터와 워커의 실행 도중에도 추가 지시, 승인, 중단을 처리해야 한다.

**수정 제안** — [세 ADE의 공개 구현](11-ade-references.md)을 바탕으로 Rust 데몬이 세션 생성·재개, 메시지 전송, 권한 응답, 중단, 사용량 이벤트를 공통으로 관리한다. 실제 연결은 공급자별로 정한다. 로그인은 각 호스트의 공식 도구에서 진행한다. 구독 인증 정보는 호스트에 두고 유료 API로 자동 전환하지 않는다.

### 작업 중 연결과 작업 완료 후 재개

매 메시지마다 CLI를 새로 실행해 최종 텍스트만 읽는 방식은 기본 대화 경로에서 제외하는 안을 제안한다. [Claude Code의 `-p`](https://code.claude.com/docs/en/headless)는 비대화형 실행 옵션이다. 실행 인수에 이 옵션이 있다는 사실만으로 한 번의 요청 후 연결이 닫힌다고 판단할 수 없다. [SDK 스트리밍 입력](https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode)은 한 세션에 여러 메시지와 이미지를 보내고 응답 도중 중단할 수 있다.

1. 실행 중에는 세션 연결을 유지한다. 도구 승인 요청과 사용자 후속 메시지를 구분하고, 에이전트가 지원하는 조작만 화면에서 제공한다.
2. 응답 하나가 끝나도 백그라운드 작업과 승인 대기가 남았는지 확인한다. 워커의 작업이 완료되면 [REQ-015](05-agent.md)에 따라 워커 전용 프로세스를 정리한다.
3. 후속 지시는 같은 공급자의 세션 ID로 재개한다. 다른 공급자에게 맡기려면 별도 세션과 인계가 필요하다.

| 역할 | 사용 예시 |
|---|---|
| ACP 또는 공급자별 어댑터 | Skiff가 에이전트에 프롬프트를 보내고 응답, 변경 내역, 권한 요청을 받는다. |
| Skiff MCP | 코디네이터가 워커 생성, 작업 위임, 결과 조회를 요청한다. |
| 사용량 조회 | 지원되는 경로로 계정의 한도, 사용률, 갱신 시각을 읽는다. |

## 공급자별 연결 후보

| 에이전트 | 대화와 실행 | 구독 한도 조회 |
|---|---|---|
| Codex | [Codex App Server](https://developers.openai.com/codex/app-server/)에 직접 연결해 스레드 재개, 실행 중 지시와 중단을 우선 검증한다. [codex-acp](https://github.com/agentclientprotocol/codex-acp)는 비교 후보다. | `account/rateLimits/read`로 조회하고 `account/rateLimits/updated`로 갱신한다. |
| Antigravity CLI | [agy acp](https://antigravity.google/docs/ide/extensions/acp/)로 연결한다. 해당 호스트의 기존 CLI 로그인 상태를 활용할 수 있다. | [agy usage --json](https://antigravity.google/docs/cli/commands/usage/)으로 모델 그룹별 한도를 확인한다. |
| Claude Code | [공식 Claude Code 로그인](https://code.claude.com/docs/en/legal-and-compliance)과 Agent SDK 스트리밍 입력을 우선 검증한다. [Claude 구독으로 로그인한 경우의 사용량 안내](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)를 따른다. | SDK에서 제공하는 한도 이벤트를 확인한다. [상태 표시줄](https://code.claude.com/docs/en/statusline)의 `rate_limits`와 SDK가 제공하는 정보는 다를 수 있다. |

2026-12-15 현재 이 Windows PC에서 버전과 도움말을 확인했다. Codex CLI 0.130.0은 `app-server`, Claude Code 2.1.159는 `stream-json`, agy 1.5.30은 `acp`와 `usage --json`을 제공한다. PATH에서 `codex-acp`와 `claude-agent-acp` 명령은 찾지 못했다. 실제 구독 계정 조회와 세션 실행은 시험 전이다.

## 에이전트 추가 연결 조사와 계획 (2026-12-18)

### 세 ADE의 연결 방식 (확인한 커밋의 소스 기준)

| | Claude Code | Antigravity (agy) | 그 밖의 에이전트 |
|---|---|---|---|
| Paseo | `@anthropic-ai/claude-agent-sdk`의 `query()`로 사용자가 설치한 `claude`를 실행한다(`spawnClaudeCodeProcess`로 직접 실행, Windows에서 셸 우회). | `agy acp`(ACP stdio). 사용자 로그인 그대로. | Copilot·Cursor·Kimi·Kiro 등은 공통 ACP 어댑터(`acp-agent.ts`, `generic-acp-agent.ts`). |
| T3 Code | 같은 SDK. `pathToClaudeCodeExecutable`로 사용자 CLI 지정, `settingSources` user·project·local, 모든 모드에 `canUseTool`. | ACP 어댑터(`provider-acp`). | ACP 레지스트리 세션. |
| Orca | 같은 SDK를 stream-json 연결로 감싼다(입력 대기열, `canUseTool`, `onUserDialog`, `onElicitation`). | — | Gemini·OpenCode 등은 ACP(`src/main/acp`), 실행 사양만 에이전트별로 둔다(예: `gemini --acp --approval-mode default`). |

정리: 세 제품 모두 **Claude Code는 공식 Agent SDK + 사용자 CLI**, **나머지는 ACP**다. 어느 제품도 CLI 출력 문자열을 긁지 않고, 권한 요청은 SDK의 `canUseTool` 또는 ACP의 `session/request_permission`으로 받는다.

### 권한 단계 대응

| Skiff 단계 | Codex (구현) | Claude Code (`permissionMode`) | agy (ACP 모드) |
|---|---|---|---|
| 0 읽기 전용 · 1 변경 제안 | 도구 없는 텍스트 + 구조화 출력 | 도구 없이 실행 + `--json-schema` 구조화 출력 | 같은 방식(`--json-schema` 지원) |
| 2 승인 요청 | `untrusted`, 검토자 `user` | `default` + `canUseTool` → 승인 카드 | `default` + `session/request_permission` → 승인 카드 |
| 3 편집 허용 | Skiff가 폴더 안 변경 자동 승인 | `acceptEdits` | `accept-edits`(T3: ACP에서 거부되면 `default`로 두고 Skiff가 편집만 수락) |
| 4 자동 승인 | `on-request` + `auto_review` | `auto`(Claude의 분류기가 판단) | `auto`(세션이 지원할 때만) |
| 5 전체 액세스 | `danger-full-access` + `never` | `bypassPermissions`(사용자 `ask` 규칙·질문 도구는 여전히 묻는다) | 요청을 하나씩 자동 허용(Orca·Paseo 방식) |

계획 먼저는 Claude `plan` 모드와 `AskUserQuestion`/`ExitPlanMode`, agy `plan` 모드로 같은 질문 패널을 쓴다.

### 이 PC 확인

- Claude Code 2.1.159: `-p --input-format stream-json --output-format stream-json`, `--permission-mode`, `--resume`, `--include-partial-messages`, `--setting-sources`.
- agy 1.6.0: `acp` 하위 명령, `--mode accept-edits|auto|plan`, `--input-format stream-json`, `--json-schema`, `--dangerously-skip-permissions`.
- Node 24가 있고, Skiff는 이미 Codex를 `%LOCALAPPDATA%/Skiff/tools`에 npm으로 설치한다.

### 진행 계획 (제안)

1. **공통 계층.** (2026-12-18 완료: `agent.rs`, `agent_*` IPC, 새 대화의 공급자 목록) `codex.rs`의 프로세스 관리, 승인 대기, 중단, 이벤트 형식(`approval`·`question`·`resolved`·`command`·`fileChange`·`review`·`usage`·`thread`)을 공급자 공통으로 뺀다. 화면은 지금 이벤트를 그대로 쓴다. 입력창에 공급자 선택을 두고, 공급자를 바꾸면 새 대화로 시작한다(대화는 공급자 세션 ID로 재개하므로).
2. **Claude Code.** (2026-12-18 구현, 실연결 `live_claude` 통과) 세 ADE와 같이 공식 Agent SDK를 쓰는 작은 Node 보조 프로세스를 tools 폴더에 설치하고, Rust가 stdio JSON으로 대화한다. SDK가 사용자 `claude.exe`를 실행하고(`pathToClaudeCodeExecutable`), 사용자 설정·훅·MCP를 그대로 쓴다. `canUseTool` → 승인 카드, `AskUserQuestion` → 질문 패널, `getContextUsage` → 컨텍스트 게이지, 모델 목록 → 모델 드롭다운. stream-json 제어 메시지를 Rust에서 직접 구현하는 방법도 있지만, 공개 계약이 아니라 SDK 버전마다 깨질 수 있어 택하지 않는다.
3. **Antigravity.** (2026-12-18 구현, 실연결 `live_antigravity` 통과) Rust에 범용 ACP 클라이언트(JSON-RPC stdio: `initialize`, `session/new`·`session/load`, `session/prompt`, `session/update`, `session/request_permission`, `session/cancel`)를 만들고 `agy acp`를 첫 대상으로 한다. 이후 Gemini CLI 등은 실행 사양만 추가한다. 사용량은 사용자가 누를 때만 `agy -p "/usage" --output-format json`.
4. **사용량과 인계.** (2026-12-18 한도 표시와 대화 인계 구현) 공급자별 한도 표시, REQ-049/050의 신규 작업 배분과 한도 소진 인계.
   - **한도 표시** — 하단 상태 표시줄 왼쪽에 Orca처럼 준비된 공급자마다 5시간·주간 사용률과 남은 시간을 보여 준다(90% 이상 강조, 마우스를 올리면 기간별 초기화 시각, 누르면 설정 › 에이전트). 앱 시작 때 공급자별로 차례로, 그리고 각 턴이 끝난 뒤 그 공급자만 읽는다(모델 턴 없음). 설정 › 에이전트의 '사용량 확인'으로도 다시 읽는다. Codex는 App Server `account/rateLimits/read`(기간별 `usedPercent`, `resetsAt`), Claude Code는 Agent SDK의 `/usage` 데이터(SDK가 실험 기능으로 표시, 없으면 '확인 불가'), agy는 `agy usage --json`(모델 그룹별 `remaining_fraction`)이다. 공통 형식은 `{label, used(%), resetsAt}` 목록이고, 확인 시각과 실패 사유를 함께 보여 준다. 실패는 소진으로 판정하지 않는다.
   - **실행 중 소진** — Codex 턴 오류 `codexErrorInfo: usageLimitExceeded`, Claude `rate_limit_event`의 `rejected`(초과 사용 제외), agy 오류 문구(`RESOURCE_EXHAUSTED`·quota 등)를 한도 소진으로 보고 `limit` 이벤트와 공통 오류 문구를 보낸다. 일시적인 요청 제한(`rateLimitExceeded`, 429)은 소진이 아니다.
   - **대화 인계(REQ-050 일반 코딩)** — 한도로 멈춘 요청의 메뉴에 **다른 에이전트로 넘기기**를 둔다. 넘길 내용을 확인하면 같은 대화와 작업 폴더에서 새 공급자가 이어받는다([39번 구현 범위](39-retry-edit-resume.md#구현된-범위--5단계-f9)). 이전 공급자의 인증 정보와 승인 응답은 넘기지 않는다. 예약을 모르는 구버전 호스트에서는 새 대화를 열고 원래 요청과 응답을 입력창에 채우는 'X로 이어서' 버튼이 남는다.
   - **남은 일** — REQ-049 신규 봇·루틴 작업 배정은 봇·루틴이 실제 실행에 연결된 뒤 한다(지금은 예시 데이터). REQ-050 워커 인계와 REQ-051 봇 정책은 호스트에 구현했다. 봇 설정 화면은 없다.

검증은 지금처럼 공급자마다 오프라인 단위 테스트와, 임시 샘플에서만 도는 실연결 테스트(`live_*`)로 한다. 시작 전에 Claude 구독으로 Agent SDK를 쓰는 조건([안내](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan))과 Antigravity 약관([Terms](https://antigravity.google/terms/), Paseo 문서는 `agy acp` 사용이 허용된다고 적는다)을 다시 확인한다.

## 사용량을 해석하는 기준 제안

- **계정 한도** — 공급자가 알려주는 기간별 사용률과 초기화 시각을 표시한다. [ACP 한도 조회 규격](https://agentclientprotocol.com/rfds/quotas-and-limits)은 초안 단계이므로 연결 시 지원 여부를 확인한다. 같은 계정의 같은 기간을 두 호스트가 보고해도 백분율을 더하지 않는다.
- **작업별 토큰** — 에이전트가 보고한 토큰을 세션, 프로젝트, 봇, 루틴별로 집계한다. [Skiff가 추가한 입력 추정량](03-architecture.md)은 따로 표시한다. [세션의 컨텍스트 사용률](https://agentclientprotocol.com/protocol/v1/schema)이나 토큰 합계로 구독 잔여량을 추정하지 않는다.
- **확인 불가** — 조회 실패나 미지원 시 마지막 확인 시각과 상태를 표시한다. 이를 한도 소진으로 판정하지 않는다.

## REQ-049 · 구독 한도에 따른 자동화 에이전트 전환

**합의한 방향** — 사용자가 직접 코딩할 구독 여유를 확보하기 위해 한도에 가까워진 에이전트의 자동화 작업을 다른 에이전트에 맡길 수 있게 한다.

**첫 버전 제안** — 새로 시작할 자동화 작업을 배정할 때 적용한다. 사용자가 직접 선택한 세션과 이미 실행 중인 작업은 그대로 유지한다. 예를 들어 Codex 사용률이 90%에 도달하면 다음 PR 리뷰를 Claude Code, agy 순서로 검토한다. 임계값과 순서는 설정 예시다.

| 상황 | 배정 규칙 제안 |
|---|---|
| 신규 봇·루틴 작업 또는 아직 시작하지 않은 독립 워커 | 사용자가 해당 작업에 허용한 후보 순서로 구독 로그인, 관련 한도, 프로젝트 접근 범위, 필수 도구와 승인 기능을 확인한다. [호스트 자원 한도](03-architecture.md)도 유지한다. |
| 한도 조회 실패 또는 일시적인 요청 제한 | 한도 소진으로 판정하지 않는다. 최근 확인 시각과 오류를 표시한다. |
| 허용된 후보가 모두 한도에 도달하거나 필수 도구가 없음 | 원래 작업 ID로 한 건만 보류한다. 사유를 알리고 한도 회복이나 설정 변경 시 다시 확인한다. |
| 작업 도중 실제 한도 소진 | 진행 상태를 기록하고 아래 REQ-050의 작업 유형별 정책을 적용한다. |

배정 기록에는 요청한 공급자, 실제 실행한 공급자, 선택 사유와 확인 시각을 남긴다. 전환된 세션에는 해당 작업에 허용된 프로젝트 메모리와 필요한 자료만 전달한다. 이전 공급자의 인증 정보와 승인 응답은 넘기지 않는다.

## REQ-050 · 실행 중 구독 한도 소진과 작업 인계

[39번 확정안](39-retry-edit-resume.md)에서 기존 역할 정책에 한도 예약과 인계 경합 처리 기준을 추가했다. 일반 코딩 세션, 하위 워커, 한도 예약은 구현했다. 코디네이터는 사용자가 워커별 상태를 확인하고 직접 넘긴다. 새 메인은 워커 목록과 끝난 결과를 받고, 워커는 그대로 남는다. 실제 한도 소진으로는 확인하지 않았다.

**합의** — 공급자가 한도 소진으로 더 진행할 수 없다고 알리면 작업 유형별 설정을 따른다. REQ-049의 사전 전환 기준에 도달했거나 한도 조회에 실패한 것만으로 진행 중인 작업을 옮기지 않는다.

| 작업 유형 | 기본 정책 | 처리 방식 |
|---|---|---|
| 일반 코딩 세션 | 사용자 확인 | 사용자가 다른 에이전트에 인계할지, 한도 회복 후 기존 세션에서 재개할지 선택한다. |
| 단독 실행 봇 | 자동 인계 | 허용된 후보 중 작업 조건을 충족하는 에이전트에 남은 작업을 맡긴다. 봇별 설정은 REQ-051을 따른다. |
| 코디네이터 | 사용자 확인 | 하위 워커별 진행 상태를 보여주고 사용자에게 코디네이터 전환 여부를 묻는다. |
| 하위 워커 | 코디네이터 판단 | 코디네이터가 해당 워커의 작업을 인계할지 대기할지 결정한다. |

인계할 때는 기존 워크트리와 미커밋 변경을 유지한다. 새 에이전트에 **목표, 진행 상황, 변경 파일, 남은 작업**을 전달한다. 외부 작업의 실행 여부가 불분명하면 결과를 확인하기 전까지 해당 작업을 반복하지 않는다. 자동 인계에도 같은 조건을 적용한다.

### 제안 · 인계 절차

1. 데몬이 원래 작업 ID에 한도 소진을 기록하고, 기존 실행이 멈췄는지 확인한다. 마지막 응답이 없어도 저장된 작업 지시, 도구 실행 기록, Git 변경 내역으로 인계 자료를 만든다. 확인되지 않은 내용은 따로 표시한다.
2. 사용자 확인이 필요하면 [알림 설정](14-notifications.md)에 따라 현재 공급자, 대체 후보, 확인 가능한 초기화 시각과 미완료 작업을 보여준다. 선택을 기다리는 동안 관련 후속 작업만 보류한다.
3. 새 공급자에서 같은 호스트의 작업 경로, 도구, 권한, 구독 및 자원 한도를 확인한다. 적합한 후보가 없으면 원래 작업을 보류한다. 같은 작업을 여러 에이전트가 동시에 이어받지 않도록 인계 대상을 하나만 확정한다.
4. Skiff 작업 ID와 부모·워커 관계를 유지하고 새 공급자 세션 ID를 연결한다. 코디네이터가 바뀌어도 이미 실행 중인 워커를 다시 생성하지 않는다. 재시도 횟수, 미처리 승인과 결과 전달 이력은 보존하고 이전 공급자의 승인 응답을 재사용하지 않는다.

예를 들어 리뷰 봇이 PR에 댓글을 전송한 직후 응답을 받지 못했다면 새 에이전트는 먼저 게시 여부를 조회한다. 이미 등록된 댓글은 완료로 처리한다. 조회로 판단할 수 없으면 재게시를 보류하고 사용자에게 확인한다.

## REQ-051 · 봇별 인계 설정과 역할별 기본값

**합의** — 봇 자체의 구독 한도가 소진되면 사용자가 해당 봇에 명시한 인계 정책을 먼저 적용한다. 별도 설정이 없으면 한도 소진 시점에 그 봇이 맡은 역할에 따라 결정한다. 호스트가 아래 표를 판단하고 한 단계에 한 번만 자동으로 넘긴다. 봇이 실제 요청을 제출하지 않으므로 시험 요청으로만 확인했고 설정 화면은 없다.

| 봇 설정 | 단독 실행 중 | 하위 워커 지휘 중 |
|---|---|---|
| 역할별 기본값 사용 | 자동 인계 | 사용자 확인 |
| 자동 인계 | 자동 인계 | 자동 인계 |
| 사용자 확인 | 사용자 확인 | 사용자 확인 |

예를 들어 Harbor 메인 봇이 워커 생성 권한을 갖고 있어도 혼자 업무를 정리하는 동안에는 기본적으로 자동 인계한다. 같은 봇이 프론트엔드와 API 워커를 지휘하고 있다면 사용자에게 확인한다. 이 봇에 ‘자동 인계’를 지정하면 두 경우 모두 자동으로 인계한다.

봇별 설정은 해당 봇의 인계 여부에 적용한다. 하위 워커 자체의 한도 소진은 REQ-050의 워커 정책을 따른다. 자동 인계 설정을 사용해도 기존 [작업 승인 정책](13-permissions.md)과 외부 작업 결과 확인 절차는 유지한다.
