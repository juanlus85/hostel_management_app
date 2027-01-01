import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MonthlyCashBusinessCard } from "../client/src/components/MonthlyCashDashboard";
import { buildMonthlyCashComparison } from "../shared/monthlyCashComparison";
import { appRouter } from "./routers";
import * as db from "./db";
import { fetchCloudbedsMonthlyForecast } from "./cloudbedsMonthlyForecast";
import type { TrpcContext } from "./_core/context";

vi.mock("./db", async original => ({
  ...await original<typeof import("./db")>(),
  getDashboardMonthlyCashComparison: vi.fn(),
}));
vi.mock("./cloudbedsMonthlyForecast", () => ({ fetchCloudbedsMonthlyForecast: vi.fn() }));

function caller(role: string | null) {
  return appRouter.createCaller({
    user: role ? { id: 1, role } : null,
    req: { headers: {} }, res: {},
  } as TrpcContext);
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllEnvs());

// Importes de fixture exclusivamente para probar reglas y presentación.
const data = () => buildMonthlyCashComparison("2026-12-17", [
  { date: "2026-12-17", businessType: "hostel", zReading: "9278", status: "closed" },
  { date: "2026-12-17", businessType: "tienda", zReading: "2500", status: "closed" },
], [
  { id: 1, year: 2025, month: 12, businessType: "hostel", totalZ: "10000" },
  { id: 2, year: 2024, month: 12, businessType: "hostel", totalZ: "8000" },
  { id: 3, year: 2023, month: 12, businessType: "hostel", totalZ: "0" },
]);

