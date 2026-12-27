import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Sólo se simulan las fronteras externas. getDb, Drizzle, SQL, transacciones y
// los helpers de agregación se ejecutan de verdad; nunca se abre una conexión real.
const driver = vi.hoisted(() => {
  type Query = { sql: string; params: unknown[]; connection: number; rowsAsArray: boolean };
  const calls: Query[] = [];
  const state = {
    calls,
    nextConnection: 0,
    handler: undefined as undefined | ((query: Query) => unknown | Promise<unknown>),
    rows: [] as unknown[][],
    days: [] as unknown[][],
    global: [] as Record<string, unknown>[],
  };
  const connection = (id: number) => ({
    query: async (options: { sql: string; rowsAsArray?: boolean }, params: unknown[] = []) => {
      const query: Query = { sql: options.sql.replace(/\s+/g, " ").trim(), params, connection: id, rowsAsArray: !!options.rowsAsArray };
      calls.push(query);
      const custom = await state.handler?.(query);
      if (custom !== undefined) return [custom, []];
      if (/FOR UPDATE$/i.test(query.sql)) return [[{ status: "partial", syncedAt: null }], []];
      if (/^select /i.test(query.sql)) {
        if (/^select 1 /i.test(query.sql)) return [[], []];
        if (/GROUP BY/i.test(query.sql)) return [state.global, []];
        return [/store_product_sales_daily/.test(query.sql) ? state.rows : state.days, []];
      }
      return [{ affectedRows: 1, insertId: 0 }, []];
    },
    release: vi.fn(),
  });
  const pool = { ...connection(0), getConnection: async () => connection(++state.nextConnection) };
  return { state, pool, createPool: vi.fn(() => ({ promise: () => pool })) };
});
vi.mock("mysql2", () => ({ createPool: driver.createPool, default: { createPool: driver.createPool } }));
// Vitest externaliza Drizzle: su import interno de mysql2 no hereda el mock.
// Se inyecta exclusivamente el cliente en la factoría REAL, sin sustituir
// consultas, repositorios, getDb, ni la implementación de la transacción.
vi.mock("drizzle-orm/mysql2", async original => {
  const actual = await original<typeof import("drizzle-orm/mysql2")>();
  return { ...actual, drizzle: () => actual.drizzle(driver.pool as never) };
});
vi.mock("./loyverseReceipts", async original => ({
  ...await original<typeof import("./loyverseReceipts")>(), fetchLoyverseReceipts: vi.fn(),
}));

import { fetchLoyverseReceipts } from "./loyverseReceipts";
import { exportStoreSalesHistoryCsv, getStoreSalesHistory, syncStoreSalesHistory } from "./storeSalesHistory";

const fetchReceipts = vi.mocked(fetchLoyverseReceipts);
const now = new Date("2026-12-27T10:00:00.123Z");
const input = (fromDate = "2026-12-21", toDate = "2026-12-27") => ({ fromDate, toDate });
const reportInput = (fromDate = "2026-12-21", toDate = "2026-12-27") => ({ ...input(fromDate, toDate), groupBy: "day" as const, sortBy: "amount" as const });
const queries = (expression: RegExp) => driver.state.calls.filter(query => expression.test(query.sql));
const receipt = (overrides: Record<string, unknown> = {}) => ({
  id: "receipt-1", receipt_number: "1-1", receipt_type: "SALE", store_id: "store-1",
  created_at: "2026-12-21T08:00:00Z", customer_id: "PII-NO-GUARDAR", customer_email: "privado@example.com",
  total_money: 1000, payments: [{ money_amount: 1000 }],
  line_items: [{ item_id: "item-1", variant_id: "variant-1", item_name: "Producto", sku: "SKU-1", quantity: 1.125, total_money: 4.25 }],
  ...overrides,
});
const row = (date: string, quantity = "1.125", amount = "4.25") => [
  "store-1", date, "item-1", "variant-1", "lv_test", "Producto", "SKU-1", quantity, amount,
  "2026-12-27 10:00:00.123", "2026-12-27 10:00:00.123",
];
const day = (date: string, status = "complete", syncedAt: string | null = "2026-12-27 10:00:00.123") => [
  date, status, 1, syncedAt, "2026-12-27 10:00:00.123", "2026-12-27 10:00:00.123",
];

