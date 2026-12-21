# 26. 브라우저 연동 조사와 실측

2026-12-21 · Skiff v0.2.1 기준 · [작업 도구 요구사항](08-workspace-tools.md#req-002--browser) · [로드맵](10-roadmap.md)

**기본으로 D 혼합형을 채택했다.** 사람이 화면을 볼 때만 OS WebView를 열고, 메인이나 워커가 웹 작업을 요청할 때만 실행 호스트에서 Chromium을 시작한다. 메인 1개와 워커 5개를 열어도 웹 작업이 없으면 추가 브라우저를 시작할 이유가 없다. 독립적인 웹 작업 두 개부터 병렬로 허용하고 초과 요청만 대기시키는 정책을 먼저 시험한다.

v0.2.1에서 [브라우저 탭](../prototype/tool-surface.js)은 연결 관리·주소 복사와 예시 화면의 마킹을 제공한다. 아래는 외부 제품의 공개 구현 조사와 별도 실험 결과다. 이후 [Phase 6-1 구현과 검증](27-phase6-preview.md)에서 사용자 미리보기·마킹·대화 첨부와 선택형 C의 단발 캡처를 확인했다. 에이전트 조작과 동시 실행 기본값 확정은 남아 있다.

## 세 제품이 브라우저를 실행하는 위치

| 제품과 조사 태그 | 사용자와 에이전트가 함께 쓰는 방법 | 원격 연결과 수명 |
|---|---|---|
| [Orca v1.4.316](https://github.com/stablyai/orca/blob/v1.4.316/docs/site/content/docs/browser/overview.mdx#L41-L51) | 워크트리별로 탭을 정리한다. 에이전트가 사용자의 탭에서 [CLI로 탐색·클릭·입력](https://github.com/stablyai/orca/blob/v1.4.316/docs/site/content/docs/browser/overview.mdx#L92-L95)을 한다. [Design Mode](https://orca.dev/docs/browser/design-mode)는 지목한 요소의 DOM·계산된 CSS·이미지·메모를 대화에 전달한다. | 페어링한 원격 서버의 기본값은 화면을 현재 기기에서 그리고 HTTP(S)·WebSocket·DNS·루프백은 서버를 거치는 방식이다. 서버에서 렌더링하고 화면을 전송하는 선택지도 있다. 전환은 새 페이지에 적용된다. |
| [Paseo v0.22.1](https://github.com/getpaseo/paseo/blob/v0.22.1/packages/server/src/server/browser-tools/broker.ts#L289-L355) | [브라우저 도구](https://paseo.sh/docs/browser)를 켜면 데몬이 MCP 호출을 연결된 데스크톱의 웹뷰에 전달한다. 작업공간의 탭에서 접근성 트리의 요소를 참조하고 클릭·입력·캡처·콘솔 및 네트워크 기록 조회가 가능하다. | [원격 라우팅](https://github.com/getpaseo/paseo/blob/v0.22.1/packages/app/src/desktop/browser/store/state.ts#L130-L138)은 기본적으로 해당 호스트를 거친다. 데스크톱에서 탭을 유지할 수 있지만 연결된 브라우저 호스트가 모두 사라지면 데몬만으로 탭을 열 수 없다. |
| [T3 Code v0.1.17](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/browser.md) | 데스크톱의 로컬 페이지와 호스트의 헤드리스 Chromium 경로를 함께 둔다. 에이전트가 `preview_*` 도구를 쓰고 사용자가 **Take control**로 조작권을 넘겨받는다. | [원격 브라우저](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/remote-access.md#browser-on-a-remote-environment)는 웹·모바일에서 호스트 화면을 받는다. 원격 프로젝트에서 데스크톱 사용자가 연 탭은 미리보기 터널로 호스트의 localhost에 접근하며 현재 기기에서 그릴 수도 있다. |

**구현에서 확인한 차이**

- Orca는 [Electron 웹뷰](https://github.com/stablyai/orca/blob/v1.4.316/src/renderer/src/components/browser-pane/host-guest/lifecycle/browser-page-webview.ts#L52), 서버의 [오프스크린 창](https://github.com/stablyai/orca/blob/v1.4.316/src/main/browser/backends/offscreen-page-window-lifecycle.ts#L252-L264), [CDP 화면 전송](https://github.com/stablyai/orca/blob/v1.4.316/src/main/browser/cdp/screencast/browser-screencast-lane.ts#L76-L92)을 구분한다. [Memory Saver](https://orca.dev/docs/browser/overview)는 기본 4시간 동안 보이지 않은 대상 페이지를 회수하고 탭을 남긴다. 데스크톱에서 미저장 입력이 있거나 이를 판별하기 어려운 페이지는 보존한다. 워크트리별 탭 구분과 [로그인 프로필](https://orca.dev/docs/browser/profiles) 분리는 별개다.
- Paseo는 [보이지 않는 탭 유지](https://github.com/getpaseo/paseo/blob/v0.22.1/packages/app/src/desktop/browser/resident-webviews.ts), [프로필별 저장 영역](https://github.com/getpaseo/paseo/blob/v0.22.1/packages/app/src/desktop/browser/profiles.ts#L23-L28), [호스트별 프록시·터널](https://github.com/getpaseo/paseo/blob/v0.22.1/packages/desktop/src/features/browser-proxy/internal/proxy-manager.ts#L76-L86)을 따로 관리한다. 화면을 다른 탭으로 바꾼 상태와 데스크톱 앱이 종료된 상태의 차이가 중요하다.
- T3 Code는 [데스크톱 웹뷰](https://github.com/pingdotgg/t3code/blob/v0.1.17/apps/web/src/browser/HostedBrowserWebview.tsx#L435)와 [서버의 Playwright 컨텍스트](https://github.com/pingdotgg/t3code/blob/v0.1.17/apps/server/src/preview/ServerBrowserContexts.ts#L193-L289)를 구분한다. 격리 키가 있거나 시크릿 프로필이면 브라우저를 공유하고 컨텍스트를 나눈다. 영구 프로필은 별도로 시작한다. 컨텍스트와 생성 대기 요청이 없는 공유 브라우저는 [5분 후 종료](https://github.com/pingdotgg/t3code/blob/v0.1.17/apps/server/src/preview/ServerBrowser.ts#L819)한다. [화면 전송](https://github.com/pingdotgg/t3code/blob/v0.1.17/apps/server/src/preview/ServerBrowserStream.ts#L169-L206)에는 수신 확인과 일시정지를 사용한다. 문서의 Chromium 다운로드 용량은 설치 시 전송량이다.

## Skiff에서의 A~D 선택지

| 방식 | 사용자 화면과 메모리 특성 | 메인·워커 제어 | 맥에서 다른 PC의 작업을 볼 때 |
|---|---|---|---|
| A · Tauri WebView | 내장 미리보기와 펜 마킹에 적합하다. 이번 실험에서 한 화면의 추가 비용이 가장 낮았다. | Windows와 맥에서 요소 선택·입력·캡처를 각각 연결해야 한다. 앱에만 붙인 웹뷰는 앱 종료와 함께 사라진다. | 허용한 웹 경로를 터널로 전달해 맥에서 그린다. PC의 로그인·DOM·스크롤 상태를 그대로 보지는 못한다. |
| B · Playwright와 Chromium | 브라우저를 처음 시작할 때 비용이 들지만 여러 작업이 하나의 엔진을 쓸 수 있다. 사용자 조작 화면은 별도 구현이 필요하다. | 호스트 데몬에서 주체별 컨텍스트를 만든다. 탭을 닫아도 탐색·입력·검증·캡처가 가능하다. | PC에서 실행하고 결과 또는 화면을 보낸다. 맥은 PC에만 열리는 페이지도 결과로 확인할 수 있다. |
| C · 기존 Chrome/Edge 연결 | 이미 열린 브라우저를 재사용하면 시작 비용 일부가 사라진다. 프로필과 탭에 따라 추가 비용이 달라진다. | 연결에 동의한 브라우저·탭의 수명에 의존한다. 같은 프로필에서 병렬 작업의 로그인·사이트 상태가 섞일 수 있다. | 브라우저가 있는 PC에 중계 기능이 필요하다. 디버깅 포트는 외부에 개방하지 않는다. |
| D · A와 B를 필요할 때 조합 | 미리보기만 쓰면 A, 자동화만 쓰면 B에 해당한다. 같은 화면을 이중으로 열면 두 엔진의 비용을 낸다. | 메인과 워커는 호스트의 B를 쓴다. 사용자가 해당 작업을 보고 싶으면 기존 페이지의 화면과 조작권을 받는다. | 등록된 개발 페이지는 터널로 볼 수 있다. PC의 네트워크와 로그인 상태가 필요한 경우 호스트가 그린 화면을 받는다. |

[OS별 Tauri 엔진](https://v2.tauri.app/reference/webview-versions/)은 Windows에서 WebView2, macOS에서 WKWebView다. 특히 맥에서는 사람이 보는 WebKit과 워커의 Chromium에 렌더링 차이가 생길 수 있다. [Playwright의 컨텍스트](https://playwright.dev/docs/browser-contexts)는 쿠키와 사이트 저장소를 분리하며 운영체제의 권한 경계를 대신하지 않는다. C의 [CDP 연결](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp)은 Chromium 계열에 한정되고 Playwright 자체 연결과 지원 범위가 다르다. [Chrome의 기존 인스턴스 연결](https://developer.chrome.com/docs/devtools/agents/get-started/configuration/)은 사용자 설정과 허용 과정이 있다. [Chrome 136 이후의 기본 프로필 제약](https://developer.chrome.com/blog/remote-debugging-port)도 고려한다.

## 브라우저만의 추가 메모리

세 제품을 설치해 총메모리를 재거나 제품별 메모리 순위를 매기지 않았다. Skiff에 넣을 수 있는 네 구조를 동일한 Lab 페이지로 시험했다. 단위는 MiB이고 값은 **독립 실행 3회의 증가량 중앙값**이다. Windows의 전용 작업 집합과 macOS의 물리 메모리 사용 지표는 집계 방법이 다르므로 같은 OS 열 안에서 비교한다.

| 구성 | 실제 페이지 구성 | Windows | macOS |
|---|---|---:|---:|
| A | 사용자 1 | 28.0 | 90.6 |
| B | 자동화 1 | 132.6 | 170.8 |
| C · 이미 실행 | Chrome에 탭 1 추가 | 111.6 | 207.5 |
| C · 시작 포함 | Chrome 시작 후 탭 1 추가 | 260.3 | 408.5 |
| D | 사용자 1 + 자동화 1, 총 2 | 156.3 | 234.4 |

A의 맥 단일 페이지는 52.4~115.0MiB였다. 한 자리까지 표기한 값은 원자료 대조용이며 운영 환경별 편차가 더 크다. D에서 사용자만 페이지를 열면 A 경로만 사용한다. 사용자 화면 없이 데몬이 작업하면 B 경로만 사용한다.

| 총 6개 Lab 페이지 | Windows | macOS |
|---|---:|---:|
| A · 사용자 웹뷰 6개 | 149.7 | 307.4 |
| B · Chromium 1개, 컨텍스트 6개 | 288.7 | 432.8 |
| C · 실행 중인 Chrome에 탭 6개 추가 | 248.7 | 670.8 |
| C · Chrome 시작 비용 포함 | 396.0 | 870.2 |
| D · 사용자 1 + 자동화 5 | 299.7 | 432.4 |
| 대조군 · Chromium 인스턴스 6개 | 449.7 | 584.6 |

- **메인 1 + 워커 5가 모두 웹 작업을 수행**하면 B의 공유 방식은 인스턴스를 각각 띄울 때보다 Windows에서 161.0MiB, 맥에서 151.8MiB를 적게 썼다. 공유 방식에서도 페이지마다 저장 영역을 나눴다.
- **사용자 화면을 한 장 더 열면 총 7개**다. D의 증가량은 Windows 310.4MiB, 맥 488.9MiB였다. 같은 수의 페이지를 모두 헤드리스로 연 대조군은 각각 320.7MiB, 487.1MiB였다. 후자는 사용자를 위한 화면 전송이나 입력 처리 비용을 포함하지 않는다.
- **같은 프로필의 한계**도 확인했다. 첫 페이지가 쓴 테스트용 `localStorage` 표시를 B와 D의 자동화 페이지에서는 첫 페이지만, C의 같은 출처·같은 프로필 탭에서는 6개 모두 읽었다. C로 측정한 범위는 별도 프로필의 Chrome이며 Edge와 실사용 프로필은 열지 않았다. CDP 자체가 모든 저장 영역을 공유하도록 강제한다는 의미는 없다.

### D에서 무엇을 줄일 수 있을까

별도 실험에서 **사용자 미리보기 1개를 계속 유지**하며 에이전트용 컨텍스트 수만 바꿨다. 이후 모든 페이지에 검색어를 입력하고 기기 해상도에서 JPEG 품질 70으로 캡처했다. 위 실험과는 실행 순서와 기준선이 달라 같은 행의 값도 조금씩 다르다.

| 한 회차의 순서 | Windows | macOS |
|---|---:|---:|
| 사용자만 미리보기 | 25.6 | 52.6 |
| 자동화 1개 추가 | 157.0 | 215.9 |
| 자동화 총 2개 | 194.3 | 262.7 |
| 자동화 총 6개 | 316.5 | 473.4 |
| 6개에 모두 입력 | 330.0 | 481.6 |
| 그중 1개 캡처 후 | 330.9 | 514.8 |
| 나머지 5개까지 순차 캡처 후 | 332.0 | 696.1 |
| 자동화 컨텍스트 전부 닫고 엔진 유지 | 117.4 | 189.4 |
| 제어 프로세스와 엔진까지 종료 | 21.2 | 42.2 |

1. **웹 작업을 요청한 세션에만 할당한다.** 자동화 페이지를 2개에서 6개로 늘렸을 때 각 회차의 증가량 중앙값은 Windows 117.8MiB, 맥 211.3MiB였다. 두 개를 기본으로 시험할 이유다. 일반 코딩 작업의 동시 실행 한도와 따로 관리한다.
2. **기본 캡처는 화면에 표시되는 크기를 쓴다.** 맥에서 6장을 캡처하기 전후의 차이는 2560×1600 원본에서 +214.4MiB, 1280×800 CSS 크기에서 −6.5MiB였다. 이미지 한 장의 중앙값은 각각 147.7KiB와 58.3KiB였다. 음수는 관측 중 메모리가 회수될 수 있다는 뜻이다. 원본은 사용자 요청이나 픽셀 단위 검토용으로 남긴다.
3. **빈 브라우저도 회수한다.** 탭을 모두 닫은 뒤 공유 브라우저와 제어 프로세스까지 종료하면 회차별 차이의 중앙값으로 Windows 96.7MiB, 맥 147.2MiB가 더 줄었다. 마지막 작업이 끝나면 컨텍스트를 닫고, 대기 요청이 없을 때 엔진을 종료하는 편이 유리하다. 재시작 지연과 유휴 시간의 최적값은 추가 측정이 필요하다.

[메모리 측정값](phase6/browser-memory.csv)의 `base`는 기본 실험, `pages`는 2·6·7페이지 비교를 위한 보완 실험이다. A·B·C의 숫자는 추가 페이지 수, D의 숫자는 사용자 화면을 제외한 자동화 페이지 수다. `Cbase`는 빈 Chrome, `full`은 그 시작 비용 포함, `shot`은 입력과 캡처 후 상태다.

`pool_device`와 `pool_css`는 위 추가 실험을 기기와 CSS 해상도에서 실행한 결과다. U는 사용자만, Input·ShotOne·ShotAll은 입력 직후·1장·6장 캡처 후, Warm·Closed·End는 자동화 컨텍스트·엔진·사용자 창까지 차례로 닫은 시점이다. 이름이 Cost로 끝나는 값은 같은 회차에서 두 시점을 뺀 결과다. ShotCost와 SingleCost는 입력 직후 대비 6장·1장 캡처, IdleCost는 엔진 유지와 종료, ScaleCost는 자동화 6개와 2개의 차이다.

## 원격 경로 두 가지를 실제 기기에서 확인

Windows에서만 열린 Lab 테스트 페이지와 맥을 Tailscale로 연결했다. 임시 SSH 터널의 양 끝은 루프백으로 제한했다. 세 번 모두 아래 두 경로를 순서대로 열었다.

1. **맥에서 렌더링**. 맥의 Tauri WKWebView가 터널로 Windows의 HTML·JS·CSS와 테스트용 API를 요청했다. 페이지 안의 검증 코드가 업무 보드로 이동해 카드 30개가 렌더링됐는지 확인했다. 3회 모두 통과했다. 개발 서버를 로컬처럼 보고 마킹할 때 유용하다.
2. **PC에서 렌더링**. 맥이 다음 동작을 요청하면 Windows의 Playwright가 정해진 동작을 실행하고 화면을 캡처했다. 회차마다 탭 이동 클릭 1회, 검색어 입력 6회를 수행했다. 맥의 WKWebView가 JPEG 21장을 모두 1280×800으로 디코딩했다. 한 장당 중앙값은 약 62.5KiB였다.

| 단발 요청 | 횟수 | PC 동작·캡처 중앙값 | 맥 요청부터 디코딩까지 중앙값 | 전체 구간 최솟값~최댓값 |
|---|---:|---:|---:|---:|
| 첫 클릭 | 3 | 75ms | 101ms | 99~108ms |
| 이어서 입력 | 18 | 28.5ms | 52.5ms | 44~81ms |
| 전체 | 21 | 31ms | 53ms | 44~108ms |

[원격 측정값](phase6/browser-remote.csv)에서 두 시간은 각각 같은 기기의 단조 시계로 쟀다. 요청 전에 브라우저와 네트워크 경로를 열어 뒀다. 맥의 디코딩 완료까지의 값에는 PC 동작·캡처 시간이 이미 포함된다. 이 수치로 영상 프레임 수, 실제 페인팅 지연, 사내 VPN이나 인터넷 환경의 응답 속도를 추정할 수 없다.

## 실험 방법과 한계

- **동일한 대상**. Skiff Lab의 실제 프런트엔드 빌드에 격리된 로컬 응답을 연결했다. 업무 카드 30개와 1280×800 CSS 픽셀을 확인했다. 실제 DB·사용자 계정·사내 서비스를 사용하지 않았다.
- **환경**. Windows 11 x64 32GB, WebView2 159, 배율 1과 Apple Silicon macOS 26.4.1 24GB, WKWebView, 배율 2에서 각각 실행했다. Tauri 2.13.1, Wry 0.58.2, Playwright Core 1.66.1, Chromium Headless Shell 161, Chrome 159를 사용했다. 엔진 버전 및 창 형태에 따른 차이도 수치에 포함된다.
- **측정 범위**. 빈 Tauri 셸을 유지하고 각 조건 시작 직전과 페이지 로딩 후 시험에 속하는 프로세스의 메모리 합계 차이를 구했다. Windows는 프로세스 트리의 `WorkingSetPrivate`, 맥은 `ri_phys_footprint`를 사용하고 시험 앱이 소유한 WebKit 프로세스를 포함했다. B·C·D 자동화 비용에는 Node 제어 프로세스가 들어간다. 측정기와 Lab 응답 서버, Skiff 본체·데몬·모델은 제외했다. GPU 전체 사용량이나 순간 최대치는 측정하지 않았다.
- **절차**. 각 조건에서 기본 2.05초 대기 후 320ms 이상의 간격으로 5번 읽어 중앙값을 냈다. 캡처 후에는 0.9초 뒤부터 읽었다. 매회 기준값을 먼저 빼고 세 회차의 중앙값을 구했다. 반올림 전 수치로 계산해 표시값의 단순 차이와 다를 수 있다. 같은 회차에서는 1개부터 순차적으로 추가해 지정 개수가 동시에 열린 상태를 측정했다. 테스트 순서와 캐시, OS 메모리 회수 정책의 영향을 받는다.
- **기준선**. A는 화면에 띄우지 않은 Tauri 창을 추가했다. A의 클릭은 페이지 안의 검증 코드가 실행했다. C는 실사용 브라우저와 분리된 임시 프로필로 최소화된 빈 창을 먼저 생성했다. C의 추가 비용은 이 상태를 기준으로 한다. 시작 포함 비용은 Chrome 시작 전 기준이다. 대조군 X는 하나의 Node 제어기가 별도 Chromium 인스턴스를 각각 띄운다.
- **검증 범위**. 기본·페이지 수 보정 실험에서 OS별 550개 메모리 표본과 108건의 자동화 페이지 검사 결과를 대조했다. 검색어 입력값, 업무 카드 수, 사이트 저장소 표시, JPEG 생성 여부를 확인했다. 브라우저 자동화 도구 수준의 실험이다. Codex·Claude Code·AGY 호출, 로그인 인계, Skiff 원격 권한, 앱 종료 후 재접속, HMR·WebSocket과 연속 화면 전송은 제품에서 별도로 검증해야 한다.

## Phase 6에 적용할 순서 제안

**구현 기록**. [Phase 6-1](27-phase6-preview.md)은 사용자 미리보기와 마킹, [Phase 6-2](28-phase6-agents.md)는 별도 에이전트 페이지를 다룬다. [Phase 6-3](29-phase6-remote.md)에는 실행 컴퓨터가 그린 화면과 조작권 인계를 적용했다. 아래의 출처 터널은 후보로 남긴다.

1. **미리보기와 마킹**. 기존 우측 고정 패널을 유지하고 브라우저가 선택될 때 사용자 화면을 연다. 페이지의 호스트를 명확하게 표시하고 펜·영역·요소 선택 결과를 현재 대화의 초안에 넣는다. 화면을 멈춘 시점의 스크린샷·뷰포트·위치와 필요한 요소 정보만 보낸다. 외부 페이지에는 [Skiff 앱의 Tauri 명령 권한](https://v2.tauri.app/security/capabilities/#remote-api-access)을 주지 않는다.
2. **탭이 닫혀도 실행하는 메인·워커**. 실행 호스트·프로젝트·레포·연결 버전·세션·실행 ID와 역할로 대상을 결정한다. 같은 권한 범위에서 엔진 하나를 공유하고 작업별 컨텍스트를 나눈다. 기본 결과는 짧은 요소 정보·검증 요약으로 남기고 실패하거나 사용자가 요청할 때만 이미지와 필요한 로그를 첨부한다. 이동·입력과 제출·업로드는 별도로 판정한다.
3. **다른 컴퓨터에서 이어보기**. 회사 PC의 VPN으로만 열리는 페이지라면 PC에서 그리고 맥에는 화면을 보낸다. 등록된 출처만 터널 미리보기로 연결하는 방식은 후속 검토 대상이다. 실행 컴퓨터와 화면을 보는 기기를 분리해 표시한다. 연결이 끊겨도 맥의 같은 포트로 자동 전환하지 않는다.
4. **조작권과 자원 회수**. 사용자가 작업 중인 페이지를 직접 잡으면 에이전트의 입력을 멈춘다. 돌려주면 같은 페이지를 다시 읽는다. 작업 취소·권한 회수·오프라인·재접속을 각각 검증한다. 화면을 닫으면 전송부터 멈추고 백그라운드 작업은 유지한다. 선택형 C는 사용자가 지정한 개발 탭의 캡처까지만 지원하며 로그인이나 조작권을 이어받는 기능은 별도로 검토한다.

제품에서의 검증은 [Lab 완료 기준](08-workspace-tools.md#req-002--browser)을 따른다. Windows와 맥에서 Codex·Claude Code·AGY를 바꿔 가며 메인과 워커가 다른 필터를 유지하고 사용자 초안이 변하지 않는지 확인한다. 에이전트 동작 중 앱 종료, 원격 재접속, 제출 중단과 중복 실행 방지, 권한 변경, 자원 회수까지 통과해야 실제 연동을 완료한 것으로 본다.
