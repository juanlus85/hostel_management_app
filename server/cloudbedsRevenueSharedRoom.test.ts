import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RevenueInput } from "../shared/revenueManagement";

const BASE = "https://api.cloudbeds.com/datainsights/v1.1";
const DAILY = `${BASE}/classic_reports/production_reports/rooms_sold`;
const FILTER = `${DAILY}/filter_values/room_type`;
const ROOM_TYPES = "https://api.cloudbeds.com/api/v1.3/getRoomTypes";
const input: RevenueInput = {
  fromDate: "2027-01-01",
  toDate: "2027-01-02",
  groupBy: "day",
};
const now = new Date("2027-01-02T10:00:00Z");
const shared = "Bed in 3-Bed Mixed Dormitory Room";
const otherTypes = [
  "Doble",
  "Triple privada",
  "3-Bed Private Room",
  "Habitación triple con baño compartido",
  "Double Room Shared Bathroom",
  "3-Bed Room with Shared Bathroom",
  "Bed in 6-Bed Mixed Dormitory Room",
  "Habitación compartida de 6 camas",
  "Habitación compartida 142",
];
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const daily = (
  date: string,
  revenue: number,
  sold: number,
  capacity?: number
) => ({
  date,
  revenue,
  accommodations_booked: sold,
  // Intentionally rounded and unsuitable for deriving capacity.
  occupancy: 41,
  ...(capacity === undefined ? {} : { capacity }),
});
const fields = [
  ["Stay Date", "official_stay", "Date"],
  ["Room ID", "official_room_id", "Identifier"],
  ["Room Number", "official_room_number", "String"],
  ["Room Type ID", "official_type_id", "Identifier"],
  ["Room Type", "discovered_room_type_name", "String"],
  ["Rooms Sold", "official_sold", "Number"],
  ["Rooms Available", "official_available", "Number"],
  ["Total Room Revenue", "official_revenue", "Currency"],
  ["Assumed Assignment Flag", "official_assumed", "Boolean"],
  ["Accommodation Kind", "official_kind", "PickList"],
].map(([name, column, kind]) => ({ name, column, kind, type: "default" }));
const metadata = (omitted: string[] = []) => ({
  id: 73,
  cdfs: [
    {
      category: "Official",
      cdfs: fields.filter(field => !omitted.includes(field.name)),
    },
  ],
});
const fieldByColumn = (column: string) =>
  fields.find(field => field.column === column)!;
function reportData(body: any) {
  const room = body.group_rows[0].cdf.column === "official_room_id";
  const labels = room ? ["r1", "101", "Doble", "No"] : ["t1", "Doble", "No"];
  return {
    type: "Summary",
    headers: body.columns.map(
      (column: any) => fieldByColumn(column.cdf.column).name
    ),
    group_rows: body.group_rows.map(
      (group: any) => fieldByColumn(group.cdf.column).name
    ),
    group_columns: [],
    index: labels.map(label => [label]),
    records: { [JSON.stringify(labels)]: [71.23, 2, 5] },
    aggregated_count: 5,
  };
}

