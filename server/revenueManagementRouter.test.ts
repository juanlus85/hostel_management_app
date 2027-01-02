import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "./_core/context";
import type { RevenueInput } from "../shared/revenueManagement";

const input: RevenueInput = {
  fromDate: "2027-01-01",
  toDate: "2027-01-02",
  groupBy: "week",
};
function context(role: string | null): TrpcContext {
  return {
    req: { headers: {} },
    res: {},
    user:
      role === null
        ? null
        : { id: 1, role, openId: "test", name: "Test administrator" },
  } as unknown as TrpcContext;
}
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status });

describe("revenueManagementRouter caller (real HTTP service, no DB)", () => {
  let revenueManagementRouter: (typeof import("./revenueManagementRouter"))["revenueManagementRouter"];
  let http: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    vi.resetModules();
    vi.stubEnv("CLOUDBEDS_API_KEY", "router-test-api-key");
    vi.stubEnv("CLOUDBEDS_PROPERTY_ID", "123");
    ({ revenueManagementRouter } = await import("./revenueManagementRouter"));
    http = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/filter_values/room_type")) return json({ filter_values: ["Doble", "Bed in 3-Bed Mixed Dormitory Room"] });
      if (url.endsWith("/datasets")) return json([], 403);
      const body = JSON.parse(String(init?.body));
      const date = `${body.report_year}-${body.period_start}`;
      return json({
        year: Number(body.report_year),
        results: [
          {
            date,
            accommodations_booked: 2,
            revenue: 150.05,
            occupancy: 50,
            capacity: 4,
          },
        ],
      });
    });
    vi.stubGlobal("fetch", http);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("allows an administrator to get the real report and separately degrades denied breakdown permissions", async () => {
    const report = await revenueManagementRouter
      .createCaller(context("admin"))
      .getReport(input);
    expect(report.fromDate).toBe(input.fromDate);
    expect(report.groupBy).toBe("week");
    expect(report.trend[0].roomRevenue).toBeNull(); // Only one of the requested two days was returned.
    expect(report.coverage.coveredDays).toBe(1);
    expect(
      report.warnings.filter(value => value.includes("desglose no disponible"))
    ).toHaveLength(2);
    expect(http).toHaveBeenCalledTimes(2);
    expect(http.mock.calls[0][1].headers).toMatchObject({
      "X-API-KEY": "router-test-api-key",
      "X-PROPERTY-ID": "123",
    });
  });
  it("accepts the room-42 filter only for the complete report and sends exact official room types", async () => {
    const report = await revenueManagementRouter.createCaller(context("admin")).getReport({
      ...input, toDate: input.fromDate, excludeSharedRoom42: true,
    });
    expect(report.excludeSharedRoom42).toBe(true);
    expect(report.totals.roomRevenue).toBe(150.05);
    expect(report.totals.roomsAvailable).toBe(4);
    const [, post] = http.mock.calls.find(([, init]) => init?.method === "POST")!;
    expect(JSON.parse(post.body).room_types).toEqual(["Doble"]);
    expect(http.mock.calls.filter(([url]) => url.endsWith("/filter_values/room_type"))).toHaveLength(1);
  });
  it.each(["user", "employee", "tablet"])(
    "forbids role %s before HTTP for both procedures",
    async role => {
      const caller = revenueManagementRouter.createCaller(context(role));
      await expect(caller.getReport(input)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(caller.summary()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(caller.previousYearSummary()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(http).not.toHaveBeenCalled();
    }
  );
  it("requires authentication for both procedures", async () => {
    const caller = revenueManagementRouter.createCaller(context(null));
    await expect(caller.getReport(input)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(caller.summary()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(caller.previousYearSummary()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(http).not.toHaveBeenCalled();
  });
  it.each([
    { fromDate: "2027-02-29" },
    { fromDate: "2027-1-01" },
    { toDate: "2026-12-31" },
    { toDate: "2030-01-01" },
    { fromDate: "1969-12-31" },
    { toDate: "2200-01-01" },
    { groupBy: "hour" },
    { excludeSharedRoom42: "true" },
    { excludeSharedRoom42: 1 },
  ])("returns BAD_REQUEST for invalid period %j", async patch => {
    await expect(
      revenueManagementRouter
        .createCaller(context("admin"))
        .getReport({ ...input, ...patch } as RevenueInput)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(http).not.toHaveBeenCalled();
  });
  it("rejects unexpected input fields with BAD_REQUEST", async () => {
    await expect(
      revenueManagementRouter
        .createCaller(context("admin"))
        .getReport({ ...input, propertyId: "999" } as RevenueInput)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(http).not.toHaveBeenCalled();
  });
  it.each([
    ["CLOUDBEDS_API_KEY", ""],
    ["CLOUDBEDS_API_KEY", " "],
    ["CLOUDBEDS_PROPERTY_ID", ""],
    ["CLOUDBEDS_PROPERTY_ID", "not-an-id"],
    ["CLOUDBEDS_PROPERTY_ID", "0"],
    ["CLOUDBEDS_PROPERTY_ID", "9007199254740992"],
  ])(
    "returns PRECONDITION_FAILED for invalid credential %s=%s",
    async (name, value) => {
      vi.stubEnv(name, value);
      const caller = revenueManagementRouter.createCaller(context("admin"));
      await expect(caller.getReport(input)).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      await expect(caller.summary()).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      await expect(caller.previousYearSummary()).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
      });
      expect(http).not.toHaveBeenCalled();
    }
  );
  it("validates input before missing credential checks", async () => {
    vi.stubEnv("CLOUDBEDS_API_KEY", "");
    await expect(
      revenueManagementRouter
        .createCaller(context("admin"))
        .getReport({ ...input, fromDate: "invalid" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
  it("summary uses the full current Madrid civil month with no input and never requests datasets or breakdowns", async () => {
    vi.useFakeTimers();
    // UTC is still January; Madrid is already February.
    vi.setSystemTime(new Date("2027-01-31T23:30:00Z"));
    const report = await revenueManagementRouter
      .createCaller(context("admin"))
      .summary();
    expect(report.fromDate).toBe("2027-02-01");
    expect(report.toDate).toBe("2027-02-28");
    expect(report.groupBy).toBe("day");
    expect(report.asOfDate).toBe("2027-02-01");
    expect(report.byRoom).toEqual([]);
    expect(report.byRoomType).toEqual([]);
    expect(http).toHaveBeenCalledTimes(1);
    expect(JSON.parse(http.mock.calls[0][1].body)).toEqual({
      report_year: "2027",
      period_start: "02-01",
      period_end: "02-28",
      grouping: "day",
    });
    expect(http.mock.calls.every(([url]) => url.includes("rooms_sold"))).toBe(
      true
    );
  });
  it("summary leap February includes 29 dates", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2028-02-10T10:00:00Z"));
    const report = await revenueManagementRouter
      .createCaller(context("admin"))
      .summary();
    expect(report.toDate).toBe("2028-02-29");
    expect(report.coverage.expectedDays).toBe(29);
  });
  it.each([
    ["2027-01-01T12:00:00Z", "2026-01-01", "2026-01-31"],
    ["2027-01-31T23:30:00Z", "2026-02-01", "2026-02-28"],
    ["2028-02-29T12:00:00Z", "2027-02-01", "2027-02-28"],
    ["2029-02-10T12:00:00Z", "2028-02-01", "2028-02-29"],
  ])("previousYearSummary uses the complete prior-year month for %s", async (now, fromDate, toDate) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(now));
    const report = await revenueManagementRouter.createCaller(context("admin")).previousYearSummary();
    expect(report.fromDate).toBe(fromDate);
    expect(report.toDate).toBe(toDate);
    expect(report.byRoom).toEqual([]);
    expect(report.byRoomType).toEqual([]);
    expect(http).toHaveBeenCalledTimes(1);
    expect(JSON.parse(http.mock.calls[0][1].body)).toEqual({
      report_year: fromDate.slice(0, 4),
      period_start: fromDate.slice(5),
      period_end: toDate.slice(5),
      grouping: "day",
    });
  });
  it("keeps current and historical summary caches independent and reusable", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-15T10:00:00Z"));
    const caller = revenueManagementRouter.createCaller(context("admin"));
    const current = await caller.summary();
    const previous = await caller.previousYearSummary();
    expect(current.fromDate).toBe("2027-01-01");
    expect(previous.fromDate).toBe("2026-01-01");
    await caller.summary();
    await caller.previousYearSummary();
    expect(http).toHaveBeenCalledTimes(2);
  });
  it("a historical HTTP error does not affect the successful current summary", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-15T10:00:00Z"));
    const caller = revenueManagementRouter.createCaller(context("admin"));
    const current = await caller.summary();
    http.mockResolvedValue(json({}, 403));
    await expect(caller.previousYearSummary()).rejects.toMatchObject({ code: "BAD_GATEWAY" });
    expect(await caller.summary()).toEqual(current);
    expect(http).toHaveBeenCalledTimes(2);
  });
  it.each([401, 403, 429, 500])(
    "maps core HTTP %s to BAD_GATEWAY, never successful zeros",
    async status => {
      http.mockResolvedValue(json({ error: "remote secret" }, status));
      await expect(
        revenueManagementRouter.createCaller(context("admin")).getReport(input)
      ).rejects.toMatchObject({
        code: "BAD_GATEWAY",
        message: expect.stringContaining(`HTTP ${status}`),
      });
      expect(http).toHaveBeenCalledTimes(1);
    }
  );
  it("maps invalid upstream data to BAD_GATEWAY without leaking raw payload or credentials", async () => {
    http.mockResolvedValue(json({ secret: "router-test-api-key" }));
    const caller = revenueManagementRouter.createCaller(context("admin"));
    await expect(caller.getReport(input)).rejects.toMatchObject({
      code: "BAD_GATEWAY",
      message: expect.not.stringContaining("router-test-api-key"),
    });
  });
  it("summary and getReport use separate caches so a summary cannot suppress breakdown requests", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-15T10:00:00Z"));
    const caller = revenueManagementRouter.createCaller(context("admin"));
    await caller.summary();
    await caller.getReport({
      fromDate: "2027-01-01",
      toDate: "2027-01-31",
      groupBy: "day",
    });
    expect(
      http.mock.calls.filter(([url]) => url.includes("rooms_sold"))
    ).toHaveLength(2);
    expect(
      http.mock.calls.filter(([url]) => url.endsWith("/datasets"))
    ).toHaveLength(1);
  });
});
