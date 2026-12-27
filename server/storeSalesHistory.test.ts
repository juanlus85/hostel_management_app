import { describe, expect, it } from "vitest";
import {
  buildStoreSalesCsv,
  buildStoreSalesDaily,
  buildStoreSalesReport,
  isValidStoreBusinessDate,
  shiftStoreBusinessDate,
  storeSalesDates,
  type StoreSalesDay,
  type StoreSalesReportInput,
  type StoreSalesRow,
} from "../shared/storeSalesHistory";
import { compactLoyverseHandle } from "./loyverseInventory";

const from = "2026-12-14";
const to = "2026-12-20";
const asOf = "2026-12-27";
const handle = compactLoyverseHandle("item-1", "variant-1");
const line = (overrides: Record<string, unknown> = {}) => ({
  item_id: "item-1", variant_id: "variant-1", item_name: "Bocata", sku: "B-1",
  quantity: 1, total_money: 2.5, ...overrides,
});
const ticket = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "receipt-1", store_id: "store-1", created_at: "2026-12-15T10:00:00Z",
  receipt_type: "SALE", line_items: [line()], ...overrides,
});
const daily = (receipts: Record<string, unknown>[] = []) => buildStoreSalesDaily(receipts, from, to, asOf);
const row = (overrides: Partial<StoreSalesRow> = {}): StoreSalesRow => ({
  sourceStoreId: "store-1", businessDate: from, itemId: "item-1", variantId: "variant-1",
  productHandle: handle, name: "Bocata", sku: "B-1", quantity: 1, amount: 2.5, ...overrides,
});
const day = (businessDate = from, overrides: Partial<StoreSalesDay> = {}): StoreSalesDay => ({
  businessDate, status: "complete", receiptCount: 0, ...overrides,
});
const input = (overrides: Partial<StoreSalesReportInput> = {}): StoreSalesReportInput => ({
  fromDate: from, toDate: to, groupBy: "day", sortBy: "amount", ...overrides,
});

function deepFreeze(value: unknown): void {
  if (!value || typeof value !== "object") return;
  Object.freeze(value);
  Object.values(value).forEach(deepFreeze);
}

describe("fechas de histórico de Tienda", () => {
  it("valida fechas reales, año bisiesto y rangos inclusivos", () => {
    expect(isValidStoreBusinessDate("2024-02-29")).toBe(true);
    expect(isValidStoreBusinessDate("2026-02-29")).toBe(false);
    expect(isValidStoreBusinessDate("2026-2-01")).toBe(false);
    expect(storeSalesDates("2024-02-28", "2024-03-01")).toEqual(["2024-02-28", "2024-02-29", "2024-03-01"]);
    expect(shiftStoreBusinessDate("2026-12-31", 1)).toBe("2027-01-01");
    expect(storeSalesDates(from, from)).toEqual([from]);
  });

  it.each([
    ["2026-02-30", to], [from, "2026-13-01"], [to, from],
  ])("rechaza el rango %s a %s", (start, end) => {
    expect(() => buildStoreSalesDaily([], start, end, asOf)).toThrow();
    expect(() => buildStoreSalesReport([], [], input({ fromDate: start, toDate: end }))).toThrow();
  });

  it("rechaza asOfDate inválido y jornadas futuras", () => {
    expect(() => buildStoreSalesDaily([], from, to, "no-fecha")).toThrow();
    expect(() => buildStoreSalesDaily([], from, to, from)).toThrow(/futuras/);
  });
});

