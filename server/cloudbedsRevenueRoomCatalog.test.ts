import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RevenueInput } from "../shared/revenueManagement";

const BASE = "https://api.cloudbeds.com/datainsights/v1.1";
const DAILY = `${BASE}/classic_reports/production_reports/rooms_sold`;
const FILTER = `${DAILY}/filter_values/room_type`;
const CATALOG = "https://api.cloudbeds.com/api/v1.3/getRoomTypes";
const input: RevenueInput = {
  fromDate: "2027-01-01",
  toDate: "2027-01-01",
  groupBy: "day",
  excludeSharedRoom42: true,
};
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const now = new Date("2027-01-02T10:00:00Z");

function daily(body: any) {
  return json({
    year: Number(body.report_year),
    results: [
      {
        date: "2027-01-01",
        revenue: 12.34,
        accommodations_booked: 1,
        occupancy: 10,
        capacity: 4,
      },
    ],
  });
}

describe("Cloudbeds Revenue: catálogo oficial getRoomTypes", () => {
  let service: typeof import("./cloudbedsRevenueManagement");
  let http: ReturnType<typeof vi.fn>;
  let filterValues: string[];
  let catalogPages: unknown[];

  beforeEach(async () => {
    vi.resetModules();
    service = await import("./cloudbedsRevenueManagement");
    filterValues = ["Doble", "Alias exacto 42"];
    catalogPages = [
      {
        success: true,
        data: [
          {
            roomTypeID: "10",
            propertyID: "99",
            roomTypeName: "Doble",
            roomTypeNameShort: "DBL",
            isPrivate: true,
            roomTypeUnits: 3,
          },
          {
            roomTypeID: "42",
            propertyID: "99",
            roomTypeName: "Dormitorio compartido oficial",
            roomTypeNameShort: "Alias exacto 42",
            roomTypeNamePrev: "Nombre anterior 42",
            isPrivate: false,
            roomTypeUnitDormBeds: 3,
          },
        ],
        count: 2,
        total: 2,
      },
    ];
    http = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === FILTER) return json({ filter_values: filterValues });
      if (url.startsWith(CATALOG)) {
        const page = Number(new URL(url).searchParams.get("pageNumber"));
        return json(catalogPages[page - 1] ?? { success: true, data: [], count: 0, total: 0 });
      }
      if (url === DAILY) return daily(JSON.parse(String(init?.body)));
      throw new Error(`Unexpected endpoint ${url}`);
    });
    vi.stubGlobal("fetch", http);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const run = () =>
    service.fetchCloudbedsRevenueReport("test-key", "99", input, {
      includeBreakdowns: false,
      now,
    });
  const calls = (url: string) =>
    http.mock.calls.filter(
      ([called]) => called === url || called.startsWith(`${url}?`)
    );
  const dailyBodies = () =>
    calls(DAILY).map(([, init]) => JSON.parse(String(init.body)));

  it("resuelve short name y envía únicamente los valores exactos restantes", async () => {
    const report = await run();
    expect(calls(CATALOG)).toHaveLength(1);
    const catalogInit = calls(CATALOG)[0][1] as RequestInit;
    expect(catalogInit.method).toBe("GET");
    expect(catalogInit.headers).toMatchObject({
      "X-API-KEY": "test-key",
      "X-PROPERTY-ID": "99",
      Accept: "application/json",
    });
    expect(dailyBodies()[0].room_types).toEqual(["Doble"]);
    expect(report.totals.roomsAvailable).toBe(4);
    expect(report.totals.roomRevenue).toBe(12.34);
    expect(report.totals.revpar).toBe(12.34 / 4);
  });

  it.each(["Dormitorio compartido oficial", "Nombre anterior 42"])("resuelve el alias del catálogo %s sin inventar otro valor del filtro", async alias => {
    filterValues = ["Doble", alias];
    await run();
    expect(calls(CATALOG)).toHaveLength(1);
    expect(dailyBodies()[0].room_types).toEqual(["Doble"]);
  });

  it.each([401, 403])("informa HTTP %s del catálogo sin solicitar un informe general ni ocultar el error", async status => {
    const original = http.getMockImplementation()!;
    http.mockImplementation((url: string, init?: RequestInit) => url.startsWith(CATALOG) ? json({ message: "upstream confidential" }, status) : original(url, init));
    await expect(run()).rejects.toThrow(`HTTP ${status}`);
    expect(calls(DAILY)).toHaveLength(0);
  });

  it.each(["foreign property", "multiple candidates", "incomplete total", "unsuccessful catalog"])("rechaza %s sin etiquetar el informe completo como excluido", async fault => {
    const page = catalogPages[0] as any;
    if (fault === "foreign property") page.data[1].propertyID = "100";
    if (fault === "multiple candidates") page.data[0] = { ...page.data[0], isPrivate: false, roomTypeUnitDormBeds: 3 };
    if (fault === "incomplete total") {
      page.total = 3;
      catalogPages.push({ success: true, data: [], count: 0, total: 3 });
    }
    if (fault === "unsuccessful catalog") page.success = false;
    await expect(run()).rejects.toThrow(/No se puede excluir.*Tipos recibidos del informe/);
    expect(calls(DAILY)).toHaveLength(0);
  });

  it("permite alias ID/nombre anterior y nunca usa roomTypeUnits ni una privada de tres camas", async () => {
    filterValues = ["Doble", "42"];
    catalogPages[0] = {
      success: true,
      data: [
        {
          roomTypeID: "10",
          propertyID: "99",
          roomTypeName: "Doble",
          isPrivate: true,
          roomTypeUnitDormBeds: 3,
          roomTypeUnits: 3,
        },
        {
          roomTypeID: "42",
          propertyID: "99",
          roomTypeName: "Dormitorio sin número",
          roomTypeNamePrev: "Nombre anterior 42",
          isPrivate: false,
          roomTypeUnitDormBeds: 3,
          roomTypeUnits: 99,
        },
      ],
      count: 2,
      total: 2,
    };
    await run();
    expect(dailyBodies()[0].room_types).toEqual(["Doble"]);
  });

  it("rechaza colisiones de alias entre tipos sin POST y muestra tipos recibidos", async () => {
    filterValues = ["Doble", "Alias compartida"];
    catalogPages[0] = {
      success: true,
      data: [
        {
          roomTypeID: "42",
          propertyID: "99",
          roomTypeName: "Dormitorio oficial",
          roomTypeNameShort: "Alias compartida",
          isPrivate: false,
          roomTypeUnitDormBeds: 3,
        },
        {
          roomTypeID: "43",
          propertyID: "99",
          roomTypeName: "Otra",
          roomTypeNameShort: "Alias compartida",
          isPrivate: true,
          roomTypeUnitDormBeds: 2,
        },
      ],
      count: 2,
      total: 2,
    };
    await expect(run()).rejects.toThrow(/Tipos recibidos del informe/);
    expect(calls(DAILY)).toHaveLength(0);
  });

  it("lee el catálogo completo paginado antes de seleccionar el tipo", async () => {
    const first = Array.from({ length: 100 }, (_, index) => ({
      roomTypeID: String(index + 1_000),
      propertyID: "99",
      roomTypeName: `Tipo ${index + 1}`,
      isPrivate: true,
      roomTypeUnits: 3,
    }));
    catalogPages = [
      { success: true, data: first, count: 100, total: 101 },
      {
        success: true,
        data: [
          {
            roomTypeID: "42",
            propertyID: "99",
            roomTypeName: "Tipo sin pista",
            roomTypeNameShort: "Alias paginado",
            isPrivate: false,
            roomTypeUnitDormBeds: 3,
          },
        ],
        count: 1,
        total: 101,
      },
    ];
    filterValues = ["Tipo 1", "Alias paginado"];
    await run();
    expect(calls(CATALOG)).toHaveLength(2);
    expect(new URL(calls(CATALOG)[1][0]).searchParams.get("pageNumber")).toBe("2");
    expect(dailyBodies()[0].room_types).toEqual(["Tipo 1"]);
  });
});
