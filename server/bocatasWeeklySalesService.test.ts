import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BocatasWeeklySalesNote } from "../client/src/components/BocatasWeeklySalesNote";
import { compactLoyverseHandle } from "./loyverseInventory";
import { fetchLoyverseReceipts } from "./loyverseReceipts";
import { fetchBocatasPreviousWeekSales, type BocatasWeeklySalesResult } from "./bocatasWeeklySales";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";

vi.mock("./loyverseReceipts", async original => ({
  ...await original<typeof import("./loyverseReceipts")>(),
  fetchLoyverseReceipts: vi.fn(),
}));
const fetchReceipts = vi.mocked(fetchLoyverseReceipts);
const now = new Date("2026-12-21T10:00:00Z");
const handle = compactLoyverseHandle("item-piripi", "variant-piripi");
let tokenId = 0;
const fixture = (): BocatasWeeklySalesResult => ({
  status: "ready", startDate: "2026-12-14", endDate: "2026-12-20",
  unitsByHandle: { [handle]: 12, "loyverse:item-piripi:variant-piripi": 12 },
});
function caller(role: string | null) {
  return appRouter.createCaller({
    user: role ? { id: 1, role } : null, req: { headers: {} }, res: {},
  } as TrpcContext);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("LOYVERSE_ACCESS_TOKEN", `test-bocatas-token-${++tokenId}`);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Red deshabilitada")));
  fetchReceipts.mockResolvedValue([]);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Referencia semanal de ventas de bocatas", () => {
  it("consulta únicamente el lunes a domingo anteriores con las jornadas completas de Sevilla", async () => {
    fetchReceipts.mockResolvedValue([
      { receipt_number: "1-1", created_at: "2026-12-14T08:00:00Z", customer_id: "no-exponer", line_items: [{ item_id: "item-piripi", variant_id: "variant-piripi", quantity: 12 }] },
      { receipt_number: "1-2", created_at: "2026-12-21T08:00:00Z", line_items: [{ item_id: "item-piripi", variant_id: "variant-piripi", quantity: 99 }] },
    ]);
    const result = await fetchBocatasPreviousWeekSales(now);
    expect(result).toEqual(fixture());
    expect(fetchReceipts).toHaveBeenCalledWith(expect.any(String), "2026-12-14T06:00:00.000Z", "2026-12-21T05:59:59.999Z", { requireComplete: true });
    expect(JSON.stringify(result)).not.toContain("no-exponer");
    expect(JSON.stringify(result)).not.toContain("line_items");
  });

  it("incluye ventas de sábado y domingo en la lectura semanal", async () => {
    fetchReceipts.mockResolvedValue([
      { receipt_number: "sabado", created_at: "2026-12-19T10:00:00Z", line_items: [{ item_id: "item-piripi", variant_id: "variant-piripi", quantity: 2 }] },
      { receipt_number: "domingo", created_at: "2026-12-20T10:00:00Z", line_items: [{ item_id: "item-piripi", variant_id: "variant-piripi", quantity: 3 }] },
    ]);
    const result = await fetchBocatasPreviousWeekSales(now);
    expect(result).toMatchObject({ status: "ready", startDate: "2026-12-14", endDate: "2026-12-20" });
    expect(result.unitsByHandle[handle]).toBe(2 + 3);
  });

  it("una lectura vacía completa permite mostrar cero real", async () => {
    expect(await fetchBocatasPreviousWeekSales(now)).toEqual({
      status: "ready", startDate: "2026-12-14", endDate: "2026-12-20", unitsByHandle: {},
    });
  });

  it("deduplica solicitudes simultáneas y reutiliza la caché de cinco minutos", async () => {
    await Promise.all([fetchBocatasPreviousWeekSales(now), fetchBocatasPreviousWeekSales(now)]);
    await fetchBocatasPreviousWeekSales(now);
    expect(fetchReceipts).toHaveBeenCalledOnce();
  });

  it("caduca la caché tras cinco minutos", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    await fetchBocatasPreviousWeekSales(now);
    vi.advanceTimersByTime(5 * 60_000 + 1);
    await fetchBocatasPreviousWeekSales(now);
    expect(fetchReceipts).toHaveBeenCalledTimes(2);
  });

  it("cambiar de semana produce otra lectura y otro periodo", async () => {
    await fetchBocatasPreviousWeekSales(now);
    expect(await fetchBocatasPreviousWeekSales(new Date("2026-12-28T10:00:00Z"))).toMatchObject({ startDate: "2026-12-21", endDate: "2026-12-27" });
    expect(fetchReceipts).toHaveBeenCalledTimes(2);
  });

  it("no reutiliza datos de otro token", async () => {
    await fetchBocatasPreviousWeekSales(now);
    vi.stubEnv("LOYVERSE_ACCESS_TOKEN", "otro-token-de-prueba");
    await fetchBocatasPreviousWeekSales(now);
    expect(fetchReceipts).toHaveBeenCalledTimes(2);
  });

  it("sin credenciales no consulta Loyverse ni fabrica ventas", async () => {
    vi.stubEnv("LOYVERSE_ACCESS_TOKEN", " ");
    expect(await fetchBocatasPreviousWeekSales(now)).toMatchObject({ status: "not_configured", unitsByHandle: {} });
    expect(fetchReceipts).not.toHaveBeenCalled();
  });

  it("un fallo o resultado incompleto no se convierte en cero ni se guarda en caché", async () => {
    fetchReceipts.mockRejectedValueOnce(new Error("lectura incompleta"));
    expect(await fetchBocatasPreviousWeekSales(now)).toMatchObject({ status: "unavailable", unitsByHandle: {} });
    expect(await fetchBocatasPreviousWeekSales(now)).toMatchObject({ status: "ready" });
    expect(fetchReceipts).toHaveBeenCalledTimes(2);
  });

  it("el administrador puede obtener la referencia semanal", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    expect(await caller("admin").chefOrders.previousWeekSales()).toMatchObject({ status: "ready", startDate: "2026-12-14", endDate: "2026-12-20" });
    expect(fetchReceipts).toHaveBeenCalledOnce();
  });

  it.each(["user", "housekeeping", "tablet", null])("deniega el acceso a %s sin consultar tickets", async role => {
    await expect(caller(role).chefOrders.previousWeekSales()).rejects.toMatchObject({ code: role ? "FORBIDDEN" : "UNAUTHORIZED" });
    expect(fetchReceipts).not.toHaveBeenCalled();
  });
});

