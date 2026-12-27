import { compactLoyverseHandle } from "../server/loyverseInventory";
import { loyverseReceiptDate } from "./loyverseDailyCash";
import { isValidStoreBusinessDate, shiftStoreBusinessDate } from "./storeDailyStats";

// Server-only implementation: the UI must use import type from this module.
export { isValidStoreBusinessDate, shiftStoreBusinessDate };

export type StoreSalesRow = {
  sourceStoreId: string;
  businessDate: string;
  itemId: string;
  variantId: string;
  productHandle: string;
  name: string;
  sku: string;
  quantity: number;
  amount: number;
};

export type StoreSalesDay = {
  businessDate: string;
  status: "complete" | "partial";
  receiptCount: number;
  syncedAt?: string | Date | null;
};

export type StoreSalesReportInput = {
  fromDate: string;
  toDate: string;
  groupBy: "day" | "week" | "month" | "year";
  sortBy: "amount" | "quantity";
};

type SalesTotal = { quantity: number; amount: number };
export type StoreSalesReport = {
  fromDate: string;
  toDate: string;
  totals: { quantity: number | null; amount: number | null };
  products: Array<Pick<StoreSalesRow, "productHandle" | "itemId" | "variantId" | "name" | "sku" | "quantity" | "amount"> & { key: string }>;
  trend: Array<{
    period: string;
    startDate: string;
    endDate: string;
    quantity: number | null;
    amount: number | null;
    coveredDays: number;
    expectedDays: number;
  }>;
  coverage: {
    expectedDays: number;
    completeDays: number;
    partialDays: number;
    missingDays: number;
    firstDate: string | null;
    lastDate: string | null;
    lastSyncedAt: string | null;
  };
  availableYears: number[];
};

export function storeSalesDates(fromDate: string, toDate: string): string[] {
  if (!isValidStoreBusinessDate(fromDate) || !isValidStoreBusinessDate(toDate) || fromDate > toDate) {
    throw new RangeError("El rango de fechas de ventas no es válido.");
  }
  const dates: string[] = [];
  for (let date = fromDate; ; date = shiftStoreBusinessDate(date, 1)) {
    dates.push(date);
    if (date === toDate) return dates;
  }
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Loyverse: recibo o línea no válido; no se puede archivar el bloque.");
  }
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  return typeof value === "string" || (typeof value === "number" && Number.isFinite(value))
    ? String(value).trim() : "";
}

function requiredId(value: unknown, field: string): string {
  const id = text(value);
  if (!id) throw new Error(`Loyverse: falta ${field}; no se puede archivar el bloque.`);
  return id;
}

/** Integer cents/milliunits, rounding decimal ties away from zero. */
function scaled(value: unknown, digits: number): number {
  if ((typeof value !== "number" && typeof value !== "string") ||
      (typeof value === "string" && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()))) {
    throw new Error("Loyverse: cantidad o importe ausente/no válido; no se puede archivar el bloque.");
  }
  const number = Number(value);
  if (!Number.isFinite(number)) throw new RangeError("Loyverse: cantidad o importe no finito.");
  const [coefficient, exponent = "0"] = Math.abs(number).toString().split("e");
  const integer = Math.round(Number(`${coefficient}e${Number(exponent) + digits}`));
  if (!Number.isSafeInteger(integer)) throw new RangeError("Loyverse: cantidad o importe fuera de rango.");
  return integer === 0 ? 0 : number < 0 ? -integer : integer;
}

function add(total: SalesTotal, quantity: number, amount: number): void {
  total.quantity += quantity;
  total.amount += amount;
  if (!Number.isSafeInteger(total.quantity) || !Number.isSafeInteger(total.amount)) {
    throw new RangeError("El total de ventas está fuera de rango.");
  }
}

function values(total: SalesTotal): SalesTotal {
  return { quantity: total.quantity / 1000, amount: total.amount / 100 };
}

function rowOrder(a: StoreSalesRow, b: StoreSalesRow): number {
  return a.businessDate.localeCompare(b.businessDate) || a.sourceStoreId.localeCompare(b.sourceStoreId) ||
    a.itemId.localeCompare(b.itemId) || a.variantId.localeCompare(b.variantId);
}

