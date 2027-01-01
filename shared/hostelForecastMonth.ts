import { madridDateParts } from "./provisionalExternalCash";

export function isFutureHostelForecastMonth(
  year: number,
  month: number,
  now: Date = new Date(),
): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return false;
  }
  const { date } = madridDateParts(now);
  const currentYear = Number(date.slice(0, 4));
  const currentMonth = Number(date.slice(5, 7));
  return year === currentYear && month > currentMonth;
}

export function hostelForecastReferenceDate(
  year: number,
  month: number,
  now: Date = new Date(),
): Date {
  if (!isFutureHostelForecastMonth(year, month, now)) {
    throw new Error(
      "El mes de previsión debe ser un mes futuro del año actual en horario de Madrid.",
    );
  }
  const monthText = String(month).padStart(2, "0");
  return new Date(`${year}-${monthText}-01T12:00:00Z`);
}