describe("Dashboard: comparativo mensual administrativo", () => {
  it("permite al administrador obtener ambos negocios en una consulta", async () => {
    vi.mocked(db.getDashboardMonthlyCashComparison).mockResolvedValue(data());
    expect(await caller("admin").dashboard.monthlyCashComparison()).toEqual(data());
    expect(db.getDashboardMonthlyCashComparison).toHaveBeenCalledOnce();
  });

  it.each(["user", "housekeeping", "tablet"])("deniega el acceso a %s sin consultar las cajas", async role => {
    await expect(caller(role).dashboard.monthlyCashComparison()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.getDashboardMonthlyCashComparison).not.toHaveBeenCalled();
  });

  it("deniega el acceso sin sesión", async () => {
    await expect(caller(null).dashboard.monthlyCashComparison()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(db.getDashboardMonthlyCashComparison).not.toHaveBeenCalled();
  });

  it("no sustituye un fallo de lectura por datos de importe cero", async () => {
    vi.mocked(db.getDashboardMonthlyCashComparison).mockRejectedValue(new Error("Base de datos no disponible"));
    await expect(caller("admin").dashboard.monthlyCashComparison()).rejects.toThrow("Base de datos no disponible");
  });

  it("muestra fecha, importes, cinco años y variaciones positivas y negativas", () => {
    const result = data();
    const html = renderToStaticMarkup(createElement(MonthlyCashBusinessCard, {
      business: "hostel", data: result.hostel, asOfDate: result.asOfDate, mode: "month",
    }));
    expect(html).toContain("Acumulado mensual Hostel");
    expect(html).toContain("17/12/2026");
    expect(html).toContain("9278");
    for (const year of [2021, 2022, 2023, 2024, 2025, 2026]) expect(html).toContain(String(year));
    expect(html).toContain("-7,22");
    expect(html).toContain("15,98");
    expect(html).toContain("Histórico mensual");
    expect(html).toContain("Base cero");
    expect(html).toContain("Sin datos");
  });

  it.each([
    ["hostel", "month"], ["hostel", "through-day"],
    ["tienda", "month"], ["tienda", "through-day"],
  ] as const)("ordena %s en %s desde el año actual al más antiguo", (business, mode) => {
    const result = data();
    const html = renderToStaticMarkup(createElement(MonthlyCashBusinessCard, {
      business, data: result[business], asOfDate: result.asOfDate, mode,
    }));
    const displayedYears = [...html.matchAll(/<p class="text-sm font-semibold">(\d{4})/g)]
      .map(match => Number(match[1]));
    expect(displayedYears).toEqual([2026, 2025, 2024, 2023, 2022, 2021]);
    expect(result[business].years.map(row => row.year)).toEqual([2021, 2022, 2023, 2024, 2025]);
  });

  it("no presenta históricos mensuales como si fueran diarios disponibles", () => {
    const result = data();
    const html = renderToStaticMarkup(createElement(MonthlyCashBusinessCard, {
      business: "hostel", data: result.hostel, asOfDate: result.asOfDate, mode: "through-day",
    }));
    expect(html).not.toContain("10000");
    expect(html).not.toContain("-7,22");
    expect(html).toContain("Sin datos");
  });

  it("mantiene Tienda separada de Hostel", () => {
    const result = data();
    const html = renderToStaticMarkup(createElement(MonthlyCashBusinessCard, {
      business: "tienda", data: result.tienda, asOfDate: result.asOfDate, mode: "month",
    }));
    expect(html).toContain("Acumulado mensual Tienda");
    expect(html).toContain("2500");
    expect(html).not.toContain("9278");
  });
});

describe("Previsión mensual Cloudbeds independiente de las cajas", () => {
  const forecastData = { asOfDate: "2026-12-17", month: "2026-12", total: 18000, updatedAt: "2026-12-17T12:00:00.000Z" };
  const forecast = { total: 18000, loading: false, error: false, onRetry: vi.fn() };
  const render = (business: "hostel" | "tienda", options = forecast) => {
    const result = data();
    return renderToStaticMarkup(createElement(MonthlyCashBusinessCard, {
      business, data: result[business], asOfDate: result.asOfDate, mode: "month", forecast: options,
    }));
  };

  it("permite al administrador leer el informe con las variables existentes", async () => {
    vi.stubEnv("CLOUDBEDS_API_KEY", "cloudbeds_test_key");
    vi.stubEnv("CLOUDBEDS_PROPERTY_ID", "204754");
    vi.mocked(fetchCloudbedsMonthlyForecast).mockResolvedValue(forecastData);
    expect(await caller("admin").dashboard.hostelMonthlyForecast()).toEqual(forecastData);
    expect(fetchCloudbedsMonthlyForecast).toHaveBeenCalledWith("cloudbeds_test_key", "204754");
    expect(db.getDashboardMonthlyCashComparison).not.toHaveBeenCalled();
  });

  it.each(["user", "housekeeping", "tablet"])("no permite a %s consultar datos financieros", async role => {
    await expect(caller(role).dashboard.hostelMonthlyForecast()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(fetchCloudbedsMonthlyForecast).not.toHaveBeenCalled();
  });

  it("no consulta Cloudbeds sin sesión ni sin credenciales", async () => {
    await expect(caller(null).dashboard.hostelMonthlyForecast()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    vi.stubEnv("CLOUDBEDS_API_KEY", "");
    vi.stubEnv("CLOUDBEDS_PROPERTY_ID", "");
    await expect(caller("admin").dashboard.hostelMonthlyForecast()).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(fetchCloudbedsMonthlyForecast).not.toHaveBeenCalled();
  });

  it("muestra la estimación en pequeño sin sumar al acumulado ni cambiar porcentajes", () => {
    const html = render("hostel");
    expect(html).toContain("Estimación reservas del mes:");
    expect(html).toContain("18.000,00");
    expect(html).toContain("9278");
    expect(html).toContain("-7,22");
    expect(html).toContain("cobradas o no");
    expect(html).toContain("sin impuestos ni tasas");
    expect(html).not.toContain("27.278");
  });

  it("no presenta la estimación del hostel en Tienda", () => {
    const html = render("tienda");
    expect(html).toContain("2500");
    expect(html).not.toContain("Estimación reservas");
    expect(html).not.toContain("18.000");
  });

  it("distingue un cero explícito, la carga y un error", () => {
    expect(render("hostel", { ...forecast, total: 0 })).toContain("0,00");
    const loading = render("hostel", { ...forecast, loading: true });
    expect(loading).toContain("Calculando estimación");
    expect(loading).not.toContain("18.000");
    const error = render("hostel", { ...forecast, error: true });
    expect(error).toContain("Estimación reservas del mes: no disponible.");
    expect(error).toContain("Reintentar");
    expect(error).not.toContain("18.000");
    expect(error).toContain("9278");
  });
});