/** Assumes the caller fetched the entire block; any essential invalid data aborts it. */
export function buildStoreSalesDaily(
  receipts: readonly Record<string, unknown>[],
  fromDate: string,
  toDate: string,
  asOfDate: string
): { rows: StoreSalesRow[]; days: StoreSalesDay[] } {
  const dates = storeSalesDates(fromDate, toDate);
  if (!isValidStoreBusinessDate(asOfDate) || toDate > asOfDate) {
    throw new RangeError("No se pueden archivar jornadas futuras.");
  }
  if (!Array.isArray(receipts)) throw new Error("Loyverse: faltan los recibos del bloque.");
  const days = new Map<string, StoreSalesDay>(dates.map(businessDate => [businessDate, {
    businessDate, status: businessDate === asOfDate ? "partial" : "complete", receiptCount: 0,
  }]));
  const grouped = new Map<string, StoreSalesRow>();
  const seen = new Set<string>();
  for (const value of receipts) {
    const receipt = record(value);
    if (receipt.cancelled_at != null || receipt.canceled_at != null) continue;
    const businessDate = loyverseReceiptDate(receipt);
    if (!businessDate) throw new Error("Loyverse: falta una fecha de recibo válida; no se puede archivar el bloque.");
    const day = days.get(businessDate);
    if (!day) continue;
    const storeId = text(receipt.store_id);
    // IDs are global aliases; receipt numbers are scoped to their source store.
    const identities = [
      ...[receipt.id, receipt.receipt_id].map(text).filter(Boolean).map(id => `id:${id}`),
      ...[receipt.receipt_number].map(text).filter(Boolean).map(id => JSON.stringify(["number", storeId, id])),
    ];
    if (!identities.length) throw new Error("Loyverse: falta el identificador del recibo; no se puede archivar el bloque.");
    const duplicate = identities.some(id => seen.has(id));
    identities.forEach(id => seen.add(id));
    if (duplicate) continue;
    const type = text(receipt.receipt_type).toUpperCase();
    if (type !== "SALE" && type !== "REFUND") throw new Error("Loyverse: tipo de recibo no válido (SALE/REFUND).");
    if (!Array.isArray(receipt.line_items)) throw new Error("Loyverse: faltan las líneas del recibo; no se puede archivar el bloque.");
    for (const value of receipt.line_items) {
      const line = record(value);
      const sourceStoreId = requiredId(receipt.store_id, "store_id");
      const itemId = requiredId(line.item_id, "item_id");
      const variantId = requiredId(line.variant_id, "variant_id");
      const units = scaled(line.quantity, 3);
      // total_money is the final line amount: never add taxes, payments or ticket totals.
      const cents = scaled(line.total_money, 2);
      const quantity = type === "REFUND" ? -Math.abs(units) : units;
      const amount = type === "REFUND" ? -Math.abs(cents) : cents;
      const key = JSON.stringify([sourceStoreId, businessDate, itemId, variantId]);
      const name = text(line.item_name ?? line.name) || "Producto sin nombre";
      const variantName = text(line.variant_name);
      const total = grouped.get(key) ?? {
        sourceStoreId, businessDate, itemId, variantId,
        productHandle: compactLoyverseHandle(itemId, variantId),
        name: variantName && variantName.toLowerCase() !== "default" ? `${name} · ${variantName}` : name,
        sku: text(line.sku), quantity: 0, amount: 0,
      };
      add(total, quantity, amount);
      grouped.set(key, total);
    }
    day.receiptCount += 1;
  }
  return {
    rows: Array.from(grouped.values(), row => ({ ...row, ...values(row) })).sort(rowOrder),
    days: Array.from(days.values()),
  };
}

function periodFor(date: string, groupBy: StoreSalesReportInput["groupBy"]): string {
  if (groupBy === "year") return date.slice(0, 4);
  if (groupBy === "month") return date.slice(0, 7);
  if (groupBy === "week") {
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
    return shiftStoreBusinessDate(date, -((weekday + 6) % 7));
  }
  return date;
}

