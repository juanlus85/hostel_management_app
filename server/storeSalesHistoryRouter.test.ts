import { beforeEach, describe, expect, it, vi } from "vitest";
import { appRouter } from "./routers";
import { getStoreSalesHistory, syncStoreSalesHistory, exportStoreSalesHistoryCsv } from "./storeSalesHistory";
import type { TrpcContext } from "./_core/context";

vi.mock("./storeSalesHistory", () => ({
  getStoreSalesHistory: vi.fn().mockResolvedValue({ fromDate: "2026-12-14", toDate: "2026-12-20" }),
  syncStoreSalesHistory: vi.fn().mockResolvedValue({ daysImported: 7 }),
  exportStoreSalesHistoryCsv: vi.fn().mockResolvedValue({ csv: "fecha;importe", filename: "ventas.csv" }),
}));
function caller(role: string | null) {
  return appRouter.createCaller({ user: role ? { id: 1, role } : null, req: { headers: {} }, res: {} } as TrpcContext);
}
const range = { fromDate: "2026-12-14", toDate: "2026-12-20" };
beforeEach(() => vi.clearAllMocks());

describe("Router del histórico de Tienda", () => {
  it("el administrador consulta el archivo", async () => {
    const input = { ...range, groupBy: "day" as const, sortBy: "amount" as const };
    await expect(caller("admin").storeSalesHistory.get(input)).resolves.toMatchObject(range);
    expect(getStoreSalesHistory).toHaveBeenCalledWith(input);
  });
  it("el administrador importa el bloque", async () => {
    await expect(caller("admin").storeSalesHistory.sync(range)).resolves.toMatchObject({ daysImported: 7 });
    expect(syncStoreSalesHistory).toHaveBeenCalledWith(range);
  });
  it("el administrador exporta todos los datos del periodo", async () => {
    await expect(caller("admin").storeSalesHistory.exportCsv(range)).resolves.toMatchObject({ filename: "ventas.csv" });
    expect(exportStoreSalesHistoryCsv).toHaveBeenCalledWith(range);
  });
  it.each(["user", "housekeeping", "tablet", null])("deniega las tres operaciones a %s antes de acceder a datos", async role => {
    const code = role ? "FORBIDDEN" : "UNAUTHORIZED";
    await expect(caller(role).storeSalesHistory.get({ ...range, groupBy: "month", sortBy: "quantity" })).rejects.toMatchObject({ code });
    await expect(caller(role).storeSalesHistory.sync(range)).rejects.toMatchObject({ code });
    await expect(caller(role).storeSalesHistory.exportCsv(range)).rejects.toMatchObject({ code });
    expect(getStoreSalesHistory).not.toHaveBeenCalled();
    expect(syncStoreSalesHistory).not.toHaveBeenCalled();
    expect(exportStoreSalesHistoryCsv).not.toHaveBeenCalled();
  });
  it.each(["2026-02-30", "2026-13-01", "27/12/2026"])("rechaza la fecha inválida %s", async date => {
    await expect(caller("admin").storeSalesHistory.sync({ ...range, fromDate: date })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(syncStoreSalesHistory).not.toHaveBeenCalled();
  });
});
