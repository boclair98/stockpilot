# 한글과 금융 숫자의 서체

웹 본문과 확대 차트는 [consumer.css](../frontend/app/consumer.css)의 글꼴 순서를 따른다. 브라우저가 기기에서 `Toss Product Sans` 또는 `Toss Product Sans OTF`를 찾으면 해당 서체를 쓴다. 브라우저가 두 서체를 사용할 수 없거나 특정 글자가 빠져 있으면 [Pretendard Variable](../frontend/public/fonts/PretendardVariable.woff2)로 표시한다. 이 파일까지 불러오지 못하면 시스템 글꼴을 쓴다.

[토스의 안내](https://techchat-apps-in-toss.toss.im/t/webview-font-family/5267)에 따라 토스 전용 글꼴 파일을 포함하거나 외부에서 불러오지 않는다. StockPilot이 직접 제공하는 글꼴은 [SIL OFL 1.1](../frontend/public/licenses/pretendard.txt)의 Pretendard Variable이다.

| 역할 | 기준 |
| --- | --- |
| 시장 제목 | 22–28px / 700 / 줄높이 1.3 |
| 시장 목록 종목명·현재가 | 15–16.5px / 600 / 줄높이 1.4 |
| 등락·시가총액 등 비교값 | 시장 목록 13–15px / 500. 통화와 부호를 숫자에 붙이고 숫자 열은 오른쪽 정렬 |
| 관심종목 | 시장 옆 요약과 전용 화면 모두 종목명·현재가 600, 등락 500, 코드·시각 400 |
| 종목 상세 가격 | 31–43px / 700 / 줄높이 1.15 |
| 확대 차트 | 축은 12px. 위아래 경계에 걸치는 눈금은 생략한다. 선택일 종가는 상단에, 거래량은 시가·고가·저가와 함께 표시한다. 가로 화면에서는 이 정보 행이 차트 아래로 이동한다. |
| 설명·코드·시점 | 12–14px / 기본 400. 한글 어절 우선, 긴 식별자는 필요시 줄바꿈 |
| 입력 | 16px 이상. 숫자 열은 `tabular-nums`, 금액과 부호를 함께 읽게 배치 |

## 읽기 설정

`data-theme`는 `light` 또는 `dark`이며 네이티브 입력과 스크롤바까지 맞춘다. `data-text="large"`는 브라우저 기본 크기 기준 112.5%다. `--reading-size`는 설명, `--sp-row-type`은 시세 목록이다. 시장 제목은 −.02em, 상세 가격은 −.012em, 본문과 목록은 글꼴 기본 자간을 쓴다. 좁은 비교 패널에서는 날짜 선택을 한 줄 전부에 배치한다.

브라우저 개발자 도구의 ‘렌더링된 글꼴’에서 종목명과 가격에 실제로 쓰인 서체를 확인한다. CSS에 지정한 첫 글꼴과 실제로 표시된 글꼴은 다를 수 있다.

## 검수 방법

`frontend`에서 [격리 서버를 실행](../README.md)하고 `STOCKPILOT_VERIFY_URL`을 지정한다. 글꼴이 로드된 뒤 밝고 어두운 화면에서 확대와 줄바꿈을 확인한다. 색만으로 상승·하락·선택을 구분하지 않는다.

- `node scripts/verify-investor-style.mjs`로 글꼴 우선순위, 시장과 관심종목의 굵기, 웹폰트 요청 실패 시 표시를 확인한다. `--stress`를 붙이면 좁은 화면과 글자 확대를 점검한다.
- `node scripts/verify-market-focus.mjs`로 긴 미국 종목명과 큰 달러 금액의 줄바꿈, 검색 실패와 재시도를 확인한다.
- `node scripts/verify-detail-design.mjs`로 상세 화면에서 확대 차트를 열고, 가로 전환과 선·일봉 및 RSI·MACD 변경 뒤 각 축의 글자 경계와 선택일 수치, 닫기 후 초점 복귀를 확인한다.
- `VISITOR_FIXTURE=1`을 추가해 띄운 방문자용 격리 서버를 대상으로 `node scripts/verify-display-options.mjs`를 실행한다. 키보드 전환, 글자 크기, 저장 실패 뒤 다른 탭의 금액 가림을 확인한다.
