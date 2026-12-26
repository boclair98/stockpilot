// Regular hours only. A schedule is not an exchange feed or an order permission.
// https://www.nyse.com/markets/hours-calendars
// https://kind.krx.co.kr/external/2026/12/17/000119/20261216003059/99303.htm
const calendars = {
  US: new Set([
    "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
    "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
  ]),
  KR: new Set(["2026-12-25", "2026-12-31", "2027-01-01"]),
};
const earlyClose = new Set(["2026-11-27", "2026-12-24", "2027-11-26"]);
function localClock(timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", {timeZone, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23"});
}
const clocks = { KR: localClock("Asia/Seoul"), US: localClock("America/New_York") };
export function marketHoursLabel(market: "KR" | "US", now: Date | null) {
  if (!now) return "장 시간 확인 중";
  const parts = Object.fromEntries(clocks[market].formatToParts(now).map(part => [part.type, part.value]));
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  if (["Sat", "Sun"].includes(parts.weekday)) return "주말 휴장";
  if (calendars[market].has(day)) return "휴장일";
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  const open = market === "US" ? 570 : day === "2027-01-04" ? 600 : 540;
  const close = market === "KR" ? 930 : earlyClose.has(day) ? 780 : 960;
  if (minutes < open) return "정규장 전";
  if (minutes >= close) return "정규장 시간 외";
  return "정규장 시간대";
}
