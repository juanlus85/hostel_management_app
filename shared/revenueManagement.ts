import { madridDateParts } from "./provisionalExternalCash";

export type RevenueGroupBy = "day" | "week" | "month" | "year";
export type RevenuePhase = "past" | "current" | "future" | "mixed";
export type RevenueInput = { fromDate: string; toDate: string; groupBy: RevenueGroupBy; excludeSharedRoom42?: boolean };
export type RevenueDailyRow = { date: string; roomRevenue: number | null; roomsSold: number | null; roomsAvailable: number | null };
export type RevenueMetrics = {
  roomRevenue: number | null;
  roomsSold: number | null;
  roomsAvailable: number | null;
  adr: number | null;
  revpar: number | null;
  occupancy: number | null;
};
export type RevenueTrendRow = RevenueMetrics & { period: string; startDate: string; endDate: string; phase: RevenuePhase; coveredDays: number; expectedDays: number };
export type RevenueBreakdownRow = RevenueMetrics & { id: string; name: string; roomTypeName?: string | null; assumedAssignment?: boolean };
export type RevenueReport = {
  fromDate: string; toDate: string; groupBy: RevenueGroupBy; asOfDate: string; updatedAt: string;
  source: "Cloudbeds"; basis: "room_revenue_excluding_taxes_fees";
  excludeSharedRoom42?: boolean;
  totals: RevenueMetrics; trend: RevenueTrendRow[];
  byRoomType: RevenueBreakdownRow[]; byRoom: RevenueBreakdownRow[];
  coverage: { expectedDays: number; coveredDays: number; missingDays: string[]; futureDays: number };
  warnings: string[];
};

