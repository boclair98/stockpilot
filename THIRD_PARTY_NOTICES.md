# StockPilot 웹 글꼴·차트의 오픈소스 안내

StockPilot 웹의 선택적 확대 차트에 다음 라이브러리를 사용합니다. 기존 의존성의 각 라이선스는 해당 패키지의 고지를 따릅니다. 타사 증권 서비스의 화면·브랜드·독점 폰트·시세 데이터를 복사하지 않습니다.

| 라이브러리 | 버전 | 라이선스 | 원문 / 배포 고지 |
| --- | --- | --- | --- |
| [TradingView Lightweight Charts™](https://github.com/tradingview/lightweight-charts) | 5.2.1 | Apache-2.0 | [NOTICE와 LICENSE](frontend/public/licenses/lightweight-charts.txt) |
| [fancy-canvas](https://github.com/tradingview/fancy-canvas) | 2.1.0 | MIT | [저작권·허가문](frontend/public/licenses/fancy-canvas.txt) |
| [Pretendard Variable](https://github.com/orioncactus/pretendard) | 기존 로컬 WOFF2 | SIL Open Font License 1.1 | [저작권·허가문](frontend/public/licenses/pretendard.txt) |

Copyright (c) 2025 TradingView, Inc. https://www.tradingview.com/

확대 차트는 TradingView 고지 로고와 `Charts by TradingView` 링크를 유지합니다. StockPilot의 기존 서버가 제공한 일별 시세를 표시하며 TradingView 시세나 위젯 서비스를 사용하는 것은 아닙니다. 라이브러리는 확대 화면을 열 때 지연 로드합니다. 기본 SVG 차트와 데이터 표는 별도로 유지합니다.

디자인 연구는 SEED의 공개 색상 역할 문서와 Lightweight Charts의 공식 예제를 참고했습니다. 2026년 12월 6일에는 TossInvest 비로그인 PC 홈과 모바일 접속 안내를 Chrome에서 확인했습니다. 공통 정보 위계만 참고했으며, 로그인된 토스증권 제품이나 네이티브 거래 UI는 확인하지 않았습니다. 토스의 전용 서체·사진·로고를 배포하지 않습니다.
