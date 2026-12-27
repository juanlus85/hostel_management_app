import { isValidStoreBusinessDate, shiftStoreBusinessDate } from "./storeDailyStats";

export type StoreSalesPeriod = "day" | "week" | "month" | "year";

export function storeSalesPeriodRange(date: string, period: StoreSalesPeriod) {
  if (!isValidStoreBusinessDate(date)) throw new RangeError("Fecha no válida");
  const day = new Date(`${date}T12:00:00Z`);
  if (period === "day") return { fromDate: date, toDate: date };
  if (period === "week") {
    const fromDate = shiftStoreBusinessDate(date, -((day.getUTCDay() + 6) % 7));
    return { fromDate, toDate: shiftStoreBusinessDate(fromDate, 6) };
  }
  if (period === "month") {
    const last = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0, 12));
    return { fromDate: `${date.slice(0, 7)}-01`, toDate: last.toISOString().slice(0, 10) };
  }
  return { fromDate: `${date.slice(0, 4)}-01-01`, toDate: `${date.slice(0, 4)}-12-31` };
}

export function moveStoreSalesPeriod(date: string, period: StoreSalesPeriod, direction: -1 | 1) {
  if (period === "day" || period === "week") {
    return shiftStoreBusinessDate(date, direction * (period === "week" ? 7 : 1));
  }
  if (!isValidStoreBusinessDate(date)) throw new RangeError("Fecha no válida");
  const day = new Date(`${date}T12:00:00Z`);
  day.setUTCDate(1);
  if (period === "month") day.setUTCMonth(day.getUTCMonth() + direction);
  else day.setUTCFullYear(day.getUTCFullYear() + direction);
  return day.toISOString().slice(0, 10);
}

export function storeSalesImportBlocks(fromDate: string, toDate: string) {
  if (!isValidStoreBusinessDate(fromDate) || !isValidStoreBusinessDate(toDate) || fromDate > toDate) {
    throw new RangeError("Periodo no válido");
  }
  const blocks: Array<{ fromDate: string; toDate: string }> = [];
  for (let start = fromDate; start <= toDate; start = shiftStoreBusinessDate(start, 7)) {
    if (blocks.length >= 53) throw new RangeError("El periodo supera un año");
    const end = shiftStoreBusinessDate(start, 6);
    blocks.push({ fromDate: start, toDate: end < toDate ? end : toDate });
  }
  return blocks;
}
