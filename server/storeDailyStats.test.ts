import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildLoyverseDashboardReceipts, type LoyverseDashboardReceipt } from "../shared/provisionalExternalCash";
import { buildStoreDailyStats, shiftStoreBusinessDate } from "../shared/storeDailyStats";
import type { TrpcContext } from "./_core/context";
import { fetchLoyverseReceipts, getLoyverseOperationalWindow } from "./loyverseReceipts";
import { appRouter } from "./routers";
import { fetchStoreDailyStats } from "./storeDailyStats";

vi.mock("./loyverseReceipts", async importOriginal => ({
  ...await importOriginal<typeof import("./loyverseReceipts")>(),
  fetchLoyverseReceipts: vi.fn(),
}));

const fetchReceipts = vi.mocked(fetchLoyverseReceipts);
const now = new Date("2026-08-28T10:00:00.000Z");

function ticket(createdAt: string | null, total = 10, quantity = 2): LoyverseDashboardReceipt {
  return {
    id: String(createdAt), number: "1", createdAt, total, payments: [],
    lines: [{ name: "Café", quantity, total }],
  };
}

function caller(role: "admin" | "user" = "admin") {
  return appRouter.createCaller({
    user: { id: 1, role }, req: { headers: {} }, res: {},
  } as TrpcContext);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("LOYVERSE_ACCESS_TOKEN", "test-token");
  vi.stubEnv("CLOUDBEDS_API_KEY", "");
  vi.stubEnv("CLOUDBEDS_PROPERTY_ID", "");
  // Una llamada accidental a red falla en vez de salir del sandbox.
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Red externa deshabilitada")));
  fetchReceipts.mockResolvedValue([]);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("buildStoreDailyStats", () => {
  it("devuelve ceros y las 24 horas ordenadas 07:00..06:00 sin tickets", () => {
    const result = buildStoreDailyStats([]);
    expect(result).toMatchObject({ total: 0, receiptCount: 0, averageTicket: 0, unitsSold: 0 });
    expect(result.hourlySales.map(row => row.hour)).toEqual([
      "07:00", "08:00", "09:00", "10:00", "11:00", "12:00", "13:00", "14:00",
      "15:00", "16:00", "17:00", "18:00", "19:00", "20:00", "21:00", "22:00",
      "23:00", "00:00", "01:00", "02:00", "03:00", "04:00", "05:00", "06:00",
    ]);
    expect(result.hourlySales.every(row => row.total === 0 && row.receiptCount === 0)).toBe(true);
  });

  it("agrupa la madrugada en Europe/Madrid y respeta las fronteras 7-7", () => {
    const receipts = buildLoyverseDashboardReceipts([
      { created_at: "2026-08-28T04:59:59.999Z", total_money: 999 },
      { created_at: "2026-08-28T05:00:00.000Z", total_money: 10 },
      { created_at: "2026-08-28T22:30:00.000Z", total_money: 20 },
      { created_at: "2026-08-29T04:59:59.999Z", total_money: 30 },
      { created_at: "2026-08-29T05:00:00.000Z", total_money: 999 },
    ], "2026-08-28");
    const result = buildStoreDailyStats(receipts);
    expect(result).toMatchObject({ total: 60, receiptCount: 3, averageTicket: 20 });
    expect(result.hourlySales.filter(row => row.receiptCount)).toEqual([
      { hour: "07:00", total: 10, receiptCount: 1 },
      { hour: "00:00", total: 20, receiptCount: 1 },
      { hour: "06:00", total: 30, receiptCount: 1 },
    ]);
  });

  it("usa tickets completos para el total, el ticket medio y las unidades, no líneas ni pagos", () => {
    const receipt = ticket("2026-08-28T05:00:00Z", 10, 3);
    receipt.lines.push({ name: "Zumo", quantity: 0.5, total: 999 });
    receipt.payments.push({ name: "Tarjeta", amount: 999 });
    const result = buildStoreDailyStats([receipt, ticket("2026-08-28T05:30:00Z", 5, 2)]);
    expect(result).toMatchObject({ total: 15, receiptCount: 2, averageTicket: 7.5, unitsSold: 5.5 });
    expect(result.hourlySales[0]).toEqual({ hour: "07:00", total: 15, receiptCount: 2 });
  });

  it("redondea importes y ticket medio a dos decimales", () => {
    const result = buildStoreDailyStats([
      ticket("2026-08-28T05:00:00Z", 0.1), ticket("2026-08-28T05:30:00Z", 0.2),
      ticket("2026-08-28T05:45:00Z", 0.7),
    ]);
    expect(result.total).toBe(1);
    expect(result.averageTicket).toBe(0.33);
    expect(result.hourlySales[0].total).toBe(1);
    expect(buildStoreDailyStats([ticket(null, 1.005)]).total).toBe(1.01);
  });

  it("no pierde totales si la fecha del ticket no permite asignar hora", () => {
    expect(buildStoreDailyStats([ticket(null, 3), ticket("inválida", 2)])).toMatchObject({
      total: 5, receiptCount: 2, averageTicket: 2.5, unitsSold: 4,
    });
  });

  it("no reinterpreta importes ni cantidades negativos como nuevas reglas de refund", () => {
    expect(buildStoreDailyStats([
      ticket("2026-08-28T05:00:00Z", 10, 2), ticket("2026-08-28T05:30:00Z", -2, -1),
    ])).toMatchObject({ total: 8, receiptCount: 2, averageTicket: 4, unitsSold: 1 });
  });

  it("salta la hora inexistente en el DST de primavera", () => {
    const result = buildStoreDailyStats([
      ticket("2026-03-29T00:30:00Z", 3), ticket("2026-03-29T01:30:00Z", 4),
    ]);
    expect(result.hourlySales.filter(row => row.receiptCount)).toEqual([
      { hour: "01:00", total: 3, receiptCount: 1 },
      { hour: "03:00", total: 4, receiptCount: 1 },
    ]);
    expect(result.hourlySales.find(row => row.hour === "02:00")?.total).toBe(0);
  });

  it("combina ambas ocurrencias de las 02:00 en el DST de otoño", () => {
    const result = buildStoreDailyStats([
      ticket("2026-10-25T00:30:00Z", 3), ticket("2026-10-25T01:30:00Z", 4),
    ]);
    expect(result.hourlySales.filter(row => row.receiptCount)).toEqual([
      { hour: "02:00", total: 7, receiptCount: 2 },
    ]);
  });
});

describe("shiftStoreBusinessDate", () => {
  it.each([
    ["2026-01-31", 1, "2026-02-01"],
    ["2026-03-01", -1, "2026-02-28"],
    ["2024-03-01", -1, "2024-02-29"],
    ["2026-12-31", 1, "2027-01-01"],
    ["2026-01-01", -1, "2025-12-31"],
    ["2026-03-28", 2, "2026-03-30"],
    ["2026-10-24", 2, "2026-10-26"],
    ["2026-08-28", 0, "2026-08-28"],
  ])("desplaza %s en %i días sin rollover inválido ni DST", (date, delta, expected) => {
    expect(shiftStoreBusinessDate(date, delta)).toBe(expected);
  });

  it.each(["2026-02-29", "2026-04-31", "2026-13-01", "2026-00-01", "2026-01-00", "2026-1-01", "invalid"])(
    "rechaza la fecha inválida %s", date => expect(() => shiftStoreBusinessDate(date, 1)).toThrow(RangeError),
  );

  it.each([0.5, NaN, Infinity])("rechaza delta no entero %s", delta => {
    expect(() => shiftStoreBusinessDate("2026-08-28", delta)).toThrow(RangeError);
  });
});

describe("fetchStoreDailyStats", () => {
  it("devuelve ready con ceros cuando Loyverse no tiene tickets", async () => {
    const result = await fetchStoreDailyStats("2026-08-28", now);
    expect(result).toEqual({
      status: "ready", businessDate: "2026-08-28", total: "0.00", receiptCount: 0,
      latestReceipts: [], topProducts: [], stats: buildStoreDailyStats([]),
    });
    expect(fetchReceipts).toHaveBeenCalledWith("test-token", "2026-08-28T05:00:00.000Z", now.toISOString());
  });

  it("calcula sobre más de 15 tickets, limita solo listas y excluye otras jornadas", async () => {
    fetchReceipts.mockResolvedValue([
      ...Array.from({ length: 20 }, (_, index) => ({
        id: String(index), created_at: `2026-08-28T05:${String(index).padStart(2, "0")}:00.000Z`,
        total_money: index === 0 ? 100 : 1,
        line_items: [{ item_name: "Café", quantity: 2, total_money: 1 }],
      })),
      { id: "fuera", created_at: "2026-08-29T05:00:00.000Z", total_money: 999 },
    ]);
    const result = await fetchStoreDailyStats("2026-08-28", now);
    expect(result).toMatchObject({
      status: "ready", total: "119.00", receiptCount: 20,
      stats: { total: 119, receiptCount: 20, averageTicket: 5.95, unitsSold: 40 },
      topProducts: [{ name: "Café", quantity: 40, total: 20 }],
    });
    expect(result.latestReceipts).toHaveLength(15);
    expect(result.latestReceipts[0].id).toBe("19");
    expect(result.latestReceipts.some(receipt => receipt.id === "0")).toBe(false);
    expect(result.stats.hourlySales[0]).toEqual({ hour: "07:00", total: 119, receiptCount: 20 });
  });

  it("solicita la ventana completa para días pasados, no hasta ahora", async () => {
    await fetchStoreDailyStats("2026-08-27", now);
    expect(fetchReceipts).toHaveBeenCalledWith("test-token", "2026-08-27T05:00:00.000Z", "2026-08-28T04:59:59.999Z");
  });

  it.each([
    ["2026-03-28", "2026-03-28T06:00:00.000Z", "2026-03-29T04:59:59.999Z"],
    ["2026-10-24", "2026-10-24T05:00:00.000Z", "2026-10-25T05:59:59.999Z"],
  ])("respeta la ventana DST de %s", async (date, start, end) => {
    expect(getLoyverseOperationalWindow(date)).toEqual({ start, end });
    await fetchStoreDailyStats(date, new Date("2026-12-01T10:00:00Z"));
    expect(fetchReceipts).toHaveBeenCalledWith("test-token", start, end);
  });

  it("devuelve not_configured sin intentar consultar Loyverse", async () => {
    vi.stubEnv("LOYVERSE_ACCESS_TOKEN", "");
    expect(await fetchStoreDailyStats("2026-08-28", now)).toMatchObject({
      status: "not_configured", total: "0.00", receiptCount: 0, stats: buildStoreDailyStats([]),
    });
    expect(fetchReceipts).not.toHaveBeenCalled();
  });

  it("devuelve unavailable sin datos simulados al fallar Loyverse", async () => {
    fetchReceipts.mockRejectedValue(new Error("Loyverse no disponible"));
    expect(await fetchStoreDailyStats("2026-08-28", now)).toEqual({
      status: "unavailable", businessDate: "2026-08-28", total: "0.00", receiptCount: 0,
      latestReceipts: [], topProducts: [], stats: buildStoreDailyStats([]),
    });
  });
});

describe("dashboard.storeDailyStats", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });

  it("permite consultar una jornada al administrador", async () => {
    expect(await caller().dashboard.storeDailyStats({ date: "2026-08-28" })).toMatchObject({
      status: "ready", businessDate: "2026-08-28", total: "0.00",
    });
  });

  it.each(["2026-02-29", "2026-04-31", "2026-8-28", "2026-08-29"])(
    "rechaza fecha imposible, formato inválido o futuro %s con BAD_REQUEST", async date => {
      await expect(caller().dashboard.storeDailyStats({ date })).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(fetchReceipts).not.toHaveBeenCalled();
    },
  );

  it("antes de las 07:00 no acepta como actual la fecha civil de Madrid", async () => {
    vi.setSystemTime(new Date("2026-08-28T04:30:00.000Z"));
    await expect(caller().dashboard.storeDailyStats({ date: "2026-08-28" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await caller().dashboard.storeDailyStats({ date: "2026-08-27" })).toMatchObject({ status: "ready" });
    expect(fetchReceipts).toHaveBeenCalledWith("test-token", "2026-08-27T05:00:00.000Z", "2026-08-28T04:30:00.000Z");
  });

  it("rechaza usuarios que no son administradores", async () => {
    await expect(caller("user").dashboard.storeDailyStats({ date: "2026-08-28" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(fetchReceipts).not.toHaveBeenCalled();
  });

  it("provisionalExternalCash reutiliza el resultado de tienda sin cambiar hostel", async () => {
    const expected = await fetchStoreDailyStats("2026-08-28", now);
    const result = await caller().dashboard.provisionalExternalCash();
    expect(result.tienda).toEqual(expected);
    expect(result.hostel).toEqual({
      status: "not_configured", serviceDate: "2026-08-28", total: "0.00", paymentCount: 0, payments: [],
    });
  });
});