describe("archivo diario de ventas", () => {
  it("genera cobertura completa cero sin tickets y parcial solo para la jornada actual", () => {
    const result = buildStoreSalesDaily([], "2026-12-26", asOf, asOf);
    expect(result.rows).toEqual([]);
    expect(result.days).toEqual([
      day("2026-12-26"), day(asOf, { status: "partial" }),
    ]);
    const report = buildStoreSalesReport(result.rows, result.days, input({ fromDate: "2026-12-26", toDate: asOf }));
    expect(report.totals).toEqual({ quantity: 0, amount: 0 });
    expect(report.trend.map(point => point.amount)).toEqual([0, 0]);
  });

  it("incluye jornadas 07:00 a 07:00 con el extremo final excluido", () => {
    const result = daily([
      ticket({ id: "before", created_at: "2026-12-14T05:59:59.999Z" }),
      ticket({ id: "start", created_at: "2026-12-14T06:00:00Z" }),
      ticket({ id: "end", created_at: "2026-12-21T05:59:59.999Z" }),
      ticket({ id: "after", created_at: "2026-12-21T06:00:00Z" }),
    ]);
    expect(result.rows.map(value => value.businessDate)).toEqual([from, to]);
    expect(result.days[0].receiptCount).toBe(1);
    expect(result.days[6].receiptCount).toBe(1);
  });

  it.each([
    ["2026-03-23", "2026-03-29", "2026-03-23T06:00:00Z", "2026-03-30T05:00:00Z"],
    ["2026-10-19", "2026-10-25", "2026-10-19T05:00:00Z", "2026-10-26T06:00:00Z"],
  ])("resuelve el cambio DST en la semana %s", (start, end, first, next) => {
    const before = new Date(new Date(next).getTime() - 1).toISOString();
    const result = buildStoreSalesDaily([
      ticket({ id: "a", created_at: first }), ticket({ id: "b", created_at: before }),
      ticket({ id: "c", created_at: next }),
    ], start, end, asOf);
    expect(result.rows.map(value => value.businessDate)).toEqual([start, end]);
    expect(result.days.reduce((sum, value) => sum + value.receiptCount, 0)).toBe(2);
  });

  it("no depende de la TZ del proceso", () => {
    const original = process.env.TZ;
    try {
      for (const timezone of ["UTC", "America/New_York", "Asia/Tokyo"]) {
        process.env.TZ = timezone;
        expect(daily([ticket({ created_at: "2026-12-15T05:59:59Z" })]).rows[0].businessDate).toBe(from);
      }
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });

  it("respeta created_at || receipt_date sin sustituir un created_at inválido", () => {
    expect(daily([ticket({ created_at: "", receipt_date: "2026-12-16T10:00:00Z" })]).rows[0].businessDate).toBe("2026-12-16");
    expect(daily([ticket({ created_at: undefined, receipt_date: "2026-12-16T10:00:00Z" })]).rows[0].businessDate).toBe("2026-12-16");
    expect(() => daily([ticket({ created_at: "inválido", receipt_date: "2026-12-16T10:00:00Z" })])).toThrow(/fecha/);
    expect(() => daily([ticket({ created_at: undefined })])).toThrow(/fecha/);
  });

  it("deduplica id/receipt_id y receipt_number, propagando aliases y aceptando ID 0", () => {
    const result = daily([
      ticket({ id: "A", receipt_number: "N1" }),
      ticket({ id: undefined, receipt_id: "A" }),
      ticket({ id: "B", receipt_number: "N1" }),
      ticket({ id: undefined, receipt_id: "B" }),
      ticket({ id: "N1" }), // ID and receipt number are not the same namespace.
      ticket({ id: 0 }), ticket({ id: undefined, receipt_id: 0 }),
    ]);
    expect(result.rows[0].quantity).toBe(3);
    expect(result.days[1].receiptCount).toBe(3);
  });

  it("mantiene números de ticket iguales de tiendas distintas y filas separadas por tienda", () => {
    const result = daily([
      ticket({ id: undefined, receipt_number: "1" }),
      ticket({ id: undefined, receipt_number: "1", store_id: "store-2" }),
    ]);
    expect(result.rows.map(value => value.sourceStoreId)).toEqual(["store-1", "store-2"]);
    expect(result.days[1].receiptCount).toBe(2);
  });

  it("ignora anulados incluso malformados y no reserva sus identificadores", () => {
    const result = daily([
      { id: "receipt-1", cancelled_at: "" },
      { id: "c", canceled_at: "2026-12-15T10:00:00Z" },
      ticket({ cancelled_at: null, canceled_at: null }),
    ]);
    expect(result.rows[0].quantity).toBe(1);
    expect(result.days[1].receiptCount).toBe(1);
  });

  it("no valida líneas irrelevantes fuera del rango ni duplica tickets válidos", () => {
    const result = daily([
      ticket({ id: "outside", created_at: "2026-12-01T10:00:00Z", line_items: [null] }),
      ticket(), ticket({ line_items: undefined }),
    ]);
    expect(result.rows[0].quantity).toBe(1);
  });

  it("usa importe final de línea sin sumar impuestos, pagos, precio ni total de ticket", () => {
    const result = daily([ticket({ total_money: 500, payments: [{ money_amount: 500 }],
      line_items: [line({ quantity: 2, total_money: 3.75, price: 100, taxes: [{ money_amount: 2 }], discount_money: 9 })],
    })]);
    expect(result.rows[0]).toMatchObject({ quantity: 2, amount: 3.75, productHandle: handle });
  });

  it("resta devoluciones positivas y negativas una sola vez y conserva negativos SALE", () => {
    const result = daily([
      ticket({ line_items: [line({ quantity: 10, total_money: 20 })] }),
      ticket({ id: "refund", receipt_type: "REFUND", line_items: [
        line({ quantity: 3, total_money: 6 }), line({ quantity: -2, total_money: -4 }),
        line({ quantity: 0, total_money: 0 }),
      ] }),
      ticket({ id: "sale-negative", line_items: [line({ quantity: -1, total_money: -2 })] }),
    ]);
    expect(result.rows[0]).toMatchObject({ quantity: 4, amount: 8 });
  });

  it("preserva filas de unidades y precio cero", () => {
    expect(daily([ticket({ line_items: [line({ quantity: "0", total_money: 0 })] })]).rows[0])
      .toMatchObject({ quantity: 0, amount: 0 });
  });

  it("calcula en milésimas y céntimos sin ruido flotante y redondea empates simétricos", () => {
    const result = daily([ticket({ line_items: [
      line({ quantity: "0.1", total_money: "0.1" }), line({ quantity: 0.2, total_money: 0.2 }),
      line({ quantity: 1.2345, total_money: 1.005 }), line({ quantity: -0.0005, total_money: -0.005 }),
    ] })]);
    expect(result.rows[0]).toMatchObject({ quantity: 1.534, amount: 1.3 });
  });

  it("agrupa por IDs y no nombre ni SKU, reutilizando handles y nombre de variante", () => {
    const result = daily([ticket({ line_items: [
      line(), line({ variant_id: "variant-2" }), line({ item_id: "item-2" }),
      line({ quantity: 2, item_name: "Nombre cambiado" }),
      line({ item_id: "item-3", variant_name: "Grande" }),
    ] })]);
    expect(result.rows).toHaveLength(4);
    expect(result.rows[0]).toMatchObject({ quantity: 3, productHandle: handle });
    expect(result.rows.find(value => value.itemId === "item-3")?.name).toBe("Bocata · Grande");
  });

  it.each(["item_id", "variant_id"])("aborta si falta %s sin fallback por nombre o SKU", field => {
    expect(() => daily([ticket({ line_items: [line({ [field]: undefined })] })])).toThrow(field);
    expect(() => daily([ticket({ line_items: [line({ [field]: "" })] })])).toThrow(field);
  });

  it("aborta si falta tienda, identificador, tipo o colección de líneas", () => {
    for (const invalid of [
      ticket({ store_id: undefined }), ticket({ id: undefined }), ticket({ receipt_type: undefined }),
      ticket({ receipt_type: "OTHER" }), ticket({ line_items: undefined }), ticket({ line_items: {} }),
      ticket({ line_items: [null] }),
    ]) expect(() => daily([ticket({ id: "valid-first" }), invalid])).toThrow();
    expect(() => buildStoreSalesDaily(null as never, from, to, asOf)).toThrow();
  });

  it.each([undefined, null, "", " ", "NaN", "Infinity", NaN, Infinity, true, {}, "1,25"])
    ("aborta ante quantity/total_money imprescindible inválido: %s", invalid => {
      expect(() => daily([ticket({ line_items: [line({ quantity: invalid })] })])).toThrow();
      expect(() => daily([ticket({ line_items: [line({ total_money: invalid })] })])).toThrow();
    });

  it("rechaza valores y sumas fuera de enteros seguros", () => {
    expect(() => daily([ticket({ line_items: [line({ total_money: Number.MAX_SAFE_INTEGER })] })])).toThrow(/rango/);
    expect(() => daily([ticket({ line_items: [line({ total_money: 8e13 }), line({ total_money: 8e13 })] })])).toThrow(/rango/);
  });

  it("cuenta tickets válidos sin líneas y no muta los fixtures", () => {
    const receipts = [ticket(), ticket({ id: "empty", line_items: [] })];
    const original = JSON.stringify(receipts);
    deepFreeze(receipts);
    const result = daily(receipts);
    expect(result.days[1].receiptCount).toBe(2);
    expect(JSON.stringify(receipts)).toBe(original);
  });
});

describe("informe de archivo de Tienda", () => {
  it("sin cobertura devuelve null y no interpreta filas huérfanas como cero o dato completo", () => {
    const report = buildStoreSalesReport([row()], [], input());
    expect(report.totals).toEqual({ quantity: null, amount: null });
    expect(report.products).toEqual([]);
    expect(report.trend).toHaveLength(7);
    expect(report.trend.every(point => point.amount === null && point.quantity === null)).toBe(true);
    expect(report.coverage).toEqual({ expectedDays: 7, completeDays: 0, partialDays: 0, missingDays: 7,
      firstDate: null, lastDate: null, lastSyncedAt: null });
    expect(report.availableYears).toEqual([]);
  });

  it("distingue jornadas cero, ausentes y parciales y limita cobertura/syncedAt al rango", () => {
    const report = buildStoreSalesReport([row()], [
      day(from, { syncedAt: new Date("2026-12-21T12:00:00Z") }),
      day("2026-12-16", { status: "partial", syncedAt: "2026-12-22T13:00:00+01:00" }),
      day("2026-12-25", { syncedAt: "2026-12-26T10:00:00Z" }),
    ], input());
    expect(report.totals).toEqual({ quantity: 1, amount: 2.5 });
    expect(report.trend.map(point => point.amount)).toEqual([2.5, null, 0, null, null, null, null]);
    expect(report.coverage).toEqual({ expectedDays: 7, completeDays: 1, partialDays: 1, missingDays: 5,
      firstDate: from, lastDate: "2026-12-16", lastSyncedAt: "2026-12-22T12:00:00.000Z" });
  });

  it("deduplica jornadas sin degradar completas y omite timestamps inválidos", () => {
    const report = buildStoreSalesReport([], [day(), day(from, { status: "partial", syncedAt: "inválido" })], input());
    expect(report.coverage.completeDays).toBe(1);
    expect(report.coverage.partialDays).toBe(0);
    expect(report.coverage.missingDays).toBe(6);
    expect(report.coverage.lastSyncedAt).toBeNull();
  });

  it("suma todas las fechas y tiendas del mismo producto y separa artículos/variantes con nombre igual", () => {
    const report = buildStoreSalesReport([
      row(), row({ sourceStoreId: "store-2", quantity: 2, amount: 4 }),
      row({ businessDate: to, quantity: 3, amount: 6, name: "Nombre nuevo" }),
      row({ variantId: "variant-2", productHandle: compactLoyverseHandle("item-1", "variant-2") }),
      row({ itemId: "item-2", productHandle: compactLoyverseHandle("item-2", "variant-1") }),
      row({ businessDate: "2026-12-13", quantity: 1000, amount: 1000 }),
    ], [day(), day(to), day("2026-12-13")], input());
    expect(report.products).toHaveLength(3);
    expect(report.products[0]).toMatchObject({ quantity: 6, amount: 12.5, name: "Nombre nuevo" });
    expect(report.totals).toEqual({ quantity: 8, amount: 17.5 });
    expect(report.trend[0].amount).toBe(11.5);
    expect(report.trend[6].amount).toBe(6);
  });

  it("limita a 50 después de sumar todos los productos, conservando totales y tendencia", () => {
    const rows = Array.from({ length: 60 }, (_, index) => row({ itemId: `item-${index}`, quantity: index + 1, amount: 1 }));
    rows.push(row({ itemId: "item-0", quantity: 100, amount: 100 }));
    const report = buildStoreSalesReport(rows, [day()], input());
    expect(report.products).toHaveLength(50);
    expect(report.products[0]).toMatchObject({ itemId: "item-0", quantity: 101, amount: 101 });
    expect(report.totals).toEqual({ quantity: 1930, amount: 160 });
    expect(report.trend[0]).toMatchObject({ quantity: 1930, amount: 160 });
    expect(buildStoreSalesCsv(rows).split("\r\n")).toHaveLength(63);
  });

  it("ordena por cantidad o importe neto con desempate determinista", () => {
    const rows = [row({ itemId: "a", quantity: 10, amount: 1 }), row({ itemId: "b", quantity: 1, amount: 10 }),
      row({ itemId: "c", quantity: -1, amount: -10 })];
    expect(buildStoreSalesReport(rows, [day()], input()).products.map(product => product.itemId)).toEqual(["b", "a", "c"]);
    expect(buildStoreSalesReport(rows, [day()], input({ sortBy: "quantity" })).products.map(product => product.itemId)).toEqual(["a", "b", "c"]);
  });

  it("semana lunes-domingo con periodos y expectedDays recortados al rango", () => {
    const report = buildStoreSalesReport([], [day("2026-12-16")], input({ fromDate: "2026-12-16", toDate: "2026-12-23", groupBy: "week" }));
    expect(report.trend).toEqual([
      { period: "2026-12-14", startDate: "2026-12-16", endDate: to, quantity: 0, amount: 0, coveredDays: 1, expectedDays: 5 },
      { period: "2026-12-21", startDate: "2026-12-21", endDate: "2026-12-23", quantity: null, amount: null, coveredDays: 0, expectedDays: 3 },
    ]);
  });

  it("semana en cambio de año conserva el lunes sin inventar días", () => {
    const report = buildStoreSalesReport([], [], input({ fromDate: "2026-12-31", toDate: "2027-01-04", groupBy: "week" }));
    expect(report.trend.map(point => [point.period, point.expectedDays])).toEqual([["2026-12-28", 4], ["2027-01-04", 1]]);
  });

  it.each(["month", "year"] as const)("agrupación %s acotada al rango y sin ceros ausentes", groupBy => {
    const report = buildStoreSalesReport([row({ businessDate: "2026-12-31" })], [day("2026-12-31")],
      input({ fromDate: "2026-12-31", toDate: "2027-01-02", groupBy }));
    expect(report.trend.map(point => [point.period, point.startDate, point.endDate, point.amount, point.expectedDays])).toEqual([
      [groupBy === "month" ? "2026-12" : "2026", "2026-12-31", "2026-12-31", 2.5, 1],
      [groupBy === "month" ? "2027-01" : "2027", "2027-01-01", "2027-01-02", null, 2],
    ]);
  });

  it("informe suma también cantidades e importes en enteros", () => {
    const report = buildStoreSalesReport([row({ quantity: 0.1, amount: 0.1 }), row({ quantity: 0.2, amount: 0.2 })], [day()], input());
    expect(report.totals).toEqual({ quantity: 0.3, amount: 0.3 });
    expect(report.products[0]).toMatchObject({ quantity: 0.3, amount: 0.3 });
    expect(report.trend[0]).toMatchObject({ quantity: 0.3, amount: 0.3 });
  });

  it("cubre 366 jornadas de año bisiesto sin depender de DST", () => {
    const report = buildStoreSalesReport([], [], input({ fromDate: "2024-01-01", toDate: "2024-12-31", groupBy: "year" }));
    expect(report.coverage.expectedDays).toBe(366);
    expect(report.trend[0].expectedDays).toBe(366);
  });

  it("rechaza agrupación y orden inválidos", () => {
    expect(() => buildStoreSalesReport([], [], input({ groupBy: "invalid" as never }))).toThrow();
    expect(() => buildStoreSalesReport([], [], input({ sortBy: "name" as never }))).toThrow();
  });

  it("no muta filas, jornadas ni input", () => {
    const rows = [row({ businessDate: to }), row()];
    const days = [day(to), day()];
    const options = input();
    const before = JSON.stringify([rows, days, options]);
    [rows, days, options].forEach(deepFreeze);
    buildStoreSalesReport(rows, days, options);
    buildStoreSalesCsv(rows);
    expect(JSON.stringify([rows, days, options])).toBe(before);
  });
});

describe("CSV de ventas de Tienda", () => {
  it("CSV vacío mantiene BOM, cabecera española, separador ; y CRLF", () => {
    expect(buildStoreSalesCsv([])).toBe("\uFEFFFecha;Tienda de origen;ID artículo;ID variante;Handle producto;Nombre;SKU;Unidades;Importe\r\n");
  });

  it("incluye todos los campos y decimales españoles, preservando negativos y ceros", () => {
    const csv = buildStoreSalesCsv([row({ quantity: -1.234, amount: -2.5 }), row({ variantId: "z", quantity: 0, amount: 0 })]);
    expect(csv).toContain(`${from};store-1;item-1;variant-1;${handle};Bocata;B-1;-1,234;-2,50\r\n`);
    expect(csv).toContain(";0,000;0,00\r\n");
  });

  it("escapa separadores, comillas y saltos de línea sin perder nombres", () => {
    const csv = buildStoreSalesCsv([row({ name: 'Café; "Grande"\nTienda', sku: 'A"B' })]);
    expect(csv).toContain('"Café; ""Grande""\nTienda";"A""B";');
  });

  it.each(["=SUM(A1)", "+cmd", "-cmd", "@cmd", "\t=cmd", " \r=cmd"])
    ("protege fórmulas en todas las celdas de texto: %s", formula => {
      const csv = buildStoreSalesCsv([row({ sourceStoreId: formula, itemId: formula, variantId: formula,
        productHandle: formula, name: formula, sku: formula })]);
      const escaped = /[;"\r\n]/.test(formula) ? `"'${formula.replace(/"/g, '""')}"` : `'${formula}`;
      expect(csv.split(escaped)).toHaveLength(7);
    });

  it("ordena registros diarios sin limitar a 50 ni mutar entradas", () => {
    const rows = Array.from({ length: 75 }, (_, index) => row({ businessDate: index % 2 ? to : from, itemId: `p-${index}` }));
    deepFreeze(rows);
    const csv = buildStoreSalesCsv(rows);
    const lines = csv.split("\r\n");
    expect(lines).toHaveLength(77);
    expect(lines[1].startsWith(from)).toBe(true);
    expect(lines[75].startsWith(to)).toBe(true);
  });
});
