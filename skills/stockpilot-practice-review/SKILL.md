---
name: stockpilot-practice-review
description: Evaluate StockPilot guest replay changes on /practice. Use for next-day predictions, session summaries, trade reflections or replay regressions involving price disclosure, mobile interactions and read-only production checks.
---

# StockPilot 연습 기능 검토

먼저 `AGENTS.md`, `docs/paper-trading-flow.md`, `frontend/components/PracticeLab.tsx`와 대상 변경을 읽는다. 실제 거래와 분리된, 브라우저 메모리에서만 진행하는 한 번의 연습을 검토한다.

1. `evals/evals.json`의 실제 과제를 기존 화면과 새 화면에서 같은 시세로 실행한다. 로컬 정적 빌드와 `frontend/scripts/preview-functional.mjs`의 격리 모드를 사용한다. `STOCKPILOT_VERIFY_URL`에는 루프백 주소만 지정한다. 필요하면 `STOCKPILOT_PLAYWRIGHT`에 설치된 Playwright 경로를 지정한다.
2. `frontend`에서 `node scripts/verify-practice-prediction.cjs`로 계산, `node scripts/verify-practice-reflection.mjs`로 화면과 상태 전환, `node scripts/verify-first-practice.mjs`로 첫 방문 경로를 확인한다. 수익률과 적중률은 분모가 다르므로 두 결과를 별도로 기록한다. 예측 전 화면의 DOM과 차트에서 미래 가격 노출 여부도 살핀다.
3. 차트와 접힌 표의 실제 행 수가 모두 공개한 날짜 수와 같은지 확인한다. 보이지 않는 표에 미래 종가가 남으면 보조기기에서 답을 먼저 읽을 수 있다.
4. 키보드로 선택·해제·공개·복기를 반복한다. 작은 화면과 PC에서 첫 선택, 공개 직후, 마지막 날의 스크린샷을 비교한다. 320px·글자 125%에서 하락 → Tab으로 메모에 이동한 뒤 `getBoundingClientRect()`로 메모 하단이 고정 메뉴 상단보다 위인지 확인한다. 다시 시작 후에는 차트의 날짜가 화면 위로 밀리지 않아야 한다. 계좌 수치, 식별자, 실제 메모가 포함된 이미지는 공유하지 않는다.
5. 다른 검토자가 발견한 문제를 재현하고 고친 뒤 실패했던 과제와 관련 회귀 검사를 다시 시행한다. 관찰하지 못한 상태는 미검증으로 보고한다. 배포 승인이 있는 작업에서만 배포 후 `node scripts/verify-first-practice.mjs --production`을 실행한다. 이 검사는 공개 응답과 다음 종가를 대조하며 실제 주문이나 로그인은 시도하지 않는다.

결과는 `과제 | 기존 동작 | 변경 후 관찰 | 근거`로 요약하고, 남은 실패와 외부 진단은 분리해 적는다.
