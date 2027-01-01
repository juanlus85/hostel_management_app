import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchCloudbedsMonthlyForecast, parseCloudbedsMonthlyForecast } from "./cloudbedsMonthlyForecast";

const payload = (date = "2027-01-01", room_revenue = 1234.56) => ({
  date,
  result: { room_revenue, adr: 80, revpar: 70, total_rooms_sold: 10, total_rooms_sold_percentage: 50 },
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("parseCloudbedsMonthlyForecast", () => {
  it("valida el contrato y devuelve el mes y la lectura", () => {
    expect(parseCloudbedsMonthlyForecast(payload(), "2027-01-01", new Date("2027-01-01T12:00:00.000Z"))).toEqual({
      asOfDate: "2027-01-01",
      month: "2027-01",
      total: 1234.56,
      updatedAt: "2027-01-01T12:00:00.000Z",
    });
  });

  it("conserva cero y negativos explícitos", () => {
    expect(parseCloudbedsMonthlyForecast(payload("2027-01-01", 0), "2027-01-01").total).toBe(0);
    expect(parseCloudbedsMonthlyForecast(payload("2027-01-01", -12.34), "2027-01-01").total).toBe(-12.34);
  });

  it.each([19.99, 9278.13, -19.99])("admite el importe válido %s pese a errores binarios al convertir a céntimos", total => {
    expect(parseCloudbedsMonthlyForecast(payload("2027-01-01", total), "2027-01-01").total).toBe(total);
  });

  it("rechaza faltantes, nulos, céntimos inseguros y fechas incorrectas", () => {
    expect(() => parseCloudbedsMonthlyForecast({ date: "2027-01-01", result: {} }, "2027-01-01")).toThrow(/room_revenue/);
    expect(() => parseCloudbedsMonthlyForecast({ date: "2027-01-01", result: { room_revenue: null } }, "2027-01-01")).toThrow(/room_revenue/);
    expect(() => parseCloudbedsMonthlyForecast({ date: "2027-01-01", result: { room_revenue: 0.001 } }, "2027-01-01")).toThrow(/room_revenue/);
    expect(() => parseCloudbedsMonthlyForecast(payload("2027-01-02"), "2027-01-01")).toThrow(/fecha distinta/);
    expect(() => parseCloudbedsMonthlyForecast(payload(), "2027-01-01T00:00:00Z")).toThrow(/fecha/);
  });
});

describe("fetchCloudbedsMonthlyForecast", () => {
  it("usa la fecha civil Europe/Madrid, URL, headers y devuelve el resultado", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(payload("2027-01-02")), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await fetchCloudbedsMonthlyForecast("secret-key", "property-7", new Date("2027-01-01T23:30:00.000Z"));
    const request = fetchMock.mock.calls[0]?.[0] as URL;
    const options = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(request.toString()).toBe("https://api.cloudbeds.com/datainsights/v1.1/classic_reports/daily_financial_report/on_the_books_forecast?date=2027-01-02");
    expect(options.headers).toEqual({ "X-API-KEY": "secret-key", "X-PROPERTY-ID": "property-7", Accept: "application/json" });
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(result).toMatchObject({ asOfDate: "2027-01-02", month: "2027-01", total: 1234.56 });
  });

  it("explica 403 sin revelar la clave ni el cuerpo", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("secret body", { status: 403 })));
    await expect(fetchCloudbedsMonthlyForecast("very-secret-key", "property-7", new Date("2027-01-01T12:00:00Z")))
      .rejects.toThrow("rechazó el acceso");
    await expect(fetchCloudbedsMonthlyForecast("very-secret-key", "property-7", new Date("2027-01-01T12:00:00Z")))
      .rejects.not.toThrow("very-secret-key");
  });

  it("deduplica solicitudes simultáneas y cachea durante dos minutos", async () => {
    let resolve!: (response: Response) => void;
    const fetchMock = vi.fn().mockReturnValue(new Promise<Response>(done => { resolve = done; }));
    vi.stubGlobal("fetch", fetchMock);
    const now = new Date("2027-01-01T12:00:00Z");
    const first = fetchCloudbedsMonthlyForecast("dedup-key", "property-8", now);
    const second = fetchCloudbedsMonthlyForecast("dedup-key", "property-8", now);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    resolve(new Response(JSON.stringify(payload()), { status: 200 }));
    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
    await fetchCloudbedsMonthlyForecast("dedup-key", "property-8", now);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("no cachea fallos y permite recuperar la siguiente lectura", async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce(new Response(JSON.stringify(payload()), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const now = new Date("2027-01-01T12:00:00Z");
    await expect(fetchCloudbedsMonthlyForecast("retry-key", "property-9", now)).rejects.toThrow("No se pudo consultar");
    await expect(fetchCloudbedsMonthlyForecast("retry-key", "property-9", now)).resolves.toMatchObject({ total: 1234.56 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
