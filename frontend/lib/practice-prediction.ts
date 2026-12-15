export type Direction = "up" | "flat" | "down";

export function directionOf(close: number, nextClose: number): Direction | null {
  if (!Number.isFinite(close) || close <= 0 || !Number.isFinite(nextClose) || nextClose <= 0) {
    return null;
  }
  if (nextClose === close) return "flat";
  return nextClose > close ? "up" : "down";
}

export function summarizePredictions<T extends {
  close: number;
  nextClose: number;
  prediction: Direction | null;
}>(records: readonly T[]) {
  let correct = 0;
  let incorrect = 0;
  let skipped = 0;
  let invalid = 0;

  for (const { close, nextClose, prediction } of records) {
    if (prediction === null) {
      skipped++;
      continue;
    }
    const actual = directionOf(close, nextClose);
    if (actual === null) invalid++;
    else if (prediction === actual) correct++;
    else incorrect++;
  }

  const attempted = correct + incorrect;
  const accuracy = attempted === 0 ? null : Math.round((correct * 100) / attempted);
  return { correct, incorrect, skipped, invalid, attempted, accuracy };
}
