import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchLoyverseReceipts } from "./loyverseReceipts";
const mockFetch = vi.fn();
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
beforeEach(() => { mockFetch.mockReset(); vi.stubGlobal("fetch", mockFetch); });
afterEach(() => vi.unstubAllGlobals());
const read = () => fetchLoyverseReceipts("test-token", "2026-12-14T06:00:00.000Z", "2026-12-19T05:59:59.999Z", { requireComplete: true });

describe("Lectura completa de tickets para ventas semanales", () => {
  it("lee todas las páginas y mantiene los filtros y el cursor", async () => {
    mockFetch.mockResolvedValueOnce(reply({ receipts: [{ receipt_number: "1" }], cursor: "next" })).mockResolvedValueOnce(reply({ receipts: [{ receipt_number: "2" }] }));
    expect(await read()).toEqual([{ receipt_number: "1" }, { receipt_number: "2" }]);
    const url = new URL(mockFetch.mock.calls[1][0]);
    expect(url.searchParams.get("cursor")).toBe("next");
    expect(url.searchParams.get("created_at_min")).toBe("2026-12-14T06:00:00.000Z");
    expect(url.searchParams.get("created_at_max")).toBe("2026-12-19T05:59:59.999Z");
    expect(mockFetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });
  it("una lista vacía sin cursor es una respuesta completa", async () => {
    mockFetch.mockResolvedValue(reply({ receipts: [] }));
    expect(await read()).toEqual([]);
  });
  it("rechaza cursor repetido en vez de duplicar o devolver datos parciales", async () => {
    mockFetch.mockImplementation(async () => reply({ receipts: [{ receipt_number: "1" }], cursor: "same" }));
    await expect(read()).rejects.toThrow("ventas parciales");
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
  it("no da por completa una respuesta con más de veinte páginas", async () => {
    mockFetch.mockImplementation(async () => reply({ receipts: [], cursor: `page-${mockFetch.mock.calls.length}` }));
    await expect(read()).rejects.toThrow("ventas parciales");
    expect(mockFetch).toHaveBeenCalledTimes(20);
  });
  it.each([{}, { receipts: null }, { receipts: {} }])("rechaza una lista de tickets inválida", async body => {
    mockFetch.mockResolvedValue(reply(body));
    await expect(read()).rejects.toThrow("lista válida");
  });
  it("un error de una página posterior invalida todo el acumulado", async () => {
    mockFetch.mockResolvedValueOnce(reply({ receipts: [{ receipt_number: "1" }], cursor: "next" })).mockResolvedValueOnce(reply({ errors: [{ details: "Sin acceso" }] }, 401));
    await expect(read()).rejects.toThrow("Sin acceso");
  });
  it("rechaza respuestas HTML sin filtrar datos como si estuvieran vacíos", async () => {
    mockFetch.mockResolvedValue(new Response("<html>Error</html>", { status: 502 }));
    await expect(read()).rejects.toThrow("respuesta no JSON");
  });
  it("los consumidores anteriores mantienen su modo de lectura existente", async () => {
    mockFetch.mockResolvedValue(reply({ receipts: [] }));
    expect(await fetchLoyverseReceipts("test-token", "inicio", "fin")).toEqual([]);
    expect(mockFetch.mock.calls[0][1]).not.toHaveProperty("signal");
  });
});
