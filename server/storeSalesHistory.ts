import { TRPCError } from "@trpc/server";
import { and, eq, inArray, sql } from "drizzle-orm";
import { storeProductSalesDaily, storeSalesSyncDays } from "../drizzle/schema";
import { loyverseOperationalDate } from "../shared/loyverseDailyCash";
import {
  buildStoreSalesCsv,
  buildStoreSalesDaily,
  buildStoreSalesReport,
  type StoreSalesDay,
  type StoreSalesReportInput,
  type StoreSalesRow,
} from "../shared/storeSalesHistory";
import { getDb } from "./db";
import { fetchLoyverseReceipts, getLoyverseOperationalWindow } from "./loyverseReceipts";

type DateRange = { fromDate: string; toDate: string };
const MIGRATION_PATH = "drizzle/migrations/store_sales_history.sql";
const DAY_MS = 86_400_000;

function badRequest(message: string): never {
  throw new TRPCError({ code: "BAD_REQUEST", message });
}

function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function dateRange(input: DateRange, limit: number, now: Date) {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) badRequest("La fecha actual no es válida.");
  if (!input || !validDate(input.fromDate) || !validDate(input.toDate)) {
    badRequest("Indica fechas reales con formato YYYY-MM-DD.");
  }
  if (input.fromDate > input.toDate) badRequest("La fecha inicial debe ser anterior o igual a la final.");
  const asOfDate = loyverseOperationalDate(now.toISOString());
  if (input.fromDate > asOfDate) badRequest("No se pueden consultar ni sincronizar jornadas futuras.");
  const toDate = input.toDate > asOfDate ? asOfDate : input.toDate;
  const count = Math.round((Date.parse(toDate) - Date.parse(input.fromDate)) / DAY_MS) + 1;
  if (count > limit) badRequest(`El rango admite como máximo ${limit} jornadas. Divide la importación en bloques de hasta siete días.`);
  const dates = Array.from({ length: count }, (_, index) =>
    new Date(Date.parse(input.fromDate) + index * DAY_MS).toISOString().slice(0, 10));
  return { fromDate: input.fromDate, toDate, asOfDate, dates };
}

function errorDetails(error: unknown) {
  const seen = new Set<unknown>();
  let current = error;
  const details: string[] = [];
  for (let depth = 0; depth < 8 && current && !seen.has(current); depth++) {
    seen.add(current);
    if (typeof current === "string") { details.push(current); break; }
    if (typeof current !== "object") break;
    const record = current as Record<string, unknown>;
    for (const key of ["code", "errno", "status", "statusCode", "message", "sqlMessage"]) {
      if (record[key] !== undefined) details.push(String(record[key]));
    }
    current = record.cause;
  }
  return details.join(" ");
}

function translateError(error: unknown): never {
  if (error instanceof TRPCError) throw error;
  const details = errorDetails(error);
  if (/ER_NO_SUCH_TABLE|\b1146\b|(?:table.*(?:doesn't exist|does not exist|not found))|no such table/i.test(details)) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `El archivo de ventas todavía no está instalado. Ejecuta el SQL pendiente ${MIGRATION_PATH} en el servidor; los datos existentes no se modifican.`,
      cause: error,
    });
  }
  if (/PAYMENT[_ ]REQUIRED|\b402\b|Unlimited Sales History|(?:31|thirty.one)[ -]?d[ií]as|older than 31 days/i.test(details)) {
    throw new TRPCError({
      code: "PAYMENT_REQUIRED",
      message: "Loyverse limita esta cuenta a los últimos 31 días y solicita Unlimited Sales History para tickets anteriores. No se ha contratado ningún plan ni borrado el archivo local: puedes seguir consultando y exportando lo ya guardado.",
      cause: error,
    });
  }
  throw new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: "No se pudo completar la operación del archivo de ventas. Si era una importación, el bloque no se ha guardado y el histórico local permanece intacto.",
    cause: error,
  });
}

async function database() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "La base de datos no está disponible; no se puede consultar ni guardar el archivo de ventas." });
  return db;
}

function resultRows<T>(result: unknown): T[] {
  if (!Array.isArray(result)) return [];
  return (Array.isArray(result[0]) ? result[0] : result) as T[];
}

function timestamp(value: unknown): string | null {
  if (value == null || value === "") return null;
  const date = value instanceof Date ? value : new Date(
    typeof value === "string" && !/(?:Z|[+-]\d\d:\d\d)$/.test(value)
      ? `${value.replace(" ", "T")}Z` : String(value));
  if (!Number.isFinite(date.getTime())) throw new Error("Fecha de sincronización inválida en el archivo.");
  return date.toISOString();
}