describe("Texto pequeño debajo del nombre del artículo", () => {
  const render = (props: Parameters<typeof BocatasWeeklySalesNote>[0]) => renderToStaticMarkup(createElement(BocatasWeeklySalesNote, props));
  it("muestra unidades y fechas bajo el nombre sin cajas ni importes", () => {
    const html = render({ handle, data: fixture() });
    expect(html).toContain("12 uds. vendidas");
    expect(html).toContain("14/12–20/12");
    expect(html).toContain("text-[11px]");
    expect(html).toContain("font-normal");
    expect(html).not.toContain("€");
  });
  it("una vinculación sin ventas muestra cero", () => {
    expect(render({ handle: "lv_otro", data: fixture() })).toContain("0 uds. vendidas");
  });
  it("reconoce el handle antiguo del mismo artículo", () => {
    expect(render({ handle: "loyverse:item-piripi:variant-piripi", data: fixture() })).toContain("12 uds. vendidas");
  });
  it("no muestra un cero para artículos sin vincular", () => {
    const html = render({ data: fixture() });
    expect(html).toContain("Vincula un artículo");
    expect(html).not.toContain("0 uds.");
  });
  it("indica carga sin bloquear el resto del pedido", () => {
    expect(render({ handle, pending: true })).toContain("Cargando ventas");
  });
  it.each(["unavailable", "not_configured"] as const)("el estado %s no muestra un cero falso", status => {
    const html = render({ handle, data: { ...fixture(), status } });
    expect(html).not.toContain("0 uds.");
    expect(html).not.toContain("12 uds.");
    expect(html).toContain(status === "not_configured" ? "Loyverse no configurado" : "Ventas no disponibles");
  });
  it("un error de consulta no mantiene una cifra antigua visible", () => {
    expect(render({ handle, data: fixture(), error: true })).toContain("Ventas no disponibles");
  });
  it("respeta unidades decimales sin convertirlas en cajas", () => {
    expect(render({ handle, data: { ...fixture(), unitsByHandle: { [handle]: 1.5 } } })).toContain("1,5 uds.");
  });
});
