import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import HistoricalMonthForecast, { HistoricalForecastDetails } from "../client/src/components/HistoricalMonthForecast";

const query = vi.hoisted(() => vi.fn());
vi.mock("@/lib/trpc", () => ({ trpc: { dashboard: { hostelMonthlyForecast: { useQuery: query } } } }));
beforeEach(() => {
  vi.clearAllMocks();
  query.mockReturnValue({ data: undefined, isLoading: false, isError: false, refetch: vi.fn() });
});
const details = (options: Partial<Parameters<typeof HistoricalForecastDetails>[0]> = {}) => renderToStaticMarkup(
  createElement(HistoricalForecastDetails, {
    year: 2027, month: 2, total: 12345.67, loading: false, error: false, onRetry: vi.fn(), ...options,
  })
);

describe("Previsión emergente de meses del histórico", () => {
  it("conserva el valor de caja y no consulta ni muestra la previsión inicialmente", () => {
    const html = renderToStaticMarkup(createElement(HistoricalMonthForecast, { year: 2027, month: 2, children: "-" }));
    expect(html).toContain("Ver estimación de reservas de 02/2027");
    expect(html).toContain("aria-expanded=\"false\"");
    expect(html).not.toContain("Estimación del mes completo");
    expect(query).toHaveBeenCalledWith({ year: 2027, month: 2 }, expect.objectContaining({ enabled: false, retry: false }));
  });

  it("identifica el mes, el importe y su carácter independiente de las cajas", () => {
    const html = details();
    expect(html).toContain("febrero 2027");
    expect(html).toContain("12.345,67");
    expect(html).toContain("cobradas o no");
    expect(html).toContain("sin impuestos ni tasas");
    expect(html).toContain("No se suma a las cajas");
  });

  it("conserva un cero explícito de Cloudbeds", () => {
    const html = details({ total: 0 });
    expect(html).toContain("0,00");
    expect(html).not.toContain("no disponible");
  });

  it("no muestra un importe mientras carga", () => {
    const html = details({ loading: true });
    expect(html).toContain("Consultando Cloudbeds");
    expect(html).not.toContain("12.345");
  });

  it("distingue fallo y dato ausente de una previsión cero", () => {
    for (const options of [{ error: true }, { total: null }]) {
      const html = details(options);
      expect(html).toContain("Estimación no disponible");
      expect(html).toContain("Reintentar");
      expect(html).not.toContain("0,00");
    }
  });
});
