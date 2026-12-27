import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import mysql, { type Connection } from "mysql2/promise";
import { getDb } from "./db";
import { fetchLoyverseReceipts } from "./loyverseReceipts";
import { syncStoreSalesHistory, getStoreSalesHistory, exportStoreSalesHistoryCsv } from "./storeSalesHistory";

vi.mock("./loyverseReceipts", async original => ({ ...await original<typeof import("./loyverseReceipts")>(), fetchLoyverseReceipts: vi.fn() }));
const isolated = process.env.MANUS_WEBDEV_TEST_ACTIVE === "1";
const fetchReceipts = vi.mocked(fetchLoyverseReceipts);
const now = new Date("2026-12-27T10:00:00.123Z");
const range = { fromDate: "2026-12-21", toDate: "2026-12-22" };
const input = { ...range, groupBy: "day" as const, sortBy: "amount" as const };
const receipt = (quantity = 2, amount = 4.5) => ({ receipt_number: "integration-1", receipt_type: "SALE", store_id: "integration-store", created_at: "2026-12-21T10:00:00Z", line_items: [{ item_id: "integration-item", variant_id: "integration-variant", item_name: "Artículo prueba aislada", sku: "001", quantity, total_money: amount }] });
let connection: Connection;

describe.runIf(isolated)("Archivo Tienda con MySQL aislado real", () => {
  beforeAll(async () => {
    if (!isolated || !process.env.DATABASE_URL) throw new Error("Esta prueba solo admite el runner de aislamiento");
    connection = await mysql.createConnection(process.env.DATABASE_URL);
    vi.stubEnv("LOYVERSE_ACCESS_TOKEN", "token-prueba-sin-api");
  });
  beforeEach(async () => {
    vi.clearAllMocks();
    await connection.query("DELETE FROM store_product_sales_daily");
    await connection.query("DELETE FROM store_sales_sync_days");
    fetchReceipts.mockResolvedValue([receipt()]);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await connection?.end();
    const database = await getDb();
    const client = (database as unknown as { $client?: { end: () => Promise<void> } })?.$client;
    if (client) await client.end();
  });
  it("el SQL es idempotente y solo crea las dos tablas nuevas", async () => {
    const source = readFileSync("drizzle/migrations/store_sales_history.sql", "utf8");
    for (const statement of source.replace(/^--.*$/gm, "").split(";").filter(statement => statement.trim())) await connection.query(statement);
    const [tables] = await connection.query("SHOW TABLES");
    expect(tables).toHaveLength(2);
  });
  it("identifica hoy como provisional y lo completa al importar después", async () => {
    fetchReceipts.mockResolvedValue([{ ...receipt(), created_at: "2026-12-27T08:00:00Z" }]);
    const current = { fromDate: "2026-12-27", toDate: "2026-12-27" };
    await syncStoreSalesHistory(current, now);
    expect((await getStoreSalesHistory({ ...input, ...current }, now)).coverage).toMatchObject({ completeDays: 0, partialDays: 1 });
    const tomorrow = new Date("2026-12-28T10:00:00Z");
    await syncStoreSalesHistory(current, tomorrow);
    expect((await getStoreSalesHistory({ ...input, ...current }, tomorrow)).coverage).toMatchObject({ completeDays: 1, partialDays: 0 });
  });
  it("archiva todos los días, incluidos vacíos, y reimporta sin duplicados", async () => {
    expect(await syncStoreSalesHistory(range, now)).toMatchObject({ daysImported: 2, productsImported: 1 });
    await syncStoreSalesHistory(range, new Date(now.getTime() + 1000));
    const report = await getStoreSalesHistory(input, now);
    expect(report.totals).toEqual({ quantity: 2, amount: 4.5 });
    expect(report.coverage).toMatchObject({ completeDays: 2, missingDays: 0 });
    const [rows] = await connection.query("SELECT COUNT(*) AS count FROM store_product_sales_daily");
    expect((rows as Array<{ count: number }>)[0].count).toBe(1);
  });
  it("sustituye un bloque sin tocar otras fechas del archivo", async () => {
    await syncStoreSalesHistory(range, now);
    fetchReceipts.mockResolvedValue([{ ...receipt(3, 7), receipt_number: "other", created_at: "2026-12-20T10:00:00Z" }]);
    await syncStoreSalesHistory({ fromDate: "2026-12-20", toDate: "2026-12-20" }, now);
    fetchReceipts.mockResolvedValue([receipt(5, 11)]);
    await syncStoreSalesHistory(range, new Date(now.getTime() + 1000));
    expect((await getStoreSalesHistory({ ...input, fromDate: "2026-12-20" }, now)).totals).toEqual({ quantity: 8, amount: 18 });
  });
  it("conserva el archivo cuando la API falla o el bloque es inválido", async () => {
    await syncStoreSalesHistory(range, now);
    fetchReceipts.mockRejectedValueOnce(new Error("lectura incompleta"));
    await expect(syncStoreSalesHistory(range, now)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    fetchReceipts.mockResolvedValueOnce([{ ...receipt(), line_items: [{ item_id: "incompleto" }] }]);
    await expect(syncStoreSalesHistory(range, now)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect((await getStoreSalesHistory(input, now)).totals).toEqual({ quantity: 2, amount: 4.5 });
  });
  it("revierte borrados si falla la inserción dentro de la transacción", async () => {
    await syncStoreSalesHistory(range, now);
    // Restricción temporal en la BD aislada para forzar un fallo SQL real después del DELETE.
    await connection.query("CREATE UNIQUE INDEX integration_name_unique ON store_product_sales_daily (name)");
    try {
      const source = receipt(8, 25);
      fetchReceipts.mockResolvedValue([{ ...source, line_items: [source.line_items[0], {
        ...source.line_items[0], item_id: "integration-item2", variant_id: "integration-variant2",
      }] }]);
      await expect(syncStoreSalesHistory(range, new Date(now.getTime() + 1000))).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
      expect((await getStoreSalesHistory(input, now)).totals).toEqual({ quantity: 2, amount: 4.5 });
    } finally { await connection.query("DROP INDEX integration_name_unique ON store_product_sales_daily"); }
  });
  it("un snapshot más antiguo no sustituye el más reciente", async () => {
    fetchReceipts.mockResolvedValue([receipt(5, 11)]);
    await syncStoreSalesHistory(range, now);
    fetchReceipts.mockResolvedValue([receipt(2, 4.5)]);
    expect(await syncStoreSalesHistory(range, new Date(now.getTime() - 1000))).toMatchObject({ daysImported: 0 });
    expect((await getStoreSalesHistory(input, now)).totals).toEqual({ quantity: 5, amount: 11 });
  });
  it("serializa dos reimportaciones concurrentes sin sumar duplicados", async () => {
    await Promise.all([syncStoreSalesHistory(range, now), syncStoreSalesHistory(range, new Date(now.getTime() + 1))]);
    expect((await getStoreSalesHistory(input, now)).totals).toEqual({ quantity: 2, amount: 4.5 });
  });
  it("el CSV consulta el archivo aunque Loyverse ya no esté disponible", async () => {
    await syncStoreSalesHistory(range, now);
    fetchReceipts.mockRejectedValue(new Error("acceso caducado"));
    const csv = await exportStoreSalesHistoryCsv(range, now);
    expect(csv.csv).toContain("Artículo prueba aislada");
    expect(csv.csv).toContain("4,50");
    expect(fetchReceipts).toHaveBeenCalledOnce();
  });
});