function syncTimestamp(day: StoreSalesDay): string | null {
  if (day.syncedAt == null) return null;
  const date = day.syncedAt instanceof Date ? day.syncedAt : new Date(day.syncedAt);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function buildStoreSalesReport(
  rows: readonly StoreSalesRow[],
  days: readonly StoreSalesDay[],
  input: StoreSalesReportInput
): StoreSalesReport {
  const dates = storeSalesDates(input.fromDate, input.toDate);
  if (!["day", "week", "month", "year"].includes(input.groupBy) || !["amount", "quantity"].includes(input.sortBy)) {
    throw new RangeError("La agrupación u orden de ventas no es válido.");
  }
  const covered = new Map<string, StoreSalesDay>();
  let lastSyncedAt: string | null = null;
  for (const day of days) {
    if (day.businessDate < input.fromDate || day.businessDate > input.toDate) continue;
    if (!isValidStoreBusinessDate(day.businessDate) || !["complete", "partial"].includes(day.status)) {
      throw new Error("Cobertura de ventas no válida.");
    }
    const previous = covered.get(day.businessDate);
    if (!previous || day.status === "complete") covered.set(day.businessDate, day);
    const timestamp = syncTimestamp(day);
    if (timestamp && (!lastSyncedAt || timestamp > lastSyncedAt)) lastSyncedAt = timestamp;
  }
  const trend = new Map<string, StoreSalesReport["trend"][number]>();
  for (const date of dates) {
    const period = periodFor(date, input.groupBy);
    const bucket = trend.get(period) ?? {
      period, startDate: date, endDate: date, quantity: 0, amount: 0, coveredDays: 0, expectedDays: 0,
    };
    bucket.endDate = date;
    bucket.expectedDays += 1;
    if (covered.has(date)) bucket.coveredDays += 1;
    trend.set(period, bucket);
  }
  const products = new Map<string, StoreSalesReport["products"][number]>();
  const totals: SalesTotal = { quantity: 0, amount: 0 };
  // Latest daily metadata wins, but neither names, SKU nor handles are identity keys.
  for (const row of [...rows].sort(rowOrder)) {
    if (!covered.has(row.businessDate)) continue;
    const key = JSON.stringify([row.itemId, row.variantId]);
    const total = products.get(key) ?? { key, productHandle: row.productHandle, itemId: row.itemId,
      variantId: row.variantId, name: row.name, sku: row.sku, quantity: 0, amount: 0 };
    total.name = row.name;
    total.sku = row.sku;
    const quantity = scaled(row.quantity, 3);
    const amount = scaled(row.amount, 2);
    add(total, quantity, amount);
    products.set(key, total);
    add(totals, quantity, amount);
    add(trend.get(periodFor(row.businessDate, input.groupBy))! as SalesTotal, quantity, amount);
  }
  const ranking = Array.from(products.values(), product => ({ ...product, ...values(product) }));
  const secondary = input.sortBy === "amount" ? "quantity" : "amount";
  ranking.sort((a, b) => b[input.sortBy] - a[input.sortBy] || b[secondary] - a[secondary] || a.key.localeCompare(b.key));
  const completeDays = Array.from(covered.values()).filter(day => day.status === "complete").length;
  const coveredDates = Array.from(covered.keys()).sort();
  return {
    fromDate: input.fromDate, toDate: input.toDate,
    totals: covered.size ? values(totals) : { quantity: null, amount: null },
    products: ranking.slice(0, 50),
    trend: Array.from(trend.values(), bucket => ({ ...bucket,
      ...(bucket.coveredDays ? values(bucket as SalesTotal) : { quantity: null, amount: null }),
    })),
    coverage: {
      expectedDays: dates.length, completeDays, partialDays: covered.size - completeDays,
      missingDays: dates.length - covered.size,
      firstDate: coveredDates[0] ?? null, lastDate: coveredDates.at(-1) ?? null, lastSyncedAt,
    },
    // The backend supplies the global archive years, not only this selected range.
    availableYears: [],
  };
}

function csvCell(value: string, protectFormula = true): string {
  const safe = protectFormula && /^[\s\u0000-\u001f]*[=+\-@]/.test(value) ? `'${value}` : value;
  return /[;"\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function buildStoreSalesCsv(rows: readonly StoreSalesRow[]): string {
  const header = "Fecha;Tienda de origen;ID artículo;ID variante;Handle producto;Nombre;SKU;Unidades;Importe";
  const lines = [...rows].sort(rowOrder).map(row => [
    ...[row.businessDate, row.sourceStoreId, row.itemId, row.variantId, row.productHandle, row.name, row.sku].map(value => csvCell(value)),
    csvCell((scaled(row.quantity, 3) / 1000).toFixed(3).replace(".", ","), false),
    csvCell((scaled(row.amount, 2) / 100).toFixed(2).replace(".", ","), false),
  ].join(";"));
  return `\uFEFF${[header, ...lines].join("\r\n")}\r\n`;
}
