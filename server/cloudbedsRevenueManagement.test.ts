import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RevenueInput } from "../shared/revenueManagement";

const input: RevenueInput = {
  fromDate: "2027-01-01",
  toDate: "2027-01-02",
  groupBy: "day",
};
const now = new Date("2027-01-01T10:00:00Z");
const daily = (
  date: string,
  revenue = 100,
  sold = 2,
  capacity: number | undefined = 4
) => ({
  date,
  revenue,
  accommodations_booked: sold,
  occupancy: 50,
  ...(capacity === undefined ? {} : { capacity }),
});
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const fields = [
  ["Stay Date", "custom_stay", "Date"],
  ["Room ID", "custom_room_id", "Identifier"],
  ["Room Number", "custom_room_number", "String"],
  ["Room Type ID", "custom_type_id", "Identifier"],
  ["Room Type", "custom_type", "String"],
  ["Rooms Sold", "custom_sold", "Number"],
  ["Rooms Available", "custom_available", "Number"],
  ["Total Room Revenue", "custom_revenue", "Currency"],
  ["Assumed Assignment Flag", "custom_assumed", "Boolean"],
  ["Accommodation Kind", "custom_kind", "PickList"],
].map(([name, column, kind]) => ({ name, column, kind, type: "default" }));
const metadata = (omitted: string[] = []) => ({
  id: 42,
  cdfs: [
    {
      category: "Official",
      cdfs: fields.filter(field => !omitted.includes(field.name)),
    },
  ],
});
const field = (name: string) => fields.find(value => value.name === name)!;
function reportData(body: any, records?: unknown, index?: string[][]) {
  const room = body.group_rows[0].cdf.column === field("Room ID").column;
  const flag = body.group_rows.some(
    (group: any) => group.cdf.column === field("Assumed Assignment Flag").column
  );
  const defaultIndex = room
    ? [["r1"], ["101"], ["Doble"], ...(flag ? [["Yes"]] : [])]
    : [["t1"], ["Doble"], ...(flag ? [["Yes"]] : [])];
  const leaf = [300.05, 3, 8];
  const defaultRecords = room
    ? { r1: { "101": { Doble: flag ? { Yes: leaf } : leaf } } }
    : { t1: { Doble: flag ? { Yes: leaf } : leaf } };
  return {
    type: "Summary",
    headers: body.columns.map((col: any) => fieldByColumn(col.cdf.column).name),
    group_rows: body.group_rows.map(
      (group: any) => fieldByColumn(group.cdf.column).name
    ),
    group_columns: [],
    index: index ?? defaultIndex,
    records: records ?? defaultRecords,
    totals: {},
    aggregated_count: 8,
  };
}
const fieldByColumn = (column: string) =>
  fields.find(value => value.column === column)!;