function validateSnapshot(rows: StoreSalesRow[], days: StoreSalesDay[], dates: string[], asOfDate: string) {
  const allowed = new Set(dates);
  const covered = new Set<string>();
  const invalid = () => { throw new Error("La lectura de ventas no contiene un bloque diario completo y válido."); };
  for (const day of days) {
    if (!allowed.has(day.businessDate) || covered.has(day.businessDate) ||
        day.status !== (day.businessDate === asOfDate ? "partial" : "complete") ||
        !Number.isInteger(day.receiptCount) || day.receiptCount < 0 || day.receiptCount > 2_147_483_647) invalid();
    covered.add(day.businessDate);
  }
  if (covered.size !== dates.length) invalid();
  const keys = new Set<string>();
  for (const row of rows) {
    if (!allowed.has(row.businessDate)) invalid();
    for (const [value, length, required] of [
      [row.sourceStoreId, 36, true], [row.itemId, 36, true], [row.variantId, 36, false],
      [row.productHandle, 100, true], [row.name, 255, false], [row.sku, 255, false],
    ] as const) {
      if (typeof value !== "string" || value.length > length || (required && !value.trim())) invalid();
    }
    for (const [value, scale] of [[row.quantity, 3], [row.amount, 2]] as const) {
      if (typeof value !== "number" || !Number.isFinite(value) || !Number.isSafeInteger(Math.round(value * 10 ** scale)) ||
          Math.abs(value) >= 10 ** (16 - scale)) invalid();
    }
    const key = JSON.stringify([row.sourceStoreId, row.businessDate, row.itemId, row.variantId]);
    if (keys.has(key)) invalid();
    keys.add(key);
  }
}

/** Persiste un bloque completo; la hora indica el corte del snapshot, no el final de la petición. */
export async function syncStoreSalesHistory(input: DateRange, now = new Date()) {
  const range = dateRange(input, 7, now);
  const snapshotAt = new Date(now.getTime());
  const token = process.env.LOYVERSE_ACCESS_TOKEN?.trim();
  if (!token) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Configura LOYVERSE_ACCESS_TOKEN de la cuenta Tienda antes de sincronizar." });
  try {
    const db = await database();
    // Comprueba ambas tablas antes de consultar una API de pago; nunca crea tablas implícitamente.
    await db.execute(sql`SELECT 1 FROM ${storeProductSalesDaily} LIMIT 0`);
    await db.execute(sql`SELECT 1 FROM ${storeSalesSyncDays} LIMIT 0`);
    const { start } = getLoyverseOperationalWindow(range.fromDate);
    const { end } = getLoyverseOperationalWindow(range.toDate);
    const cutoff = new Date(Math.min(Date.parse(end), snapshotAt.getTime())).toISOString();
    const receipts = await fetchLoyverseReceipts(token, start, cutoff, { requireComplete: true });
    const { rows, days } = buildStoreSalesDaily(receipts, range.fromDate, range.toDate, range.asOfDate);
    validateSnapshot(rows, days, range.dates, range.asOfDate);
    const imported = await db.transaction(async tx => {
      const stored = new Map<string, { status: string; syncedAt: unknown }>();
      // INSERT crea el cerrojo también para fechas nunca importadas. Orden único para todos los procesos.
      for (const date of range.dates) {
        await tx.execute(sql`INSERT INTO ${storeSalesSyncDays} (\`date\`, \`status\`, \`receiptCount\`, \`syncedAt\`)
          VALUES (${date}, 'partial', 0, NULL) ON DUPLICATE KEY UPDATE \`date\` = \`date\``);
        const [existing] = resultRows<{ status: string; syncedAt: unknown }>(await tx.execute(
          sql`SELECT \`status\`, \`syncedAt\` FROM ${storeSalesSyncDays} WHERE \`date\` = ${date} FOR UPDATE`));
        if (!existing) throw new Error("No se pudo bloquear la jornada de ventas.");
        stored.set(date, existing);
      }
      const acceptedDays = days.filter(day => {
        const existing = stored.get(day.businessDate)!;
        const previousAt = timestamp(existing.syncedAt);
        if (existing.status === "complete" && day.status !== "complete") return false;
        return previousAt == null || Date.parse(previousAt) <= snapshotAt.getTime();
      });
      const acceptedDates = acceptedDays.map(day => day.businessDate);
      const accepted = new Set(acceptedDates);
      const acceptedRows = rows.filter(row => accepted.has(row.businessDate));
      if (acceptedDates.length) {
        await tx.delete(storeProductSalesDaily).where(inArray(storeProductSalesDaily.date, acceptedDates));
        // Batches acotados evitan una sentencia gigante sin recortar productos del archivo.
        for (let index = 0; index < acceptedRows.length; index += 500) {
          await tx.insert(storeProductSalesDaily).values(acceptedRows.slice(index, index + 500).map(row => ({
            sourceStoreId: row.sourceStoreId, date: row.businessDate, itemId: row.itemId, variantId: row.variantId,
            productHandle: row.productHandle, name: row.name, sku: row.sku,
            quantity: row.quantity.toFixed(3), amount: row.amount.toFixed(2),
          })));
        }
        for (const day of acceptedDays) {
          await tx.update(storeSalesSyncDays).set({ status: day.status, receiptCount: day.receiptCount, syncedAt: snapshotAt })
            .where(eq(storeSalesSyncDays.date, day.businessDate));
        }
      }
      return { daysImported: acceptedDays.length, productsImported: acceptedRows.length };
    });
    return { fromDate: range.fromDate, toDate: range.toDate, ...imported, completedAt: snapshotAt.toISOString() };
  } catch (error) { return translateError(error); }
}

