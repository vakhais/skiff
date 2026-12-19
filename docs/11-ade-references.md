# 11. 참고 제품과 Skiff의 설계 선택

[문서 지도](README.md) · [워커 알림 조건](05-agent.md) · [검증 계획](10-roadmap.md)

2026-12-15 기준 공개 문서에서 확인한 동작과 Skiff에 적용할 제안을 구분한다. 사용자의 작업 PC에 설치된 버전과 실제 설정은 확인하지 않았다.

## Paseo · 코디네이터가 워커 생성 시 알림을 선택

[Paseo MCP 문서](https://paseo.sh/docs/mcp)는 부모 에이전트가 하위 에이전트를 만들 때 알림 구독을 설정하고 완료·오류·권한 요청 등을 전달받는 방식을 설명한다. [에이전트 수명 문서](https://github.com/getpaseo/paseo/blob/main/docs/agent-lifecycle.md)는 한 차례의 응답이 끝난 뒤에도 백그라운드 작업이 남을 수 있는 경우를 다룬다.

**Skiff 제안** — 워커를 만드는 MCP 요청에서 결과 전달 조건을 지정한다. 예를 들어 API 구현 완료는 즉시, 두 검토 결과는 함께 받는다. 한 번의 응답이 끝났다는 이유만으로 해당 워커의 전체 작업을 완료로 표시하지 않는다.

## Orca · 진행 기록과 판단이 필요한 보고를 분리

[Orca 오케스트레이션 문서](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/cli/orchestration.mdx)는 진행 메모를 조용히 갱신하는 기능과 코디네이터에게 보고하거나 질문하는 기능을 구분한다. 완료 보고에 작업과 실행 시도를 식별할 값도 포함한다. [Orca Bots](https://orca.dev/bots)는 봇에 역할을 맡기고 외부 요청을 연결하는 흐름을 보여준다.

**Skiff 제안** — 진행률은 워커 목록에 바로 표시한다. 결과, 질문, 권한 요청은 각각 다른 경로로 전달한다. 재시도 전의 보고가 늦게 도착해도 현재 시도의 상태를 덮어쓰지 않게 한다. 봇의 반복 업무에도 같은 판단 기준을 적용할 수 있는지 검토한다.

## T3 Code · 실행 호스트와 화면 사이의 상태 관리

[T3 Code 아키텍처](https://github.com/pingdotgg/t3code/blob/main/docs/internals/overview.md)는 작업 환경의 서버가 실행을 담당하고, 명령 접수와 이벤트를 저장한 뒤 후속 작업을 수행하는 구조를 설명한다. 클라이언트는 필요한 상태를 구독한다. [사용자 문서](https://github.com/pingdotgg/t3code/blob/main/docs/user/README.md)에는 여러 공급자 연결, 변경 검토, 모바일 알림 관련 안내가 있다.

**Skiff 제안** — 데몬이 결과를 먼저 기록하고 전달 여부를 따로 관리한다. 모바일 재접속은 저장된 진행 상태를 복원한다. 화면을 다시 열었다는 이유로 워커나 코디네이터가 작업을 반복하지 않게 한다.

## 원격 연결 비교

T3 Code, Paseo, Orca, Codex, Claude Code의 원격 접속·페어링·여러 호스트 방식은 [19. 원격 연결 설계](19-remote.md#다른-ade는-어떻게-하나)에 정리했다.

## 에이전트 연결과 한도 처리 구현 비교

아래 링크는 확인한 커밋의 코드와 문서를 가리킨다. 각 제품에서 확인한 실행 경로를 정리했다. 제품에 따라 터미널이나 다른 실행 모드도 제공할 수 있다.

| 제품 | 확인한 코드 | Skiff에 적용할 점 |
|---|---|---|
| Paseo | [Codex App Server로 스레드 재개](https://github.com/getpaseo/paseo/blob/e6a4df64d9f0b9c0b0ce6340af20e47aabe0acaa/packages/server/src/server/agent/providers/codex-app-server-agent.ts#L4763), [Claude SDK에 연속 입력 전달](https://github.com/getpaseo/paseo/blob/e6a4df64d9f0b9c0b0ce6340af20e47aabe0acaa/packages/server/src/server/agent/providers/claude/agent.ts#L4375-L4377), [설치된 agy의 ACP 사용](https://github.com/getpaseo/paseo/blob/e6a4df64d9f0b9c0b0ce6340af20e47aabe0acaa/public-docs/supported-providers/antigravity.md#L11) | 공급자마다 세션을 제어하는 방식이 달라도 화면과 코디네이터는 같은 작업 흐름을 사용한다. |
| T3 Code | [Codex 재개](https://github.com/pingdotgg/t3code/blob/aaf30df4822fce918a95e84d6258c35e885cdd6d/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L4422)와 [Claude SDK 실행](https://github.com/pingdotgg/t3code/blob/aaf30df4822fce918a95e84d6258c35e885cdd6d/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts#L2146-L2150)을 분리한다. [Codex 한도](https://github.com/pingdotgg/t3code/blob/aaf30df4822fce918a95e84d6258c35e885cdd6d/apps/server/src/provider/CodexProvider.ts#L712-L717)는 App Server에 요청하고 [Claude 한도](https://github.com/pingdotgg/t3code/blob/aaf30df4822fce918a95e84d6258c35e885cdd6d/apps/server/src/provider/ClaudeProvider.ts#L637-L645)는 실험적인 SDK 기능으로 조회한다. | 대화 가능 여부와 한도 조회 가능 여부를 따로 관리한다. 한도 조회 실패로 정상 세션까지 막지 않는다. |
| Orca | [Claude 입력 대기열과 권한 응답](https://github.com/stablyai/orca/blob/2434a70ad77298868ad044a335980f0852a6470a/src/main/claude/claude-stream-json-connection.ts#L116-L129)을 SDK 세션에 연결한다. [자동 전환 설정](https://github.com/stablyai/orca/blob/2434a70ad77298868ad044a335980f0852a6470a/src/renderer/src/components/settings/accounts/providers/AutomaticAccountSwitchingSetting.tsx#L158)과 [대체 계정 선택](https://github.com/stablyai/orca/blob/2434a70ad77298868ad044a335980f0852a6470a/src/main/runtime/agent-session/installation/usage-limit-account-usage.ts#L214-L219)은 해당 공급자 안에서 계정을 찾는다. | 계정 전환과 다른 에이전트로의 작업 인계를 구분한다. |

세 제품의 조사 범위에서는 구독이 일정 비율 남았을 때 Codex 작업을 Claude Code나 agy로 자동 이관하는 구현까지 확인하지 못했다. 별도 참고 사례인 [OpenClaw의 모델 전환](https://docs.openclaw.ai/concepts/model-failover)은 일시적 오류의 재시도, 같은 공급자 내 계정 변경, 다음 모델 선택을 구분한다. Skiff의 **한도 소진 전 신규 자동화 배분**은 이 사례들을 바탕으로 한 자체 제안이다.

## Skiff에서 검증할 차이

하나의 사건이 화면 갱신, 사용자 알림, 코디네이터 모델 호출로 각각 이어지는 조건을 따로 정한다. 워커별 조건과 그룹 완료 규칙의 조합은 Skiff의 설계안이다. 먼저 5개 워커 시나리오에서 결과 누락과 중복을 검사하고 실제 호출 수와 지연 시간을 비교한다. 세 제품의 RAM 사용량이나 토큰 효율을 비교 측정한 결과는 아직 없다.