beforeEach(() => {
  vi.clearAllMocks();
  driver.state.calls.length = 0;
  driver.state.handler = undefined;
  driver.state.rows = [];
  driver.state.days = [];
  driver.state.global = [];
  vi.stubEnv("DATABASE_URL", "mysql://test:test@127.0.0.1:1/never_connect");
  vi.stubEnv("LOYVERSE_ACCESS_TOKEN", "token-falso-tienda");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Red externa deshabilitada")));
  fetchReceipts.mockResolvedValue([]);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("validación y jornadas operativas", () => {
  it.each([
    input("2026-02-30", "2026-03-01"), input("2026-13-01", "2026-13-02"),
    input("2026-2-01", "2026-02-02"), input("2026-12-22", "2026-12-21"),
    input("2026-12-28", "2026-12-29"), input("2026-12-20", "2026-12-27"),
  ])("rechaza bloque no válido antes de consultar o escribir: %j", async range => {
    await expect(syncStoreSalesHistory(range, now)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(fetchReceipts).not.toHaveBeenCalled();
    expect(driver.state.calls).toHaveLength(0);
  });
  it.each([getStoreSalesHistory, exportStoreSalesHistoryCsv])("rechaza lecturas de más de 366 jornadas", async read => {
    await expect(read(reportInput("2025-12-26", "2026-12-27"), now)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(driver.state.calls).toHaveLength(0);
  });
  it("permite exactamente 366 jornadas de un año bisiesto", async () => {
    const report = await getStoreSalesHistory(reportInput("2024-01-01", "2024-12-31"), now);
    expect(report.coverage.expectedDays).toBe(366);
    expect(report.coverage.missingDays).toBe(366);
  });
  it("rechaza agrupación o ranking inválido", async () => {
    await expect(getStoreSalesHistory({ ...reportInput(), groupBy: "quarter" } as never, now)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(getStoreSalesHistory({ ...reportInput(), sortBy: "name" } as never, now)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(driver.state.calls).toHaveLength(0);
  });
  it("recorta fechas futuras a la jornada vigente y el final de API a ahora", async () => {
    const result = await syncStoreSalesHistory(input("2026-12-21", "2030-12-31"), now);
    expect(result).toMatchObject({ fromDate: "2026-12-21", toDate: "2026-12-27", daysImported: 7, productsImported: 0 });
    expect(fetchReceipts).toHaveBeenCalledWith("token-falso-tienda", "2026-12-21T06:00:00.000Z", now.toISOString(), { requireComplete: true });
    expect(queries(/^update /).at(-1)?.params).toEqual(["partial", 0, "2026-12-27 10:00:00.123", "2026-12-27"]);
  });
  it("antes de las 07:00 Madrid conserva como actual la jornada anterior", async () => {
    const early = new Date("2026-12-27T05:59:59Z");
    const result = await syncStoreSalesHistory(input("2026-12-26", "2026-12-27"), early);
    expect(result).toMatchObject({ toDate: "2026-12-26", daysImported: 1 });
    expect(fetchReceipts).toHaveBeenCalledWith(expect.any(String), "2026-12-26T06:00:00.000Z", early.toISOString(), { requireComplete: true });
    await expect(syncStoreSalesHistory(input("2026-12-27", "2026-12-27"), early)).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it.each([
    ["2026-03-23", "2026-03-29", "2026-03-23T06:00:00.000Z", "2026-03-30T04:59:59.999Z"],
    ["2026-10-19", "2026-10-25", "2026-10-19T05:00:00.000Z", "2026-10-26T05:59:59.999Z"],
  ])("admite siete jornadas reales a través de DST (%s)", async (from, to, start, end) => {
    expect(await syncStoreSalesHistory(input(from, to), now)).toMatchObject({ daysImported: 7 });
    expect(fetchReceipts).toHaveBeenCalledWith(expect.any(String), start, end, { requireComplete: true });
  });
  it("sin token no consulta ni escribe", async () => {
    vi.stubEnv("LOYVERSE_ACCESS_TOKEN", " ");
    await expect(syncStoreSalesHistory(input(), now)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(driver.state.calls).toHaveLength(0);
    expect(fetchReceipts).not.toHaveBeenCalled();
  });
  it("rechaza now inválido en todos los contratos", async () => {
    for (const method of [syncStoreSalesHistory, getStoreSalesHistory, exportStoreSalesHistoryCsv]) {
      await expect(method(reportInput(), new Date("invalid"))).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(driver.state.calls).toHaveLength(0);
  });
});

describe("lectura completa, reemplazo atómico y cerrojos", () => {
  it.each(["paginación incompleta", "respuesta no JSON", "timeout"])('no abre transacción si falla API: %s', async message => {
    fetchReceipts.mockRejectedValue(new Error(message));
    await expect(syncStoreSalesHistory(input(), now)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(queries(/^(begin|insert|delete|update|commit)/i)).toHaveLength(0);
  });
  it.each([
    { line_items: [{ item_id: "item-1", variant_id: "variant-1", quantity: 1 }] },
    { store_id: "s".repeat(37) },
    { line_items: [{ item_id: "item-1", variant_id: "variant-1", quantity: 1, total_money: 1e15 }] },
  ])("valida todo el bloque antes de abrir transacción: %j", async overrides => {
    fetchReceipts.mockResolvedValue([receipt(overrides)]);
    await expect(syncStoreSalesHistory(input(), now)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(queries(/^(begin|insert|delete|update|commit)/i)).toHaveLength(0);
  });
  it("bloquea cobertura en orden estable y reemplaza sólo las fechas del bloque", async () => {
    fetchReceipts.mockResolvedValue([receipt(), receipt()]);
    const result = await syncStoreSalesHistory(input(), now);
    expect(result).toEqual({ ...input(), daysImported: 7, productsImported: 1, completedAt: now.toISOString() });
    const dates = ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"];
    expect(queries(/FOR UPDATE$/).map(query => query.params[0])).toEqual(dates);
    expect(queries(/^INSERT INTO .*store_sales_sync_days/i)).toHaveLength(7);
    expect(queries(/^delete /)[0].params).toEqual(dates);
    const insert = queries(/^insert into .*store_product_sales_daily/i)[0];
    expect(insert.params).toContain("1.125");
    expect(insert.params).toContain("4.25");
    expect(JSON.stringify(driver.state.calls)).not.toContain("PII-NO-GUARDAR");
    expect(JSON.stringify(driver.state.calls)).not.toContain("privado@example.com");
    expect(JSON.stringify(driver.state.calls)).not.toContain("payments");
    const firstDelete = driver.state.calls.indexOf(queries(/^delete /)[0]);
    expect(driver.state.calls.indexOf(queries(/FOR UPDATE$/).at(-1)!)).toBeLessThan(firstDelete);
    const writes = queries(/^(begin|INSERT|delete|update|commit)/i);
    expect(new Set(writes.map(query => query.connection)).size).toBe(1);
    expect(queries(/^commit$/)).toHaveLength(1);
  });
  it("vacío completo elimina totales anteriores sólo del bloque y registra cero real", async () => {
    await syncStoreSalesHistory(input("2026-12-21", "2026-12-21"), now);
    expect(queries(/^delete /)[0].params).toEqual(["2026-12-21"]);
    expect(queries(/^insert into .*store_product_sales_daily/i)).toHaveLength(0);
    expect(queries(/^update /)[0].params).toEqual(["complete", 0, "2026-12-27 10:00:00.123", "2026-12-21"]);
  });
  it("hace rollback si falla un insert después de borrar; no confirma ni cobertura parcial", async () => {
    fetchReceipts.mockResolvedValue([receipt()]);
    driver.state.handler = query => {
      if (/^insert into .*store_product_sales_daily/i.test(query.sql)) throw new Error("driver insert failed");
    };
    await expect(syncStoreSalesHistory(input(), now)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(queries(/^delete /)).toHaveLength(1);
    expect(queries(/^rollback$/)).toHaveLength(1);
    expect(queries(/^commit$|^update /)).toHaveLength(0);
  });
  it("hace rollback también si falla la actualización final de cobertura", async () => {
    driver.state.handler = query => {
      if (/^update /i.test(query.sql)) throw new Error("driver update failed");
    };
    await expect(syncStoreSalesHistory(input(), now)).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(queries(/^rollback$/)).toHaveLength(1);
    expect(queries(/^commit$/)).toHaveLength(0);
  });
  it("no degrada día completo con snapshot parcial y conserva una fecha más reciente", async () => {
    driver.state.handler = query => {
      if (/FOR UPDATE$/.test(query.sql) && query.params[0] === "2026-12-27") return [{ status: "complete", syncedAt: "2026-12-27 09:00:00" }];
      if (/FOR UPDATE$/.test(query.sql) && query.params[0] === "2026-12-21") return [{ status: "complete", syncedAt: "2026-12-27 11:00:00" }];
    };
    fetchReceipts.mockResolvedValue([receipt(), receipt({ id: "actual", receipt_number: "1-2", created_at: "2026-12-27T08:00:00Z" })]);
    expect(await syncStoreSalesHistory(input(), now)).toMatchObject({ daysImported: 5, productsImported: 0 });
    expect(queries(/^delete /)[0].params).toEqual(["2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26"]);
    expect(queries(/^update /).map(query => query.params.at(-1))).not.toContain("2026-12-27");
  });
  it("snapshot completo anterior tampoco sustituye una cobertura más reciente", async () => {
    driver.state.handler = query => /FOR UPDATE$/.test(query.sql)
      ? [{ status: "complete", syncedAt: "2026-12-27 11:00:00" }] : undefined;
    expect(await syncStoreSalesHistory(input("2026-12-21", "2026-12-21"), now)).toMatchObject({ daysImported: 0, productsImported: 0 });
    expect(queries(/^delete |^update /)).toHaveLength(0);
  });
  it("dos snapshots solapados comprueban cobertura dentro de su propio cerrojo", async () => {
    let releaseOlder!: () => void;
    const olderWaiting = new Promise<void>(resolve => { releaseOlder = resolve; });
    const older = new Date("2026-12-27T09:00:00Z");
    fetchReceipts.mockImplementation(async (_token, _start, end) => {
      if (end === older.toISOString()) await olderWaiting;
      return [receipt({ created_at: "2026-12-27T08:00:00Z" })];
    });
    let saved: string | null = null;
    driver.state.handler = query => {
      if (/FOR UPDATE$/.test(query.sql)) return [{ status: "partial", syncedAt: saved }];
      if (/^update /i.test(query.sql)) saved = String(query.params[2]);
    };
    const pendingOlder = syncStoreSalesHistory(input("2026-12-27", "2026-12-27"), older);
    expect(await syncStoreSalesHistory(input("2026-12-27", "2026-12-27"), now)).toMatchObject({ daysImported: 1 });
    releaseOlder();
    expect(await pendingOlder).toMatchObject({ daysImported: 0, productsImported: 0 });
    expect(queries(/^delete /)).toHaveLength(1);
    expect(queries(/FOR UPDATE$/)).toHaveLength(2);
  });
});

describe("errores de despliegue y límite de Loyverse", () => {
  it.each([syncStoreSalesHistory, getStoreSalesHistory, exportStoreSalesHistoryCsv])("tabla ausente no se presenta como archivo vacío", async method => {
    driver.state.handler = query => {
      if (/store_product_sales_daily/.test(query.sql)) throw Object.assign(new Error("Table 'test.store_product_sales_daily' doesn't exist"), { code: "ER_NO_SUCH_TABLE", errno: 1146 });
    };
    await expect(method(reportInput(), now)).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringContaining("drizzle/migrations/store_sales_history.sql") });
    expect(fetchReceipts).not.toHaveBeenCalled();
  });
  it("detecta también la tabla de cobertura ausente antes de la API", async () => {
    driver.state.handler = query => {
      if (/store_sales_sync_days/.test(query.sql)) throw Object.assign(new Error("tabla ausente"), { errno: 1146 });
    };
    await expect(syncStoreSalesHistory(input(), now)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(fetchReceipts).not.toHaveBeenCalled();
  });
  it.each([new Error("PAYMENT_REQUIRED"), new Error("Loyverse respondió HTTP 402"), new Error("Please activate Unlimited Sales History")])("explica 31 días y no borra el archivo: %s", async error => {
    fetchReceipts.mockRejectedValue(error);
    await expect(syncStoreSalesHistory(input(), now)).rejects.toMatchObject({ code: "PAYMENT_REQUIRED", message: expect.stringMatching(/31 días.*No se ha contratado.*archivo local/) });
    expect(queries(/^(begin|insert|delete|update)/i)).toHaveLength(0);
  });
});

describe("consulta y CSV sólo del archivo local", () => {
  it("sin cobertura devuelve null y metadatos globales ligeros fuera del periodo", async () => {
    driver.state.global = [
      { year: 2026, firstDate: "2026-01-01", lastDate: "2026-12-20", lastSyncedAt: "2026-12-27 09:00:00.000" },
      { year: 2022, firstDate: "2022-06-01", lastDate: "2022-06-30", lastSyncedAt: "2026-12-27 11:00:00.000" },
    ];
    const report = await getStoreSalesHistory(reportInput(), now);
    expect(report.totals).toEqual({ quantity: null, amount: null });
    expect(report.availableYears).toEqual([2026, 2022]);
    expect(report.coverage).toEqual({ expectedDays: 7, completeDays: 0, partialDays: 0, missingDays: 7, firstDate: "2022-06-01", lastDate: "2026-12-20", lastSyncedAt: "2026-12-27T11:00:00.000Z" });
    expect(queries(/GROUP BY/)[0].params).toEqual(["2026-12-27"]);
    expect(queries(/GROUP BY/)[0].sql).toMatch(/MIN\(`date`\).*MAX\(`date`\).*MAX\(`syncedAt`\)/);
    expect(fetchReceipts).not.toHaveBeenCalled();
  });
  it("consulta filas y cobertura en un snapshot consistente sin fechas futuras", async () => {
    driver.state.rows = [row("2026-12-21"), row("2026-12-27", "2.000", "6.00")];
    driver.state.days = [day("2026-12-21"), day("2026-12-27")];
    const report = await getStoreSalesHistory(reportInput("2026-12-21", "2027-12-31"), now);
    expect(report.toDate).toBe("2026-12-27");
    expect(report.totals).toEqual({ quantity: 3.125, amount: 10.25 });
    expect(report.coverage).toMatchObject({ completeDays: 1, partialDays: 1, missingDays: 5 });
    expect(queries(/^start transaction /)[0].sql).toBe("start transaction with consistent snapshot");
    const selects = queries(/^select .*from .*store_/i).filter(query => !/GROUP BY/i.test(query.sql));
    expect(selects.map(query => query.params)).toEqual([["2026-12-21", "2026-12-27"], ["2026-12-21", "2026-12-27"]]);
    expect(new Set(driver.state.calls.map(query => query.connection)).size).toBe(1);
    expect(fetchReceipts).not.toHaveBeenCalled();
  });
  it("una fila placeholder sin syncedAt no equivale a día importado", async () => {
    driver.state.days = [day("2026-12-21", "partial", null)];
    expect((await getStoreSalesHistory(reportInput(), now)).coverage).toMatchObject({ partialDays: 0, missingDays: 7 });
  });
  it("exporta todos los registros sin límite del ranking y no consulta API", async () => {
    driver.state.rows = Array.from({ length: 65 }, (_, index) => {
      const values = row("2026-12-21");
      values[2] = `item-${index}`;
      values[5] = `Producto ${index}`;
      return values;
    });
    const result = await exportStoreSalesHistoryCsv(input("2026-12-21", "2027-12-31"), now);
    expect(result.filename).toBe("ventas-tienda_2026-12-21_2026-12-27.csv");
    expect(result.csv).toContain("Producto 64");
    expect(result.csv).toContain("1,125");
    expect(result.csv.trim().split(/\r?\n/)).toHaveLength(66);
    expect(queries(/GROUP BY/)).toHaveLength(0);
    expect(fetchReceipts).not.toHaveBeenCalled();
  });
  it("lee y exporta periodos antiguos sin necesitar token ni plan", async () => {
    vi.stubEnv("LOYVERSE_ACCESS_TOKEN", "");
    driver.state.rows = [row("2022-06-01")];
    driver.state.days = [day("2022-06-01")];
    expect((await getStoreSalesHistory(reportInput("2022-06-01", "2022-06-01"), now)).totals.amount).toBe(4.25);
    expect((await exportStoreSalesHistoryCsv(input("2022-06-01", "2022-06-01"), now)).csv).toContain("Producto");
    expect(fetchReceipts).not.toHaveBeenCalled();
  });
});