describe("Cloudbeds Revenue Management HTTP service", () => {
  let service: typeof import("./cloudbedsRevenueManagement");
  let http: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    vi.resetModules();
    service = await import("./cloudbedsRevenueManagement");
    http = vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (url.includes("rooms_sold"))
        return json({
          year: Number(body.report_year),
          results: [daily(input.fromDate), daily(input.toDate, 200.05, 1, 4)],
        });
      if (url.endsWith("/datasets"))
        return json([
          { id: 42, name: "Occupancy" },
          { id: 1, name: "Financial" },
        ]);
      if (url.endsWith("/datasets/42")) return json(metadata());
      if (url.includes("reports/query/data")) return json(reportData(body));
      throw new Error("Unexpected endpoint");
    });
    vi.stubGlobal("fetch", http);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const core = (options: { now?: Date } = {}) =>
    service.fetchCloudbedsRevenueReport("test-key", "99", input, {
      includeBreakdowns: false,
      now,
      ...options,
    });

  it("uses the exact official daily endpoint, POST body and authentication; computes weighted KPIs", async () => {
    const report = await core();
    expect(http).toHaveBeenCalledTimes(1);
    const [url, init] = http.mock.calls[0];
    expect(url).toBe(
      "https://api.cloudbeds.com/datainsights/v1.1/classic_reports/production_reports/rooms_sold"
    );
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({
      "X-API-KEY": "test-key",
      "X-PROPERTY-ID": "99",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(init.body)).toEqual({
      report_year: "2027",
      period_start: "01-01",
      period_end: "01-02",
      grouping: "day",
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(report.totals).toEqual({
      roomRevenue: 300.05,
      roomsSold: 3,
      roomsAvailable: 8,
      adr: 300.05 / 3,
      revpar: 300.05 / 8,
      occupancy: 37.5,
    });
    expect(report.coverage.futureDays).toBe(1);
    expect(report.warnings.join(" ")).toContain("on-the-books");
    expect(report.trend.map(row => row.phase)).toEqual(["current", "future"]);
    expect(report.byRoom).toEqual([]);
  });
  it.each([
    ["MM-DD", "01-01", "01-02"],
    ["ISO timestamps", "2027-01-01T00:00:00Z", "2027-01-02T00:00:00.000Z"],
    ["SQL timestamps", "2027-01-01 00:00:00", "2027-01-02 13:45:59"],
    ["offset timestamps", "2027-01-01T00:00:00+14:00", "2027-01-02T23:00:00-12:00"],
    ["surrounding whitespace", " 2027-01-01 ", " 01-02 "],
  ])("normalizes %s to stay dates without changing daily KPIs", async (_format, first, second) => {
    http.mockResolvedValue(json({ year: 2027, results: [daily(first), daily(second, 200.05, 1, 4)] }));
    const report = await core();
    expect(report.trend.map(row => row.startDate)).toEqual([input.fromDate, input.toDate]);
    expect(report.coverage.missingDays).toEqual([]);
    expect(report.totals).toMatchObject({ roomRevenue: 300.05, roomsSold: 3, roomsAvailable: 8, occupancy: 37.5 });
  });
  it("uses each requested report year for month-day labels across years", async () => {
    http.mockImplementation(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      return json({ year: Number(body.report_year), results: [daily(body.period_start, 10)] });
    });
    const report = await service.fetchCloudbedsRevenueReport("key", "99", {
      fromDate: "2028-12-31", toDate: "2029-01-01", groupBy: "day",
    }, { includeBreakdowns: false, now });
    expect(report.trend.map(row => row.startDate)).toEqual(["2028-12-31", "2029-01-01"]);
    expect(report.totals.roomRevenue).toBe(20);
  });
  it("rejects duplicates after normalizing different date representations", async () => {
    http.mockResolvedValue(json({ year: 2027, results: [daily("01-01"), daily("2027-01-01T00:00:00Z")] }));
    await expect(core()).rejects.toThrow("días duplicados");
  });
  it.each(["02-29", "02-30", "2027-01-01T25:00:00Z", "2027-01-01 arbitrary text", "01/02/2027"])("still rejects invalid or ambiguous dates with the exact value: %s", async date => {
    http.mockResolvedValue(json({ year: 2027, results: [daily(date)] }));
    await expect(core()).rejects.toThrow(JSON.stringify(date));
  });
  it("splits a leap-year boundary into exact year-limited requests", async () => {
    const period: RevenueInput = {
      fromDate: "2028-12-31",
      toDate: "2029-01-01",
      groupBy: "year",
    };
    http.mockImplementation(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      return json({
        year: Number(body.report_year),
        results: [daily(`${body.report_year}-${body.period_start}`, 10)],
      });
    });
    const report = await service.fetchCloudbedsRevenueReport(
      "key",
      "99",
      period,
      { includeBreakdowns: false, now }
    );
    expect(http.mock.calls.map(([, init]) => JSON.parse(init.body))).toEqual([
      {
        report_year: "2028",
        period_start: "12-31",
        period_end: "12-31",
        grouping: "day",
      },
      {
        report_year: "2029",
        period_start: "01-01",
        period_end: "01-01",
        grouping: "day",
      },
    ]);
    expect(report.totals.roomRevenue).toBe(20);
    expect(report.trend).toHaveLength(2);
  });
  it("supports a real leap day and 1096 inclusive days without clipping to present dates", async () => {
    http.mockImplementation(async (_url: string, init: RequestInit) =>
      json({
        year: Number(JSON.parse(String(init.body)).report_year),
        results: [],
      })
    );
    const period: RevenueInput = {
      fromDate: "2028-01-01",
      toDate: "2030-12-31",
      groupBy: "month",
    };
    const report = await service.fetchCloudbedsRevenueReport(
      "key",
      "99",
      period,
      { includeBreakdowns: false, now }
    );
    expect(report.coverage.expectedDays).toBe(1096);
    expect(report.coverage.missingDays).toContain("2028-02-29");
    expect(http).toHaveBeenCalledTimes(3);
  });
  it("keeps missing capacity null even with official occupancy and reports missing-day coverage", async () => {
    http.mockResolvedValue(
      json({
        year: 2027,
        results: [
          {
            date: input.fromDate,
            revenue: 100,
            accommodations_booked: 2,
            occupancy: 50,
          },
        ],
      })
    );
    const report = await core();
    expect(report.trend[0].roomsAvailable).toBeNull();
    expect(report.trend[0].occupancy).toBeNull();
    expect(report.trend[0].revpar).toBeNull();
    expect(report.trend[0].adr).toBe(50);
    expect(report.totals.roomRevenue).toBeNull();
    expect(report.coverage.missingDays).toEqual([input.toDate]);
  });
  it("distinguishes genuine zero values and zero denominators", async () => {
    http.mockResolvedValue(
      json({
        year: 2027,
        results: [daily(input.fromDate, 0, 0, 0), daily(input.toDate, 0, 0, 0)],
      })
    );
    expect((await core()).totals).toEqual({
      roomRevenue: 0,
      roomsSold: 0,
      roomsAvailable: 0,
      adr: null,
      revpar: null,
      occupancy: null,
    });
  });
  it("allows negative room revenue adjustments at exact cents precision", async () => {
    http.mockResolvedValue(
      json({
        year: 2027,
        results: [daily(input.fromDate, -10.01), daily(input.toDate, 0.1)],
      })
    );
    expect((await core()).totals.roomRevenue).toBe(-9.91);
  });
  it.each([
    ["invalid calendar day", { fromDate: "2027-02-29" }],
    ["invalid month", { fromDate: "2027-13-01" }],
    ["format", { fromDate: "2027-1-01" }],
    ["reversed", { fromDate: "2027-01-03" }],
    ["range over 1096", { toDate: "2030-01-01" }],
    ["unsupported year", { fromDate: "1969-12-31", toDate: "1970-01-01" }],
    ["year over schema", { fromDate: "2200-01-01", toDate: "2200-01-01" }],
    ["group", { groupBy: "hour" }],
  ])("rejects %s before HTTP", async (_name, patch) => {
    await expect(
      service.fetchCloudbedsRevenueReport("key", "99", {
        ...input,
        ...patch,
      } as RevenueInput)
    ).rejects.toThrow();
    expect(http).not.toHaveBeenCalled();
  });
  it.each([
    ["wrong year", { year: 2026, results: [daily(input.fromDate)] }],
    ["year string", { year: "2027", results: [daily(input.fromDate)] }],
    ["missing results", { year: 2027 }],
    ["invalid row", { year: 2027, results: [null] }],
    [
      "duplicate date",
      { year: 2027, results: [daily(input.fromDate), daily(input.fromDate)] },
    ],
    ["out of range", { year: 2027, results: [daily("2027-01-03")] }],
    ["impossible date", { year: 2027, results: [daily("2027-02-30")] }],
    [
      "numeric string",
      { year: 2027, results: [{ ...daily(input.fromDate), revenue: "100" }] },
    ],
    [
      "null revenue",
      { year: 2027, results: [{ ...daily(input.fromDate), revenue: null }] },
    ],
    [
      "missing revenue",
      {
        year: 2027,
        results: [
          { date: input.fromDate, accommodations_booked: 2, occupancy: 50 },
        ],
      },
    ],
    [
      "fractional cents",
      { year: 2027, results: [daily(input.fromDate, 1.001)] },
    ],
    ["unsafe cents", { year: 2027, results: [daily(input.fromDate, 1e15)] }],
    [
      "fractional nights",
      { year: 2027, results: [daily(input.fromDate, 10, 1.2)] },
    ],
    [
      "negative nights",
      { year: 2027, results: [daily(input.fromDate, 10, -1)] },
    ],
    [
      "null capacity",
      { year: 2027, results: [{ ...daily(input.fromDate), capacity: null }] },
    ],
    [
      "missing occupancy",
      {
        year: 2027,
        results: [
          {
            date: input.fromDate,
            revenue: 10,
            accommodations_booked: 2,
            capacity: 4,
          },
        ],
      },
    ],
  ])(
    "rejects corrupt core: %s rather than inventing zero",
    async (_name, payload) => {
      http.mockResolvedValue(json(payload));
      await expect(core()).rejects.toThrow(/Cloudbeds/);
    }
  );
  it.each([401, 403, 429, 500])(
    "propagates actual HTTP %s and does not cache failures",
    async status => {
      http.mockResolvedValueOnce(json({ error: "secret remote text" }, status));
      await expect(core()).rejects.toThrow(`HTTP ${status}`);
      expect((await core()).totals.roomRevenue).toBe(300.05);
      expect(http).toHaveBeenCalledTimes(2);
    }
  );
  it("reports malformed JSON and network errors", async () => {
    http.mockResolvedValueOnce(new Response("not json"));
    await expect(core()).rejects.toThrow("no JSON");
    http.mockRejectedValueOnce(new Error("network includes test-key"));
    await expect(core()).rejects.toThrow("No se pudo conectar");
  });
  it("enforces a 12-second timeout even if the external mock never settles", async () => {
    vi.useFakeTimers();
    http.mockImplementation(() => new Promise(() => {}));
    const promise = core();
    const rejected = expect(promise).rejects.toThrow("12 s");
    await vi.advanceTimersByTimeAsync(12_000);
    await rejected;
    expect(http.mock.calls[0][1].signal.aborted).toBe(true);
  });
  it("deduplicates simultaneous requests and caches for exactly two minutes without exposing mutable cache", async () => {
    vi.useFakeTimers();
    const [first, second] = await Promise.all([core(), core()]);
    expect(http).toHaveBeenCalledTimes(1);
    expect(first).toEqual(second);
    first.totals.roomRevenue = -999;
    expect((await core()).totals.roomRevenue).toBe(300.05);
    await vi.advanceTimersByTimeAsync(119_999);
    await core();
    expect(http).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await core();
    expect(http).toHaveBeenCalledTimes(2);
  });
  it("separates cache by credential, property, period, grouping and breakdown option", async () => {
    await core();
    await service.fetchCloudbedsRevenueReport("another-key", "99", input, {
      includeBreakdowns: false,
      now,
    });
    await service.fetchCloudbedsRevenueReport("test-key", "98", input, {
      includeBreakdowns: false,
      now,
    });
    await service.fetchCloudbedsRevenueReport(
      "test-key",
      "99",
      { ...input, groupBy: "week" },
      { includeBreakdowns: false, now }
    );
    await service.fetchCloudbedsRevenueReport(
      "test-key",
      "99",
      { ...input, toDate: "2027-01-03" },
      { includeBreakdowns: false, now }
    );
    await service.fetchCloudbedsRevenueReport("test-key", "99", input, {
      includeBreakdowns: true,
      now,
    });
    expect(
      http.mock.calls.filter(([url]) => url.includes("rooms_sold"))
    ).toHaveLength(6);
  });
  it("bounds HTTP concurrency to four globally across distinct callers", async () => {
    let active = 0,
      maximum = 0;
    const releases: Array<() => void> = [];
    http.mockImplementation(async () => {
      active++;
      maximum = Math.max(maximum, active);
      await new Promise<void>(resolve => releases.push(resolve));
      active--;
      return json({
        year: 2027,
        results: [daily(input.fromDate), daily(input.toDate)],
      });
    });
    const promises = Array.from({ length: 12 }, (_, i) =>
      service.fetchCloudbedsRevenueReport(`key-${i}`, "99", input, {
        includeBreakdowns: false,
        now,
      })
    );
    for (let wave = 0; wave < 3; wave++) {
      await vi.waitFor(() => expect(releases).toHaveLength(4));
      releases.splice(0).forEach(resolve => resolve());
    }
    await Promise.all(promises);
    expect(maximum).toBe(4);
  });
  it("discovers Occupancy and uses only metadata CDFs, sums, stay dates, Physical filter and exact settings", async () => {
    const report = await service.fetchCloudbedsRevenueReport(
      "test-key",
      "99",
      input,
      { now }
    );
    expect(http).toHaveBeenCalledTimes(5);
    const queries = http.mock.calls.filter(([url]) =>
      url.includes("reports/query/data")
    );
    expect(queries).toHaveLength(2);
    for (const [url, init] of queries) {
      expect(url).toBe(
        "https://api.cloudbeds.com/datainsights/v1.1/reports/query/data?format=raw&mode=Run"
      );
      const body = JSON.parse(init.body);
      expect(body.property_ids).toEqual([99]);
      expect(body.dataset_id).toBe(42);
      expect(body.columns).toEqual(
        ["Total Room Revenue", "Rooms Sold", "Rooms Available"].map(name => ({
          cdf: { column: field(name).column, type: "default" },
          metrics: ["sum"],
        }))
      );
      expect(body.filters).toEqual({
        and: [
          {
            cdf: { column: "custom_stay", type: "default" },
            operator: "greater_than_or_equal",
            value: input.fromDate,
          },
          {
            cdf: { column: "custom_stay", type: "default" },
            operator: "less_than_or_equal",
            value: input.toDate,
          },
          {
            cdf: { column: "custom_kind", type: "default" },
            operator: "equals",
            value: "Physical",
          },
        ],
      });
      expect(body.settings).toEqual({
        details: false,
        totals: false,
        transpose: false,
      });
    }
    expect(report.byRoom[0]).toMatchObject({
      id: "r1",
      name: "101",
      roomTypeName: "Doble",
      roomRevenue: 300.05,
      roomsSold: 3,
      roomsAvailable: 8,
      assumedAssignment: true,
    });
    expect(report.byRoomType[0]).toMatchObject({
      id: "t1",
      name: "Doble",
      occupancy: 37.5,
    });
    expect(
      report.warnings.filter(value => value.includes("asignaciones estimadas"))
    ).toHaveLength(2);
  });
  it("keeps independently obtained breakdown revenue, never distributing the core total", async () => {
    http.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes("rooms_sold"))
        return json({
          year: 2027,
          results: [daily(input.fromDate, 900), daily(input.toDate, 900)],
        });
      if (url.endsWith("/datasets"))
        return json([{ id: 42, name: "Occupancy" }]);
      if (url.endsWith("/42")) return json(metadata());
      return json(reportData(JSON.parse(String(init?.body))));
    });
    const report = await service.fetchCloudbedsRevenueReport(
      "key",
      "99",
      input,
      { now }
    );
    expect(report.totals.roomRevenue).toBe(1800);
    expect(report.byRoom[0].roomRevenue).toBe(300.05);
  });
  it("aggregates Yes/No assignment subgroups once and calculates metrics from their sums", async () => {
    const original = http.getMockImplementation()!;
    http.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!url.includes("query/data")) return original(url, init);
      const body = JSON.parse(String(init?.body));
      const room = body.group_rows[0].cdf.column === "custom_room_id";
      const record = room
        ? {
            r1: {
              "101": { Doble: { Yes: [100.01, 1, 2], No: [200.04, 2, 6] } },
            },
          }
        : { t1: { Doble: { Yes: [100.01, 1, 2], No: [200.04, 2, 6] } } };
      const indices = room
        ? [["r1"], ["101"], ["Doble"], ["Yes", "No"]]
        : [["t1"], ["Doble"], ["Yes", "No"]];
      return json(reportData(body, record, indices));
    });
    const report = await service.fetchCloudbedsRevenueReport(
      "key",
      "99",
      input,
      { now }
    );
    expect(report.byRoom).toHaveLength(1);
    expect(report.byRoom[0]).toMatchObject({
      roomRevenue: 300.05,
      roomsAvailable: 8,
      assumedAssignment: true,
      occupancy: 37.5,
    });
  });
  it("supports explicit JSON tuple keys and CDF-keyed sum metrics", async () => {
    const original = http.getMockImplementation()!;
    http.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!url.includes("query/data")) return original(url, init);
      const body = JSON.parse(String(init?.body));
      const room = body.group_rows[0].cdf.column === "custom_room_id";
      const labels = room
        ? ["r1", "101", "Doble", "Yes"]
        : ["t1", "Doble", "Yes"];
      const records = {
        [JSON.stringify(labels)]: {
          custom_revenue: { sum: 12.34 },
          custom_sold: { sum: 1 },
          custom_available: { sum: 2 },
        },
      };
      const response = reportData(body, records);
      response.headers = body.columns.map((column: any) => ({
        cdf: column.cdf,
        metrics: ["sum"],
      }));
      return json(response);
    });
    expect(
      (await service.fetchCloudbedsRevenueReport("key", "99", input, { now }))
        .byRoom[0].roomRevenue
    ).toBe(12.34);
  });
  it("supports unequivocal numeric-keyed tuple-per-row indices", async () => {
    const original = http.getMockImplementation()!;
    http.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!url.includes("query/data")) return original(url, init);
      const body = JSON.parse(String(init?.body));
      const room = body.group_rows[0].cdf.column === "custom_room_id";
      const labels = room
        ? ["r1", "101", "Doble", "Yes"]
        : ["t1", "Doble", "Yes"];
      return json(reportData(body, { "0": [20, 1, 2] }, [labels]));
    });
    expect(
      (await service.fetchCloudbedsRevenueReport("key", "99", input, { now }))
        .byRoom[0].roomRevenue
    ).toBe(20);
  });
  it.each([
    "RoomRate only",
    "dataset missing",
    "metadata forbidden",
    "duplicate CDF",
  ])("preserves core with separate warnings when %s", async mode => {
    const original = http.getMockImplementation()!;
    http.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/datasets") && mode === "dataset missing")
        return json([{ id: 7, name: "Bed Occupancy" }]);
      if (url.endsWith("/42")) {
        if (mode === "metadata forbidden") return json({}, 403);
        const value = metadata(
          mode === "RoomRate only" ? ["Total Room Revenue"] : []
        );
        if (mode === "RoomRate only")
          value.cdfs[0].cdfs.push({
            name: "Room Rate",
            column: "rate",
            kind: "Currency",
            type: "default",
          });
        if (mode === "duplicate CDF")
          value.cdfs[0].cdfs.push({
            ...field("Rooms Sold"),
            column: "other_sold",
          });
        return json(value);
      }
      return original(url, init);
    });
    const report = await service.fetchCloudbedsRevenueReport(
      "key",
      "99",
      input,
      { now }
    );
    expect(report.totals.roomRevenue).toBe(300.05);
    expect(report.byRoom).toEqual([]);
    expect(report.byRoomType).toEqual([]);
    expect(
      report.warnings.some(value =>
        value.startsWith("Habitaciones: desglose no disponible")
      )
    ).toBe(true);
    expect(
      report.warnings.some(value =>
        value.startsWith("Tipos de habitación: desglose no disponible")
      )
    ).toBe(true);
  });
  it.each([
    "unknown headers",
    "wrong group",
    "unknown index",
    "ambiguous separator",
    "null metric",
    "fractional cents",
    "missing count",
    "run ceiling",
    "over ceiling",
    "pagination",
    "truncated",
    "empty partial",
    "duplicate indices",
    "missing indexed row",
    "empty branch",
    "contradictory header metric",
  ])(
    "rejects a partial/ambiguous room breakdown: %s, while preserving room types and core",
    async mode => {
      const original = http.getMockImplementation()!;
      http.mockImplementation(async (url: string, init?: RequestInit) => {
        if (!url.includes("query/data")) return original(url, init);
        const body = JSON.parse(String(init?.body));
        const response: any = reportData(body);
        if (body.group_rows[0].cdf.column === "custom_room_id") {
          if (mode === "unknown headers") response.headers[0] = "Total Revenue";
          if (mode === "wrong group")
            response.group_rows[0] = "Booking Room ID";
          if (mode === "unknown index") response.index[0] = ["wrong-room"];
          if (mode === "ambiguous separator")
            response.records = { "r1|101|Doble|Yes": [300, 3, 8] };
          if (mode === "null metric")
            response.records.r1["101"].Doble.Yes[0] = null;
          if (mode === "fractional cents")
            response.records.r1["101"].Doble.Yes[0] = 0.001;
          if (mode === "missing count") delete response.aggregated_count;
          if (mode === "run ceiling") response.aggregated_count = 12000;
          if (mode === "over ceiling") response.aggregated_count = 12001;
          if (mode === "pagination") response.next_page = "cursor";
          if (mode === "truncated") response.truncated = true;
          if (mode === "empty partial") response.records = {};
          if (mode === "duplicate indices") response.index[0].push("r1");
          if (mode === "missing indexed row") response.index[0].push("r2");
          if (mode === "empty branch") {
            response.index[0].push("r2");
            response.records.r2 = {};
          }
          if (mode === "contradictory header metric")
            response.headers[0] = {
              cdf: { column: "custom_revenue", type: "default" },
              metric: "mean",
            };
        }
        return json(response);
      });
      const report = await service.fetchCloudbedsRevenueReport(
        "key",
        "99",
        input,
        { now }
      );
      expect(report.totals.roomRevenue).toBe(300.05);
      expect(report.byRoomType).toHaveLength(1);
      expect(report.byRoom).toEqual([]);
      expect(
        report.warnings.some(value =>
          value.startsWith("Habitaciones: desglose no disponible")
        )
      ).toBe(true);
      expect(
        report.warnings.some(value =>
          value.startsWith("Tipos de habitación: desglose no disponible")
        )
      ).toBe(false);
    }
  );
  it("does not assume missing assignment data false and warns about absent physical-filter CDF", async () => {
    const original = http.getMockImplementation()!;
    http.mockImplementation(async (url: string, init?: RequestInit) =>
      url.endsWith("/42")
        ? json(metadata(["Assumed Assignment Flag", "Accommodation Kind"]))
        : original(url, init)
    );
    const report = await service.fetchCloudbedsRevenueReport(
      "key",
      "99",
      input,
      { now }
    );
    expect(report.byRoom[0]).not.toHaveProperty("assumedAssignment");
    expect(report.warnings.join(" ")).toContain("su ausencia no significa");
    expect(report.warnings.join(" ")).toContain("filtro físico");
    const query = http.mock.calls.find(([url]) => url.includes("query/data"))!;
    expect(JSON.parse(query[1].body).filters.and).toHaveLength(2);
  });
  it("rejects missing or invalid credentials without external calls", async () => {
    await expect(
      service.fetchCloudbedsRevenueReport(" ", "99", input)
    ).rejects.toThrow("credenciales");
    await expect(
      service.fetchCloudbedsRevenueReport("key", "n/a", input)
    ).rejects.toThrow("identificador");
    expect(http).not.toHaveBeenCalled();
  });
});