describe("Cloudbeds Revenue shared room 42 selection", () => {
  let service: typeof import("./cloudbedsRevenueManagement");
  let http: ReturnType<typeof vi.fn>;
  let values: unknown;

  beforeEach(async () => {
    vi.resetModules();
    service = await import("./cloudbedsRevenueManagement");
    values = [otherTypes[0], shared, ...otherTypes.slice(1)];
    http = vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (url === FILTER) return json({ filter_values: values });
      if (url.startsWith(ROOM_TYPES))
        return json({ success: true, data: [], count: 0, total: 0 });
      if (url === DAILY) {
        const filtered = Array.isArray(body.room_types);
        return json({
          year: Number(body.report_year),
          results: filtered
            ? [
                daily(input.fromDate, 123.45, 2, 7),
                daily(input.toDate, 76.58, 1, 9),
              ]
            : [
                daily(input.fromDate, 300.05, 3, 20),
                daily(input.toDate, 200.05, 2, 20),
              ],
        });
      }
      if (url === `${BASE}/datasets`)
        return json([{ id: 73, name: "Occupancy" }]);
      if (url === `${BASE}/datasets/73`) return json(metadata());
      if (url === `${BASE}/reports/query/data?format=raw&mode=Run`)
        return json(reportData(body));
      throw new Error("Unexpected endpoint");
    });
    vi.stubGlobal("fetch", http);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const core = (excludeSharedRoom42?: boolean) =>
    service.fetchCloudbedsRevenueReport(
      "test-key",
      "99",
      {
        ...input,
        ...(excludeSharedRoom42 === undefined ? {} : { excludeSharedRoom42 }),
      },
      { includeBreakdowns: false, now }
    );
  const calls = (url: string) =>
    http.mock.calls.filter(
      ([called]) => called === url || called.startsWith(`${url}?`)
    );
  const bodies = (url: string) =>
    calls(url).map(([, init]) => JSON.parse(String(init.body)));

  it("discovers the official exact names with GET and authenticates every request", async () => {
    const report = await core(true);
    expect(http).toHaveBeenCalledTimes(2);
    const [url, init] = http.mock.calls[0];
    expect(url).toBe(FILTER);
    expect(init.method).toBe("GET");
    expect(init).not.toHaveProperty("body");
    expect(init.headers).toEqual({
      "X-API-KEY": "test-key",
      "X-PROPERTY-ID": "99",
      Accept: "application/json",
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(calls(ROOM_TYPES)).toHaveLength(0);
    const post = calls(DAILY)[0][1];
    expect(post.method).toBe("POST");
    expect(post.headers).toEqual({
      "X-API-KEY": "test-key",
      "X-PROPERTY-ID": "99",
      Accept: "application/json",
      "Content-Type": "application/json",
    });
    expect(bodies(DAILY)).toEqual([
      {
        report_year: "2027",
        period_start: "01-01",
        period_end: "01-02",
        grouping: "day",
        room_types: otherTypes,
      },
    ]);
    expect(report.excludeSharedRoom42).toBe(true);
    expect(report.byRoomType).toEqual([]);
    expect(report.byRoom).toEqual([]);
    expect(calls(`${BASE}/datasets`)).toHaveLength(0);
    expect(report.totals).toEqual({
      roomRevenue: 200.03,
      roomsSold: 3,
      roomsAvailable: 16,
      adr: 200.03 / 3,
      revpar: 200.03 / 16,
      occupancy: (3 / 16) * 100,
    });
    expect(report.trend.map(row => row.roomsAvailable)).toEqual([7, 9]);
    expect(report.trend.map(row => row.roomRevenue)).toEqual([123.45, 76.58]);
    expect(report.coverage.missingDays).toEqual([]);
  });

  it.each([undefined, false])(
    "keeps the unfiltered request unchanged when exclusion is %s",
    async exclusion => {
      const report = await core(exclusion);
      expect(http).toHaveBeenCalledTimes(1);
      expect(calls(FILTER)).toHaveLength(0);
      expect(bodies(DAILY)).toEqual([
        {
          report_year: "2027",
          period_start: "01-01",
          period_end: "01-02",
          grouping: "day",
        },
      ]);
      expect(report.totals.roomRevenue).toBe(500.1);
      expect(report.totals.roomsAvailable).toBe(40);
      if (exclusion === undefined)
        expect(report).not.toHaveProperty("excludeSharedRoom42");
      else expect(report.excludeSharedRoom42).toBe(false);
    }
  );

  it.each([
    "Bed in 3-Bed Mixed Dormitory Room",
    "Bed in 3–Bed Mixed Dormitory Room",
    "BED IN 3—BED MIXED DORMITORY ROOM",
    "Cama en habitación compartida de 3 camas",
    "Habitación-compartida-de-tres-camas",
    "Habitación compartida42",
    "Habitación compartida 42",
    "compartida3camas",
    "Shared Room 42",
    "Dormitorio compartido de 3 camas",
  ])(
    "excludes only the unambiguous shared type %s and preserves other exact names",
    async target => {
      const exactOther = "  DÓBLE — Superior  ";
      values = [exactOther, target, ...otherTypes.slice(1)];
      await core(true);
      expect(bodies(DAILY)[0].room_types).toEqual([
        exactOther,
        ...otherTypes.slice(1),
      ]);
      expect(bodies(DAILY)[0].room_types).not.toContain("room42");
      expect(bodies(DAILY)[0]).not.toHaveProperty("room_id");
    }
  );

  it.each([
    "Triple privada",
    "3-Bed Private Room",
    "Private 3-Bed Dormitory Room",
    "Habitación triple con baño compartido",
    "Habitación de 3 camas con baño compartido",
    "Double Room Shared Bathroom",
    "3-Bed Room Shared Bathroom",
    "Double Room Shared Bathroom 42",
    "Habitación con baño compartido 42",
    "Bed in 6-Bed Mixed Dormitory Room",
    "Habitación compartida de 6 camas",
    "Habitación compartida 42 de 6 camas",
    "Habitación compartida 142",
    "Room 42",
    "42",
    "room42",
  ])(
    "does not mistake a private room, bathroom, other dorm or local id for the target: %s",
    async wrong => {
      values = ["Doble", wrong];
      await expect(core(true)).rejects.toThrow(
        /No se puede excluir.*inequívoca/
      );
      expect(calls(DAILY)).toHaveLength(0);
    }
  );

  it.each([
    ["absent filter_values", {}],
    ["null root", null],
    ["array root", [shared, "Doble"]],
    ["nested filter_values", { data: { filter_values: [shared, "Doble"] } }],
    ["non-array", { filter_values: "Doble" }],
    ["null array", { filter_values: null }],
    ["empty array", { filter_values: [] }],
    ["non-string element", { filter_values: [shared, "Doble", 42] }],
    ["null element", { filter_values: [shared, null] }],
    ["object element", { filter_values: [shared, { name: "Doble" }] }],
    ["empty element", { filter_values: [shared, ""] }],
    ["blank element", { filter_values: [shared, "  "] }],
    ["punctuation-only element", { filter_values: [shared, "---"] }],
    ["missing target", { filter_values: ["Doble", "Triple privada"] }],
    [
      "multiple targets",
      { filter_values: [shared, "Habitación compartida42", "Doble"] },
    ],
    [
      "multiple three-bed targets",
      {
        filter_values: [
          shared,
          "Cama en habitación compartida de 3 camas",
          "Doble",
        ],
      },
    ],
    ["duplicate target", { filter_values: [shared, shared, "Doble"] }],
    ["duplicate other type", { filter_values: [shared, "Doble", "Doble"] }],
    [
      "normalized duplicate",
      { filter_values: [shared, "Habitación doble", "HABITACION-DOBLE"] },
    ],
    ["no remaining types", { filter_values: [shared] }],
  ])(
    "rejects %s before any POST, never falling back to all types",
    async (_name, payload) => {
      http.mockResolvedValue(json(payload));
      await expect(core(true)).rejects.toThrow(
        "No se puede excluir la habitación compartida 42"
      );
      const needsCatalog =
        _name === "missing target" ||
        _name === "multiple targets" ||
        _name === "multiple three-bed targets";
      expect(http).toHaveBeenCalledTimes(needsCatalog ? 2 : 1);
      expect(calls(FILTER)).toHaveLength(1);
      expect(calls(DAILY)).toHaveLength(0);
      expect(http.mock.calls.every(([, init]) => init.method === "GET")).toBe(
        true
      );
    }
  );

  it.each([401, 403, 429, 500])(
    "aborts exclusion on discovery HTTP %s without a filtered-label fallback",
    async status => {
      http.mockResolvedValueOnce(
        json({ error: "sensitive upstream message" }, status)
      );
      await expect(core(true)).rejects.toThrow(`HTTP ${status}`);
      expect(calls(DAILY)).toHaveLength(0);
      expect((await core()).totals.roomRevenue).toBe(500.1);
      expect(calls(DAILY)).toHaveLength(1);
      expect(bodies(DAILY)[0]).not.toHaveProperty("room_types");
    }
  );

  it("does not cache failed discovery and retries the complete filtered operation", async () => {
    http.mockResolvedValueOnce(json({ filter_values: ["Doble"] }));
    http.mockResolvedValueOnce(
      json({ success: true, data: [], count: 0, total: 0 })
    );
    await expect(core(true)).rejects.toThrow("inequívoca");
    http.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === FILTER) return json({ filter_values: ["Doble", shared] });
      if (url.startsWith(ROOM_TYPES))
        return json({
          success: true,
          data: [
            {
              roomTypeID: "42",
              propertyID: "99",
              roomTypeName: shared,
              isPrivate: false,
              roomTypeUnitDormBeds: 3,
            },
          ],
          count: 1,
          total: 1,
        });
      if (url === DAILY)
        return json({
          year: 2027,
          results: [daily(input.fromDate, 40, 1, 4)],
        });
      throw new Error(`Unexpected endpoint ${url}`);
    });
    const report = await core(true);
    expect(calls(FILTER)).toHaveLength(2);
    expect(calls(ROOM_TYPES)).toHaveLength(1);
    expect(calls(DAILY)).toHaveLength(1);
    expect(report.excludeSharedRoom42).toBe(true);
  });

  it("sanitizes discovery network errors and malformed JSON with Spanish filter context", async () => {
    http.mockRejectedValueOnce(new Error("network contains test-key"));
    const error = await core(true).catch(value => value as Error);
    expect(error).toBeInstanceOf(Error);
    if (!(error instanceof Error))
      throw new Error("Expected discovery to fail");
    expect(error.message).toContain(
      "No se puede excluir la habitación compartida 42"
    );
    expect(error.message).toContain("No se pudo conectar");
    expect(error.message).not.toContain("test-key");
    http.mockResolvedValueOnce(new Response("not json"));
    await expect(core(true)).rejects.toThrow("no JSON");
    expect(calls(DAILY)).toHaveLength(0);
  });

  it("applies the same included names to every annual request before parsing and summing", async () => {
    const original = http.getMockImplementation()!;
    http.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url !== DAILY) return original(url, init);
      const body = JSON.parse(String(init?.body));
      return json({
        year: Number(body.report_year),
        results: [
          daily(
            body.period_start,
            body.report_year === "2028" ? 12.34 : 45.67,
            2,
            body.report_year === "2028" ? 11 : 13
          ),
        ],
      });
    });
    const report = await service.fetchCloudbedsRevenueReport(
      "test-key",
      "99",
      {
        fromDate: "2028-12-31",
        toDate: "2029-01-01",
        groupBy: "year",
        excludeSharedRoom42: true,
      },
      { includeBreakdowns: false, now }
    );
    expect(calls(FILTER)).toHaveLength(1);
    expect(http.mock.calls[0][0]).toBe(FILTER);
    expect(bodies(DAILY)).toEqual([
      {
        report_year: "2028",
        period_start: "12-31",
        period_end: "12-31",
        grouping: "day",
        room_types: otherTypes,
      },
      {
        report_year: "2029",
        period_start: "01-01",
        period_end: "01-01",
        grouping: "day",
        room_types: otherTypes,
      },
    ]);
    expect(report.trend.map(row => row.startDate)).toEqual([
      "2028-12-31",
      "2029-01-01",
    ]);
    expect(report.trend.map(row => row.roomsAvailable)).toEqual([11, 13]);
    expect(report.totals).toEqual({
      roomRevenue: 58.01,
      roomsSold: 4,
      roomsAvailable: 24,
      adr: 58.01 / 4,
      revpar: 58.01 / 24,
      occupancy: (4 / 24) * 100,
    });
  });

  it("keeps missing official filtered capacity unavailable, without subtracting beds or using Occupancy", async () => {
    const original = http.getMockImplementation()!;
    http.mockImplementation(async (url: string, init?: RequestInit) =>
      url === DAILY
        ? json({
            year: 2027,
            results: [
              daily(input.fromDate, 40.01, 2),
              daily(input.toDate, 20, 1),
            ],
          })
        : original(url, init)
    );
    const report = await core(true);
    expect(report.totals).toEqual({
      roomRevenue: 60.01,
      roomsSold: 3,
      roomsAvailable: null,
      adr: 60.01 / 3,
      revpar: null,
      occupancy: null,
    });
    expect(report.trend.every(row => row.roomsAvailable === null)).toBe(true);
    expect(calls(`${BASE}/datasets`)).toHaveLength(0);
  });

  it("never retries an unfiltered POST after the upstream filtered report fails", async () => {
    const original = http.getMockImplementation()!;
    http.mockImplementation(async (url: string, init?: RequestInit) =>
      url === DAILY ? json({}, 500) : original(url, init)
    );
    await expect(core(true)).rejects.toThrow("HTTP 500");
    expect(calls(DAILY)).toHaveLength(1);
    expect(bodies(DAILY)[0].room_types).toEqual(otherTypes);
  });

  it("isolates full/filter/full cache and treats false and omission as the same key without changing optional report shape", async () => {
    const full = await core();
    const filtered = await core(true);
    const fullAgain = await core(false);
    expect(fullAgain.totals).toEqual(full.totals);
    expect(filtered.totals.roomRevenue).toBe(200.03);
    expect(full.totals.roomRevenue).toBe(500.1);
    expect(full).not.toHaveProperty("excludeSharedRoom42");
    expect(fullAgain.excludeSharedRoom42).toBe(false);
    filtered.totals.roomRevenue = -1;
    expect((await core(true)).totals.roomRevenue).toBe(200.03);
    expect(await core()).not.toHaveProperty("excludeSharedRoom42");
    expect(calls(FILTER)).toHaveLength(1);
    expect(calls(DAILY)).toHaveLength(2);
  });

  it("also preserves omission when the false variant originally populated the shared cache entry", async () => {
    expect((await core(false)).excludeSharedRoom42).toBe(false);
    expect(await core()).not.toHaveProperty("excludeSharedRoom42");
    expect(calls(DAILY)).toHaveLength(1);
    expect(calls(FILTER)).toHaveLength(0);
  });

  it("deduplicates pending requests within each selection without merging filtered and full callers", async () => {
    const original = http.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    http.mockImplementation(async (url: string, init?: RequestInit) => {
      await gate;
      return original(url, init);
    });
    const first = core();
    const filtered = core(true);
    const explicitFalse = core(false);
    const sameFiltered = core(true);
    await vi.waitFor(() => expect(http).toHaveBeenCalledTimes(2));
    expect(calls(FILTER)).toHaveLength(1);
    expect(calls(DAILY)).toHaveLength(1);
    release();
    const [fullReport, filteredReport, falseReport, secondFilteredReport] =
      await Promise.all([first, filtered, explicitFalse, sameFiltered]);
    expect(fullReport.totals.roomRevenue).toBe(500.1);
    expect(fullReport).not.toHaveProperty("excludeSharedRoom42");
    expect(falseReport.excludeSharedRoom42).toBe(false);
    expect(falseReport.totals).toEqual(fullReport.totals);
    expect(secondFilteredReport).toEqual(filteredReport);
    expect(filteredReport.totals.roomRevenue).toBe(200.03);
    expect(calls(FILTER)).toHaveLength(1);
    expect(calls(DAILY)).toHaveLength(2);
  });

  it("uses the existing two-minute report cache and rediscovers names after expiry", async () => {
    vi.useFakeTimers();
    await core(true);
    await vi.advanceTimersByTimeAsync(119_999);
    await core(true);
    expect(calls(FILTER)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await core(true);
    expect(calls(FILTER)).toHaveLength(2);
    expect(calls(DAILY)).toHaveLength(2);
  });

  it("shares the existing 12-second timeout for discovery and starts no daily POST after timeout", async () => {
    vi.useFakeTimers();
    http.mockImplementation(() => new Promise(() => {}));
    const rejected = expect(core(true)).rejects.toThrow(
      /No se puede excluir.*12 s/
    );
    await vi.advanceTimersByTimeAsync(12_000);
    await rejected;
    expect(calls(FILTER)).toHaveLength(1);
    expect(calls(FILTER)[0][1].signal.aborted).toBe(true);
    expect(calls(DAILY)).toHaveLength(0);
  });

  it("shares the global four-request concurrency limit between discovery and daily reports", async () => {
    const original = http.getMockImplementation()!;
    let active = 0;
    let maximum = 0;
    const releases: Array<() => void> = [];
    http.mockImplementation(async (url: string, init?: RequestInit) => {
      active++;
      maximum = Math.max(maximum, active);
      await new Promise<void>(resolve => releases.push(resolve));
      active--;
      return original(url, init);
    });
    const reports = Array.from({ length: 6 }, (_, i) =>
      service.fetchCloudbedsRevenueReport(
        `key-${i}`,
        "99",
        { ...input, excludeSharedRoom42: true },
        { includeBreakdowns: false, now }
      )
    );
    for (let wave = 0; wave < 3; wave++) {
      await vi.waitFor(() => expect(releases).toHaveLength(4));
      releases.splice(0).forEach(resolve => resolve());
    }
    await Promise.all(reports);
    expect(maximum).toBe(4);
    expect(calls(FILTER)).toHaveLength(6);
    expect(calls(DAILY)).toHaveLength(6);
  });

  it("uses the discovered Room Type CDF and OR equals on both optional breakdowns with the identical selection", async () => {
    const report = await service.fetchCloudbedsRevenueReport(
      "test-key",
      "99",
      { ...input, excludeSharedRoom42: true },
      { now }
    );
    const queries = bodies(`${BASE}/reports/query/data?format=raw&mode=Run`);
    expect(queries).toHaveLength(2);
    for (const body of queries) {
      expect(body.dataset_id).toBe(73);
      expect(body.property_ids).toEqual([99]);
      expect(body.filters).toEqual({
        and: [
          {
            cdf: { column: "official_stay", type: "default" },
            operator: "greater_than_or_equal",
            value: input.fromDate,
          },
          {
            cdf: { column: "official_stay", type: "default" },
            operator: "less_than_or_equal",
            value: input.toDate,
          },
          {
            cdf: { column: "official_kind", type: "default" },
            operator: "equals",
            value: "Physical",
          },
          {
            or: otherTypes.map(value => ({
              cdf: { column: "discovered_room_type_name", type: "default" },
              operator: "equals",
              value,
            })),
          },
        ],
      });
      expect(body.settings).toEqual({
        details: false,
        totals: false,
        transpose: false,
      });
    }
    expect(report.byRoomType[0]).toMatchObject({
      name: "Doble",
      roomRevenue: 71.23,
      roomsSold: 2,
      roomsAvailable: 5,
    });
    expect(report.byRoom[0]).toMatchObject({
      name: "101",
      roomTypeName: "Doble",
      roomRevenue: 71.23,
      roomsSold: 2,
      roomsAvailable: 5,
    });
    expect(report.totals.roomRevenue).toBe(200.03);
  });

  it("does not invent a Room Type column when metadata omits the required official CDF", async () => {
    const original = http.getMockImplementation()!;
    http.mockImplementation(async (url: string, init?: RequestInit) =>
      url === `${BASE}/datasets/73`
        ? json(metadata(["Room Type"]))
        : original(url, init)
    );
    const report = await service.fetchCloudbedsRevenueReport(
      "test-key",
      "99",
      { ...input, excludeSharedRoom42: true },
      { now }
    );
    expect(report.totals.roomRevenue).toBe(200.03);
    expect(report.byRoomType).toEqual([]);
    expect(report.byRoom).toEqual([]);
    expect(
      report.warnings.filter(warning =>
        warning.includes("CDF oficial Room Type")
      )
    ).toHaveLength(2);
    expect(
      calls(`${BASE}/reports/query/data?format=raw&mode=Run`)
    ).toHaveLength(0);
  });

  it("preserves the filtered core if optional Occupancy discovery fails", async () => {
    const original = http.getMockImplementation()!;
    http.mockImplementation(async (url: string, init?: RequestInit) =>
      url === `${BASE}/datasets` ? json({}, 403) : original(url, init)
    );
    const report = await service.fetchCloudbedsRevenueReport(
      "test-key",
      "99",
      { ...input, excludeSharedRoom42: true },
      { now }
    );
    expect(report.excludeSharedRoom42).toBe(true);
    expect(report.totals.roomRevenue).toBe(200.03);
    expect(report.totals.roomsAvailable).toBe(16);
    expect(report.byRoom).toEqual([]);
    expect(report.byRoomType).toEqual([]);
    expect(
      report.warnings.filter(warning =>
        warning.includes("desglose no disponible")
      )
    ).toHaveLength(2);
  });
});
