import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import {
  hostelForecastReferenceDate,
  isFutureHostelForecastMonth,
} from "../shared/hostelForecastMonth";
import { appRouter } from "./routers";
import { fetchCloudbedsMonthlyForecast } from "./cloudbedsMonthlyForecast";
import type { TrpcContext } from "./_core/context";

vi.mock("./cloudbedsMonthlyForecast", () => ({
  fetchCloudbedsMonthlyForecast: vi.fn(),
}));

const now = new Date("2027-01-31T12:00:00.000Z");

function caller(role: string | null) {
  return appRouter.createCaller({
    user: role ? { id: 1, role } : null,
    req: { headers: {} },
    res: {},
  } as TrpcContext);
}

describe("hostel forecast month", () => {
  it.each([
    [2027, 1],
    [2026, 12],
    [2028, 2],
    [2027, 0],
    [2027, 13],
    [2027.5, 2],
    [2027, 2.5],
  ])("rechaza %s-%s como mes no futuro válido", (year, month) => {
    expect(isFutureHostelForecastMonth(year, month, now)).toBe(false);
    expect(() => hostelForecastReferenceDate(year, month, now)).toThrow(
      "mes de previsión debe ser un mes futuro",
    );
  });

  it.each([2, 11, 12])("admite el mes futuro %s del año actual", month => {
    expect(isFutureHostelForecastMonth(2027, month, now)).toBe(true);
  });

  it("aplica los límites del año de Madrid", () => {
    const beforeMadridNewYear = new Date("2026-12-31T22:59:59.999Z");
    const afterMadridNewYear = new Date("2026-12-31T23:00:00.000Z");
    expect(isFutureHostelForecastMonth(2026, 12, beforeMadridNewYear)).toBe(false);
    expect(isFutureHostelForecastMonth(2027, 1, beforeMadridNewYear)).toBe(false);
    expect(isFutureHostelForecastMonth(2027, 1, afterMadridNewYear)).toBe(false);
    expect(isFutureHostelForecastMonth(2027, 2, afterMadridNewYear)).toBe(true);
  });

  it("construye la fecha de referencia al mediodía UTC del primer día", () => {
    expect(hostelForecastReferenceDate(2027, 12, now).toISOString()).toBe(
      "2027-12-01T12:00:00.000Z",
    );
  });
});

describe("dashboard.hostelMonthlyForecast", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CLOUDBEDS_API_KEY", "cloudbeds_test_key");
    vi.stubEnv("CLOUDBEDS_PROPERTY_ID", "property-7");
    vi.setSystemTime(now);
    vi.mocked(fetchCloudbedsMonthlyForecast).mockResolvedValue({
      asOfDate: "2027-12-01",
      month: "2027-12",
      total: 123,
      updatedAt: "2027-01-31T23:30:00.000Z",
    });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("mantiene la llamada original de dos argumentos sin input", async () => {
    await caller("admin").dashboard.hostelMonthlyForecast();
    expect(fetchCloudbedsMonthlyForecast).toHaveBeenCalledWith(
      "cloudbeds_test_key",
      "property-7",
    );
  });

  it("pasa la referencia del mes solicitado", async () => {
    await caller("admin").dashboard.hostelMonthlyForecast({ year: 2027, month: 12 });
    expect(fetchCloudbedsMonthlyForecast).toHaveBeenCalledWith(
      "cloudbeds_test_key",
      "property-7",
      new Date("2027-12-01T12:00:00Z"),
    );
  });

  it.each(["user", "housekeeping", "tablet"])("deniega a %s", async role => {
    await expect(caller(role).dashboard.hostelMonthlyForecast({ year: 2027, month: 12 }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(fetchCloudbedsMonthlyForecast).not.toHaveBeenCalled();
  });

  it("deniega sin autenticación", async () => {
    await expect(caller(null).dashboard.hostelMonthlyForecast({ year: 2027, month: 12 }))
      .rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(fetchCloudbedsMonthlyForecast).not.toHaveBeenCalled();
  });

  it.each([
    { year: 2027, month: 1 },
    { year: 2028, month: 12 },
    { year: 2027, month: 13 },
  ])("devuelve BAD_REQUEST para input no admisible %#", async input => {
    await expect(caller("admin").dashboard.hostelMonthlyForecast(input as { year: number; month: number }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(fetchCloudbedsMonthlyForecast).not.toHaveBeenCalled();
  });
});
