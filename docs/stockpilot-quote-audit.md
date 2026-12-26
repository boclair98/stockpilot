# StockPilot 시세·기간 비교 검토

## 2026-12-27 구현 전 판단

방문자가 시장 순위에서 종목을 고르고, 관심과 상세에서 모의주문에 쓰는 가격을 확인한 뒤, 세 종목의 같은 기간 가격 변화를 비교하는 여정을 기준으로 삼는다. 운영 계좌나 체결 내역은 조회하지 않는다. 실제 주식 거래나 투자 조언은 범위에 없다.

### 재현과 한계

비로그인 Chrome의 한국 시간대, 1440×900과 390×844에서 [시장](https://stockpilot.coders.kr/), [삼성전자 상세](https://stockpilot.coders.kr/?view=detail&market=KR&exchange=KRX&symbol=005930), [세 종목 비교](https://stockpilot.coders.kr/compare?items=KR%3AKRX%3A005930%2CKR%3AKRX%3A000660%2CUS%3ANAS%3AAAPL&days=60)를 열었다. 순위 183,900원(+1.71%), 상세·주문 참조 183,800원(+1.66%)이 재현됐다. 비교 모바일은 큰 소개와 검색에 첫 화면 대부분을 할애하고, PC에서는 같은 행의 두 번째와 세 번째 카드가 20px 내려간다. 캡처는 로컬 검토용 `sp-pricing-1227/{market,details,compare}-{390,1440}.png`로 분리했다.

| 관찰 지점 | 원천과 시간 | 보존할 계약과 주의점 |
| --- | --- | --- |
| 국내 순위 | KIS 순위의 시장 구분 J, KRX. 목록 세대 120초, 연속 조회용 상태는 저장 시점부터 900초 유지 | 목록 세대 시각과 각 공급자 응답 시각을 분리한다. 순위·시총·거래량·등락률은 한 묶음이다. |
| 국내 관심·상세·모의주문 | KIS 현재가 UN 또는 통합 체결 스트림. 메모리와 공유 키에 5초 재사용 경로가 있고 별도 대표 종목 묶음이 있다. | 상장 코드 KRX와 호가 출처가 다르다. 조회 시각을 체결 시각으로 간주하지 않는다. 원천 거래일·시각·장 구분이 없으면 미제공이라고 밝힌다. |
| 전일 대비 | 개별 현재가의 KIS 전일 차액과 등락률. 관찰값의 차액은 +3,000원으로 역산 기준가는 180,800원이다. | 전일 기준가가 있으면 그 값을, 없으면 부호를 반영한 차액으로 구한 값을 표시한다. 분모가 확인되지 않으면 추정하지 않는다. |
| 기간·선택일 | KIS 국내 일봉 UN, 해외 현지 일봉. 국내 FID_ORG_ADJ_PRC 0, 해외 MODP 1 요청. 공유 일봉 캐시 3,600초 | 공통 첫 거래일 종가가 기간·선택일의 분모다. 182,400원에서 183,800원이면 약 +0.77%다. 종목별 최대 낙폭은 구간 안의 자체 거래일 고점 대비 이후 하락률이다. |

요청 시장과 원천 시각 부재는 코드·응답으로 확인된다. 두 가격의 차이가 특정 거래소 체결이나 특정 세션 때문에 생겼다고 단정할 근거는 없다. 위 수치는 관찰 기록에만 두고 제품 계산은 응답값으로 한다.

### 시안과 반론

- 현 상태는 재조회와 검색이 쉽지만 선택한 결과를 보기까지 스크롤해야 하고, 서로 다른 두 분모를 직접 추측해야 한다.
- A안은 매번 개별 시세로 순위 가격을 덮고 세부 수치는 기존 카드에 추가한다. 같은 숫자가 보이지만 순위의 정렬·거래량·시총·기준 시각을 왜곡하고 개별 요청이 늘어난다.
- B안은 순위 기준과 모의주문 기준을 가격 가까이 구분하고 같은 종목의 같은 개별 시세는 최신 검증본으로 공유한다. 2개 이상이면 기간·공통 종가 표를 먼저, 차트와 선택일, 개별 시세·전일 분모와 검색을 다음에 배치한다. 0~1개는 선택을 먼저 돕는다. 검색으로 바로 갈 수 있어야 한다.
- B안의 가장 큰 약점은 초보자가 새로운 기준 문구와 숫자에 압도될 수 있다는 점이다. 공통 기준은 표 위 한 줄로 요약하고 원천·캐시 상세는 펼쳐서 읽도록 한다. 좁은 화면에서는 한 종목의 시작·종료가와 수익률이 같은 묶음에 남도록 한다.

### 시각 근거

같은 날 같은 두 화면 크기에서 [토스증권 삼성전자](https://www.tossinvest.com/stocks/A005930/order)의 종목명·코드, 가격 옆 비교 시점, 모바일 차트 바로 위 가격과 PC 주문 영역을 확인했다. [TradingView 삼성전자](https://www.tradingview.com/symbols/KRX-005930/)에서 PC 거래소·장 상태·지연·종가 기준과 기간별 값, 모바일 가격·통화와 기간 탐색을 봤다. TradingView 모바일의 차트 내부는 로딩 상태였다. 로컬 근거는 `sp-pricing-1227/{tosslong,tv}-{390,1440}.png`다. 다른 서비스의 수치·자산·전용 서체·보조 패널은 가져오지 않는다.

[VoltAgent](https://github.com/VoltAgent/awesome-design-md)의 [Coinbase DESIGN.md](https://github.com/VoltAgent/awesome-design-md/blob/main/design-md/coinbase/DESIGN.md)에서 금액과 보조 텍스트의 위계, [Oh My Design 토스증권](https://oh-my-design.kr/ko/design-systems/toss-securities)에서 반복 간격과 숫자 정렬을 검토했다. StockPilot의 기존 서체·테마 토큰을 유지하며 보조 13~14px, 본문 15~16px, 금액은 고정폭 숫자와 우측 정렬, 연관 항목 4~8px와 그룹 12~20px를 출발점으로 한다. 한국어 어절, 긴 영문 이름, 큰 글자, 가린 금액과 키보드 초점도 확인한다.

### 구현·검증 계획

1. 서버의 KIS 시세·순위 처리에서 조회와 원천 시각, 캐시 재사용, 부호, 전일 분모를 분리한다. 늦게 도착한 이전 캐시가 새 시세를 덮는 경우와 응답 실패를 재현한다. 기존 API, 시세 노후 판정, 주문과 페이지 연속 조회를 보존한다.
2. 순위·관심·상세·주문의 시세 출처 표현을 맞춘다. 확인 시점의 서버 판정이 우선하며 추후 체결가를 보장하지 않는다. 같은 종목의 이전 응답과 기기 캐시는 최신 응답을 덮지 않도록 검증한다.
3. 비교는 1주·1개월·3개월의 공통 거래일, 선택일, 전일을 분리한다. 기간 변경, 종목 추가·제거·재시도, 일부 응답 지연·실패, 거래일 부족, 통화 혼합, 장기 이름과 URL 복원을 확인한다.
4. 현행·변경 후 같은 단위 검사를 돌리고 격리 브라우저에서 320·360·390·430·768·1024·1366·1440px와 두 테마, 확대, 키보드를 점검한다. 체크하지 못한 환경은 별도로 기록한다.

## 구현 중 확인한 계약

2026-12-27 기준으로 한국투자증권의 다음 공개 원문과 코드 필드를 대조했다.

- [국내 시총 순위](https://github.com/koreainvestment/open-trading-api/blob/main/examples_llm/domestic_stock/market_cap/market_cap.py)의 J는 KRX다. [국내 일봉](https://github.com/koreainvestment/open-trading-api/blob/main/examples_llm/domestic_stock/inquire_daily_itemchartprice/inquire_daily_itemchartprice.py)은 UN 통합, 가격 구분 0이 수정주가다. [해외 일봉 요청](https://github.com/koreainvestment/open-trading-api/blob/main/legacy/Sample01/kis_ovrseastk.py)과 [백테스트 원천](https://github.com/koreainvestment/open-trading-api/blob/main/backtester/kis_backtest/providers/kis/data.py)에서 MODP 1을 확인했다. 공급자 문서의 요청 구분만 설명하며 개별 종목의 과거 기업행사 조정 내역은 검증하지 않았다.
- [국내 현재가](https://github.com/koreainvestment/open-trading-api/blob/main/examples_llm/domestic_stock/inquire_price/chk_inquire_price.py)의 주식 기준가와 [해외 현재가](https://github.com/koreainvestment/open-trading-api/blob/main/examples_llm/overseas_stock/price/chk_price.py)의 전일 종가를 `previousBase`로 제공한다. `baseSource`는 제공값이면 REPORTED, 금액 차를 역산하면 CHANGE다. 기초 자료가 없으면 분모를 비워 둔다.
- [국내 통합 체결](https://github.com/koreainvestment/open-trading-api/blob/main/examples_llm/domestic_stock/ccnl_total/ccnl_total.py)은 47개 필드에서 종목·거래일·체결시각·장 구분 코드를 읽는다. [해외 체결](https://github.com/koreainvestment/open-trading-api/blob/main/examples_user/overseas_stock/overseas_stock_functions_ws.py)은 26개 필드에서 RSYM과 SYMB를 대조하고 LAST를 읽는다. 종전 구현은 해외에서 첫 필드를 단순 티커와 비교해 일치하지 않았고 LAST 직전인 LOW 위치를 사용했다. 별도 거래소의 체결을 국내 통합 체결로 저장하지 않는다.
- 응답의 `asOf`는 서버 수신 시각이다. 순위 응답 최상위 `asOf`만 페이지를 잇는 목록 시작 시각으로 유지하고 각 행에는 실제 페이지의 수신 시각을 넣었다. `tradingDate`·`sourceTime`·`sessionCode`는 코드가 확인된 원천 필드만 전달한다. 조회 시각, 현지 시각, 거래소나 시장을 날짜와 혼합하지 않는다.
- 개별 현재가 HTTP 응답은 추가 지연을 만들던 중간 캐시를 제거하고 서버 시세 캐시를 주문과 함께 쓴다. `quoteCache`가 DIRECT면 직접 수신, MEMORY면 서버 메모리, SHARED면 공유 시세, FEATURED면 대표 종목 묶음, RANKING이면 순위 목록이다. 화면에서 기기 저장본을 표시할 때는 기기 표시가 우선한다. 저장 시각이 오래된 묶음이 새로운 개별 시세를 덮어쓰지 않도록 하고, 실패한 현재가 요청으로 옛 가격의 시각을 갱신하지 않는다.
- 비교 페이지의 쿼리는 유효한 최대 3개 식별자, 5·20·60 거래일, 고정 출처 `from=watchlist`만 보존한다. 공유 링크는 종목과 기간만 보낸다. 관심으로 돌아가는 링크는 단 하나의 `#favorite-board-title`만 사용한다.

## 출시 전 서버 검토 기준

같은 종목의 상세·비교·주문 조회에서 이전 응답을 새 가격으로 오인하지 않도록 단일 시세의 HTTP 저장을 막는다. 같은 거래소에서 원천 시각이 빠져 있어도 거래일을 먼저 대조한다. 원천 거래일이 같으면 양쪽 시각이 확인될 때만 시각을 대조하고 같은 시각의 원천 정정은 유지한다.

국내 일봉의 조회 종료일은 완료된 날만 요청하는 기존 정책에 따라 한국 시간 기준 어제까지로 정한다. 자정에 이전 날짜 범위의 메모리·공유·HTTP 응답이 재사용되지 않아야 한다. 자정을 걸친 요청과 공급자 실패도 확인한다. 미국 일봉의 현지 최신 거래일 요청과 인증·주문 계약은 바꾸지 않는다. 격리된 가짜 응답과 고정 시계를 사용해 변경 전후에 같은 단위·API 검사를 실행한다.

### 서버 재검토 결과

- 단일 `GET /api/trading/quote`의 성공·종목 미확인·시세 지연 응답에 `Cache-Control: no-store`를 적용했다. 최초 변경은 복수 `/quotes`에만 적용돼 단일 응답에는 이전 가격을 최대 30초 동안 재사용할 수 있는 설정이 남아 있었다. 주문과 공유하는 서버의 5초 조회 경로는 유지한다.
- 같은 거래소의 수신 가격은 양쪽 거래일이 있으면 날짜부터 비교한다. 한쪽 또는 양쪽 원천 시각이 빠진 채 전일 응답이 늦게 도착해도 이미 받은 다음 날 가격을 덮지 않는다. 거래일 자체가 없는 응답의 실제 거래일은 추정하지 않는다.
- 국내 일봉은 메모리 조회에서 날짜 범위를 검사하고 공유 캐시 키에 한국 시간 기준 전날 날짜를 포함한다. 자정을 넘겨 응답이 온 요청은 새 범위로 한 번 다시 읽는다. 국내 HTTP 캐시는 다음 자정까지 남은 초와 1시간 중 더 짧은 시간으로 만료하며, 만료 후 재검증을 요구한다. 장이 끝났어도 당일 종가는 다음 날부터 요청 범위에 포함된다. 휴장일의 종가는 만들지 않는다.
- `backend`에서 `python -m pytest -q -p no:cacheprovider --tb=short unit_tests/test_quote_basis.py unit_tests/test_market_history_loading.py unit_tests/test_kis_market.py`를 실행했다. 수정 전 44건 통과·6건 실패, 수정 후 50건 통과다. FastAPI의 ASGI 요청과 HTTPX 모의 전송으로 단일 시세의 오류·복구, 자정 20초 전 캐시 수명, 자정 전후의 동시 요청, 두 번째 서버의 공유 캐시 조회와 한국 시간 오전 8시 30분 종료일을 확인했다. 변경한 파이썬 6개 파일의 Ruff 검사도 통과했다. 이번 서버 재검사는 실제 KIS·Redis·CDN·운영 DB에 접속하지 않았다.

## 검증 기록과 재현 방법

2026-12-27의 구현 전후 같은 환경에서 테스트했다. 실제 KIS 시세 수신은 공개 웹에서 확인한 변경 전 응답에 한정했다. 아래 오류·가격·여정 검사는 로컬 합성 응답을 사용했다.

- 백엔드 `test_kis_market`, `test_market_browse`, `test_market_rankings`, `test_market_history_loading`, `test_comparison_period` 74건이 변경 전후 모두 통과했다. 이후 `test_quote_basis` 8건과 `test_bootstrap_quote_summary` 2건을 포함해 84건 통과했다. 하나의 스트림 묶음에 두 체결이 같은 서버 시각으로 들어오는 검사가 처음 실패했다. 같은 시각이라도 직접 수신한 갱신은 허용하고, 더 이른 원천 시각과 공유 캐시 되감기는 차단한 뒤 재검증했다.
- 프런트 `verify-comparison.cjs`, `verify-comparison-recovery.cjs`, `verify-market-responses.cjs`, `verify-ranking-comparison.cjs`는 변경 전후 실행했다. 조회 실패·복구, 불일치 종목 차단, 잘못된 날짜, 계정 전환, 메모를 제외한 링크, 이전 시세 병합 방지, 선택일과 전체 수익률을 검증한다. 날짜를 이동해도 첫날 대비 전체 기간 수익률은 유지한다. 국내 장 구분 코드 0은 [한국투자증권 시간 구분 설명](https://github.com/koreainvestment/open-trading-api/blob/main/legacy/Sample01/kis_domstk_ws.py)을 참고했다. 해석 근거가 없는 코드는 그대로 표시한다.
- 브라우저는 `frontend`에서 `STOCKPILOT_VERIFY_URL`에 127.0.0.1의 격리 프리뷰 주소, `STOCKPILOT_VERIFY_OUTPUT`에 로컬 저장 폴더, `STOCKPILOT_PLAYWRIGHT`에 Playwright 경로를 지정한다. 변경 전은 `node scripts/verify-price-basis.mjs --baseline`, 변경 후는 `node scripts/verify-price-basis.mjs`를 실행한다. 외부 요청·주문은 차단하고 합성 읽기 응답으로만 동작한다. 기준선 모드는 차이를 기록하기 위한 모드로 종료 상태만으로 합격을 판정하지 않는다.
- Playwright Chromium 첫 격리 빌드에서 두 테마의 320·360·390·430·768·1024·1366·1440px와 720×450 재배치 검사를 합해 18개 조건을 확인했다. 720×450은 1440×900을 200% 확대했을 때의 CSS 너비·높이 기준이며 브라우저 자체 배율 변경과 구분한다. 390px에서 결과 표 첫 행 위치가 위에서 2,479px에서 308px로, 1440px에서는 1,794px에서 335px로 이동했다. PC 현재가 행의 20px 오차는 0px가 됐다. 캡처와 수치는 로컬 `before/quote`, `after/quote`의 테마별 PNG, `quotes.json`에 기록한다.
- 관심에서 전달하는 3종목·3개월 URL을 직접 열어 기간 변경·뒤로가기·새로고침을 확인했다. 변경 전 이중 해시가 있는 URL을 직접 열면 주소가 정리되지 않았다. 최초 클릭만으로 항상 발생한다는 증거는 없다. 변경 후에는 URL 정규화, 관심 복귀 실제 클릭, 종목·기간·앵커 보존과 비교 재진입을 확인했다. 한 종목의 조회 실패 후 해당 종목의 가격·종가 두 건만 다시 읽고 지연 후 복구했다.
- 첫 빌드 검토 후 상세 차트에도 기간 분모와 마지막 종가를 추가했고, 비교에서는 상세 차트와 같은 일봉 식별자 검증을 쓰도록 강화했다. 작업 브라우저의 테스트 시간은 동시 실행 부하에 따라 달라져 성능 개선을 단정하지 않는다. 이 문서의 격리 기록만으로 최종 빌드·운영 반영·휴장일 원천 거래시각·실제 스트림 재연결을 확인한 것으로 보지 않는다.
