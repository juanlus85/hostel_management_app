import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import {
  hostelForecastReferenceDate,
  isHostelForecastMonth,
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
    [2026, 12],
    [2028, 2],
    [2027, 0],
    [2027, 13],
    [2027.5, 2],
    [2027, 2.5],
  ])("rechaza %s-%s como mes de previsión no válido", (year, month) => {
    expect(isHostelForecastMonth(year, month, now)).toBe(false);
    expect(() => hostelForecastReferenceDate(year, month, now)).toThrow(
      "mes en curso o un mes futuro",
    );
  });

  it.each([1, 2, 11, 12])("admite el mes actual o futuro %s del año actual", month => {
    expect(isHostelForecastMonth(2027, month, now)).toBe(true);
  });

  it("excluye los meses pasados del mismo año", () => {
    const march = new Date("2027-03-15T12:00:00Z");
    expect(isHostelForecastMonth(2027, 2, march)).toBe(false);
    expect(() => hostelForecastReferenceDate(2027, 2, march)).toThrow();
    expect(isHostelForecastMonth(2027, 3, march)).toBe(true);
    expect(isHostelForecastMonth(2027, 4, march)).toBe(true);
  });

  it("aplica los límites del año de Madrid", () => {
    const beforeMadridNewYear = new Date("2026-12-31T22:59:59.999Z");
    const afterMadridNewYear = new Date("2026-12-31T23:00:00.000Z");
    expect(isHostelForecastMonth(2026, 12, beforeMadridNewYear)).toBe(true);
    expect(isHostelForecastMonth(2027, 1, beforeMadridNewYear)).toBe(false);
    expect(isHostelForecastMonth(2026, 12, afterMadridNewYear)).toBe(false);
    expect(isHostelForecastMonth(2027, 1, afterMadridNewYear)).toBe(true);
    expect(isHostelForecastMonth(2027, 2, afterMadridNewYear)).toBe(true);
    expect(hostelForecastReferenceDate(2027, 1, afterMadridNewYear)).toEqual(afterMadridNewYear);
  });

  it("usa hoy, no el primer día del mes, para la previsión del mes en curso", () => {
    expect(hostelForecastReferenceDate(2027, 1, now)).toEqual(now);
  });

  it("construye la fecha futura al mediodía UTC del primer día", () => {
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
  afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

  it("mantiene la llamada original de dos argumentos sin input", async () => {
    await caller("admin").dashboard.hostelMonthlyForecast();
    expect(fetchCloudbedsMonthlyForecast).toHaveBeenCalledWith(
      "cloudbeds_test_key", "property-7",
    );
  });

  it("consulta el mes en curso con la fecha actual del dashboard", async () => {
    await caller("admin").dashboard.hostelMonthlyForecast({ year: 2027, month: 1 });
    expect(fetchCloudbedsMonthlyForecast).toHaveBeenCalledWith(
      "cloudbeds_test_key", "property-7", now,
    );
  });

  it("pasa la referencia del mes futuro solicitado", async () => {
    await caller("admin").dashboard.hostelMonthlyForecast({ year: 2027, month: 12 });
    expect(fetchCloudbedsMonthlyForecast).toHaveBeenCalledWith(
      "cloudbeds_test_key", "property-7", new Date("2027-12-01T12:00:00Z"),
    );
  });

  it.each(["user", "housekeeping", "tablet"])("deniega a %s", async role => {
    await expect(caller(role).dashboard.hostelMonthlyForecast({ year: 2027, month: 1 }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(fetchCloudbedsMonthlyForecast).not.toHaveBeenCalled();
  });

  it("deniega sin autenticación", async () => {
    await expect(caller(null).dashboard.hostelMonthlyForecast({ year: 2027, month: 1 }))
      .rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(fetchCloudbedsMonthlyForecast).not.toHaveBeenCalled();
  });

  it.each([
    { year: 2026, month: 12 },
    { year: 2028, month: 12 },
    { year: 2027, month: 13 },
  ])("devuelve BAD_REQUEST para input no admisible %#", async input => {
    await expect(caller("admin").dashboard.hostelMonthlyForecast(input))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(fetchCloudbedsMonthlyForecast).not.toHaveBeenCalled();
  });
});