async function readArchive(range: ReturnType<typeof dateRange>, includeMetadata: boolean) {
  const db = await database();
  // Las tres consultas comparten snapshot: no mezclan filas anteriores con cobertura recién reemplazada.
  return db.transaction(async tx => {
    const persistedRows = await tx.select().from(storeProductSalesDaily).where(and(
      sql`${storeProductSalesDaily.date} >= ${range.fromDate}`, sql`${storeProductSalesDaily.date} <= ${range.toDate}`));
    const persistedDays = await tx.select().from(storeSalesSyncDays).where(and(
      sql`${storeSalesSyncDays.date} >= ${range.fromDate}`, sql`${storeSalesSyncDays.date} <= ${range.toDate}`));
    const rows: StoreSalesRow[] = persistedRows.map(row => ({
      sourceStoreId: row.sourceStoreId, businessDate: row.date, itemId: row.itemId, variantId: row.variantId,
      productHandle: row.productHandle, name: row.name, sku: row.sku,
      quantity: Number(row.quantity), amount: Number(row.amount),
    }));
    const days: StoreSalesDay[] = persistedDays.filter(day => day.syncedAt != null).map(day => ({
      businessDate: day.date, status: day.date === range.asOfDate ? "partial" : day.status,
      receiptCount: day.receiptCount, syncedAt: timestamp(day.syncedAt),
    }));
    type YearCoverage = { year: number | string; firstDate: string; lastDate: string; lastSyncedAt: unknown };
    const global = includeMetadata ? resultRows<YearCoverage>(await tx.execute(sql`
      SELECT CAST(SUBSTRING(\`date\`, 1, 4) AS UNSIGNED) AS \`year\`, MIN(\`date\`) AS \`firstDate\`,
        MAX(\`date\`) AS \`lastDate\`, MAX(\`syncedAt\`) AS \`lastSyncedAt\`
      FROM ${storeSalesSyncDays} WHERE \`syncedAt\` IS NOT NULL AND \`date\` <= ${range.asOfDate}
      GROUP BY CAST(SUBSTRING(\`date\`, 1, 4) AS UNSIGNED) ORDER BY \`year\` DESC`)) : [];
    return { rows, days, global };
  }, { isolationLevel: "repeatable read", withConsistentSnapshot: true });
}

export async function getStoreSalesHistory(input: StoreSalesReportInput, now = new Date()) {
  const range = dateRange(input, 366, now);
  if (!["day", "week", "month", "year"].includes(input.groupBy) || !["amount", "quantity"].includes(input.sortBy)) {
    badRequest("La agrupación o el criterio de ordenación no es válido.");
  }
  try {
    const { rows, days, global } = await readArchive(range, true);
    const report = buildStoreSalesReport(rows, days, { ...input, fromDate: range.fromDate, toDate: range.toDate });
    const firstDates = global.map(row => row.firstDate).sort();
    const lastDates = global.map(row => row.lastDate).sort();
    const synced = global.map(row => timestamp(row.lastSyncedAt)).filter((value): value is string => value != null).sort();
    return {
      ...report,
      availableYears: Array.from(new Set(global.map(row => Number(row.year)))).sort((a, b) => b - a),
      coverage: { ...report.coverage, firstDate: firstDates[0] ?? null, lastDate: lastDates.at(-1) ?? null, lastSyncedAt: synced.at(-1) ?? null },
    };
  } catch (error) { return translateError(error); }
}

export async function exportStoreSalesHistoryCsv(input: DateRange, now = new Date()) {
  const range = dateRange(input, 366, now);
  try {
    const { rows } = await readArchive(range, false);
    return { csv: buildStoreSalesCsv(rows), filename: `ventas-tienda_${range.fromDate}_${range.toDate}.csv` };
  } catch (error) { return translateError(error); }
}