export function isRevenueDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export function addRevenueDays(value: string, count: number): string {
  if (!isRevenueDate(value) || !Number.isInteger(count)) throw new Error("Fecha no válida.");
  const date = new Date(`${value}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}
export function validateRevenueInput(input: RevenueInput): RevenueInput {
  if (!isRevenueDate(input.fromDate) || !isRevenueDate(input.toDate)) throw new Error("Introduce fechas válidas.");
  if (input.fromDate > input.toDate) throw new Error("La fecha inicial debe ser anterior o igual a la final.");
  const days = (Date.parse(`${input.toDate}T12:00:00Z`) - Date.parse(`${input.fromDate}T12:00:00Z`)) / 86_400_000 + 1;
  if (days > 1096) throw new Error("Selecciona un periodo de hasta tres años (1096 días).");
  if (!["day", "week", "month", "year"].includes(input.groupBy)) throw new Error("Agrupación no válida.");
  if (input.excludeSharedRoom42 !== undefined && typeof input.excludeSharedRoom42 !== "boolean") throw new Error("El filtro de la habitación compartida no es válido.");
  return input;
}
export function revenueDates(fromDate: string, toDate: string): string[] {
  validateRevenueInput({ fromDate, toDate, groupBy: "day" });
  const result: string[] = [];
  for (let date = fromDate; date <= toDate; date = addRevenueDays(date, 1)) result.push(date);
  return result;
}
export function currentRevenueMonth(now: Date = new Date()): RevenueInput {
  const { date } = madridDateParts(now);
  const year = Number(date.slice(0, 4)), month = Number(date.slice(5, 7));
  return { fromDate: `${date.slice(0, 7)}-01`, toDate: new Date(Date.UTC(year, month, 0, 12)).toISOString().slice(0, 10), groupBy: "day" };
}
export function revenueMetrics(roomRevenue: number | null, roomsSold: number | null, roomsAvailable: number | null): RevenueMetrics {
  for (const value of [roomRevenue, roomsSold, roomsAvailable]) {
    if (value !== null && !Number.isFinite(value)) throw new Error("Cloudbeds devolvió un indicador no numérico.");
  }
  for (const value of [roomsSold, roomsAvailable]) {
    if (value !== null && (value < 0 || !Number.isSafeInteger(value))) throw new Error("Cloudbeds devolvió noches no válidas.");
  }
  const revenue = roomRevenue === null ? null : Math.round(roomRevenue * 100) / 100;
  return {
    roomRevenue: revenue, roomsSold, roomsAvailable,
    adr: revenue !== null && roomsSold !== null && roomsSold > 0 ? revenue / roomsSold : null,
    revpar: revenue !== null && roomsAvailable !== null && roomsAvailable > 0 ? revenue / roomsAvailable : null,
    occupancy: roomsSold !== null && roomsAvailable !== null && roomsAvailable > 0 ? roomsSold / roomsAvailable * 100 : null,
  };
}
function sumRows(rows: RevenueDailyRow[], expectedDays: number): RevenueMetrics {
  const sum = (key: "roomRevenue" | "roomsSold" | "roomsAvailable"): number | null => {
    if (rows.length !== expectedDays || rows.some(row => row[key] === null)) return null;
    if (key === "roomRevenue") return rows.reduce((total, row) => total + Math.round(row.roomRevenue! * 100), 0) / 100;
    return rows.reduce((total, row) => total + row[key]!, 0);
  };
  return revenueMetrics(sum("roomRevenue"), sum("roomsSold"), sum("roomsAvailable"));
}
function periodKey(date: string, groupBy: RevenueGroupBy): string {
  if (groupBy === "day") return date;
  if (groupBy === "month") return date.slice(0, 7);
  if (groupBy === "year") return date.slice(0, 4);
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  return addRevenueDays(date, -((weekday + 6) % 7));
}
export function revenuePhase(startDate: string, endDate: string, asOfDate: string): RevenuePhase {
  if (endDate < asOfDate) return "past";
  if (startDate > asOfDate) return "future";
  if (startDate === asOfDate && endDate === asOfDate) return "current";
  return "mixed";
}
export function buildRevenueReport(input: RevenueInput, daily: RevenueDailyRow[], options: {
  now?: Date; byRoomType?: RevenueBreakdownRow[]; byRoom?: RevenueBreakdownRow[]; warnings?: string[];
} = {}): RevenueReport {
  validateRevenueInput(input);
  const now = options.now ?? new Date(), asOfDate = madridDateParts(now).date;
  const dates = revenueDates(input.fromDate, input.toDate), rows = new Map<string, RevenueDailyRow>();
  for (const row of daily) {
    if (!isRevenueDate(row.date) || row.date < input.fromDate || row.date > input.toDate) throw new Error("Cloudbeds devolvió una fecha fuera del periodo solicitado.");
    if (rows.has(row.date)) throw new Error("Cloudbeds devolvió días duplicados.");
    revenueMetrics(row.roomRevenue, row.roomsSold, row.roomsAvailable);
    rows.set(row.date, row);
  }
  const groups = new Map<string, string[]>();
  for (const date of dates) {
    const key = periodKey(date, input.groupBy);
    const list = groups.get(key) ?? [];
    list.push(date); groups.set(key, list);
  }
  const trend: RevenueTrendRow[] = Array.from(groups.entries()).map(([period, groupDates]) => {
    const values = groupDates.flatMap(date => rows.has(date) ? [rows.get(date)!] : []);
    return { period, startDate: groupDates[0], endDate: groupDates[groupDates.length - 1],
      phase: revenuePhase(groupDates[0], groupDates[groupDates.length - 1], asOfDate),
      coveredDays: values.length, expectedDays: groupDates.length, ...sumRows(values, groupDates.length) };
  });
  const missingDays = dates.filter(date => !rows.has(date));
  const warnings = [...(options.warnings ?? [])];
  if (missingDays.length) warnings.unshift(`Cobertura incompleta: faltan ${missingDays.length} días. Los agregados incompletos no se presentan como cero.`);
  if (daily.some(row => row.roomsAvailable === null)) warnings.push("Cloudbeds no facilitó la capacidad de algunas fechas; su ocupación y RevPAR no están disponibles.");
  return { ...input, asOfDate, updatedAt: now.toISOString(), source: "Cloudbeds", basis: "room_revenue_excluding_taxes_fees",
    totals: sumRows(daily, dates.length), trend, byRoomType: options.byRoomType ?? [], byRoom: options.byRoom ?? [],
    coverage: { expectedDays: dates.length, coveredDays: rows.size, missingDays, futureDays: dates.filter(date => date > asOfDate).length }, warnings };
}
