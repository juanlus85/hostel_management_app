import type { LoyverseDashboardReceipt } from "./provisionalExternalCash";

export function isValidStoreBusinessDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T12:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

/** Desplaza días de calendario, sin depender de la zona horaria ni del DST. */
export function shiftStoreBusinessDate(date: string, delta: number): string {
  if (!isValidStoreBusinessDate(date) || !Number.isInteger(delta)) {
    throw new RangeError("Fecha de tienda o desplazamiento no válido");
  }
  const shifted = new Date(`${date}T12:00:00.000Z`);
  shifted.setUTCDate(shifted.getUTCDate() + delta);
  if (!Number.isFinite(shifted.getTime())) throw new RangeError("Fecha fuera de rango");
  const result = shifted.toISOString().slice(0, 10);
  if (!isValidStoreBusinessDate(result)) throw new RangeError("Fecha fuera de rango");
  return result;
}

const madridHour = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Madrid",
  hour: "2-digit",
  hourCycle: "h23",
});

function roundMoney(value: number): number {
  return Math.sign(value) * Math.round((Math.abs(value) + Number.EPSILON) * 100) / 100;
}

export function buildStoreDailyStats(receipts: LoyverseDashboardReceipt[]) {
  const hourlySales = Array.from({ length: 24 }, (_, index) => ({
    hour: `${String((index + 7) % 24).padStart(2, "0")}:00`,
    total: 0,
    receiptCount: 0,
  }));
  let total = 0;
  let unitsSold = 0;
  for (const receipt of receipts) {
    total += receipt.total;
    for (const line of receipt.lines) unitsSold += line.quantity;
    const createdAt = receipt.createdAt ? new Date(receipt.createdAt) : null;
    if (!createdAt || !Number.isFinite(createdAt.getTime())) continue;
    const hour = Number(madridHour.format(createdAt));
    const bucket = hourlySales[(hour + 17) % 24];
    bucket.total += receipt.total;
    bucket.receiptCount += 1;
  }
  return {
    total: roundMoney(total),
    receiptCount: receipts.length,
    averageTicket: receipts.length ? roundMoney(total / receipts.length) : 0,
    unitsSold,
    hourlySales: hourlySales.map(bucket => ({ ...bucket, total: roundMoney(bucket.total) })),
  };
}
