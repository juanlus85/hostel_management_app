import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import {
  RevenueReportView,
  buildRevenueReportCsv,
  formatRevenueMetric,
} from "../client/src/components/RevenueReportView";
import { MonthlyRevenueSummaryCard } from "../client/src/components/MonthlyRevenueSummary";
import {
  buildRevenueReport,
  revenueMetrics,
  type RevenueReport,
} from "../shared/revenueManagement";

// Datos de prueba exclusivamente: el componente no incluye fixtures ni lecturas externas.
function fixture(): RevenueReport {
  return buildRevenueReport(
    { fromDate: "2027-01-14", toDate: "2027-01-16", groupBy: "day" },
    [
      { date: "2027-01-14", roomRevenue: 120, roomsSold: 2, roomsAvailable: 4 },
      { date: "2027-01-15", roomRevenue: 90, roomsSold: 1, roomsAvailable: 4 },
      { date: "2027-01-16", roomRevenue: 60, roomsSold: 1, roomsAvailable: 4 },
    ],
    {
      now: new Date("2027-01-15T12:00:00Z"),
      byRoomType: [
        { id: "type-1", name: "Doble", ...revenueMetrics(270, 4, 12) },
      ],
      byRoom: [
        {
          id: "room-7",
          name: 'Habitación "Azul"; balcón',
          roomTypeName: "Doble",
          assumedAssignment: true,
          ...revenueMetrics(120, 2, 6),
        },
      ],
      warnings: ["Aviso de habitación: asignación estimada según Cloudbeds."],
    }
  );
}

const render = (
  report: RevenueReport,
  props: { refreshing?: boolean; onRefresh?: () => void } = {}
) =>
  renderToStaticMarkup(createElement(RevenueReportView, { report, ...props }));

function readCsv(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = "";
  let quoted = false;
  for (let index = 0; index < csv.length; index++) {
    const char = csv[index];
    if (char === '"') {
      if (quoted && csv[index + 1] === '"') {
        value += '"';
        index++;
      } else quoted = !quoted;
    } else if (char === ";" && !quoted) {
      row.push(value);
      value = "";
    } else if (char === "\r" && csv[index + 1] === "\n" && !quoted) {
      row.push(value);
      rows.push(row);
      row = [];
      value = "";
      index++;
    } else value += char;
  }
  return rows;
}

describe("RevenueReportView: presentación pura del informe de Cloudbeds", () => {
  it("presenta ingresos y los seis indicadores del informe sin sumarlos a las cajas", () => {
    const html = render(fixture());
    for (const title of [
      "ADR",
      "RevPAR",
      "Ocupación",
      "Ingresos de alojamiento",
      "Noches vendidas",
      "Capacidad en noches",
    ])
      expect(html).toContain(title);
    expect(html).toContain("270,00");
    expect(html).toContain("67,50");
    expect(html).toContain("22,50");
    expect(html).toContain("33,33");
    expect(html).toContain("sin impuestos ni tasas");
    expect(html).toContain("fecha de estancia");
    expect(html).toContain("bloqueos incluidos");
    expect(html).toContain("no son cobros");
    expect(html).toContain("ADR = ingresos de alojamiento / noches vendidas");
    expect(html).toContain(
      "RevPAR = ingresos de alojamiento / noches disponibles"
    );
    expect(html).toContain("no se promedian ADR ni porcentajes diarios");
  });

  it("identifica el ámbito con y sin la compartida en pantalla y CSV", () => {
    const report = fixture();
    expect(render(report)).toContain("Con compartida · todas las habitaciones");
    expect(buildRevenueReportCsv(report)).toContain("Con compartida: incluye habitación 42 (3 camas)");
    report.excludeSharedRoom42 = true;
    const html = render(report);
    expect(html).toContain("Sin compartida · habitación 42 excluida (3 camas)");
    expect(html).not.toContain("Con compartida · todas las habitaciones");
    expect(html).toContain("270,00");
    expect(html).not.toContain("bg-amber-50");
    const csv = buildRevenueReportCsv(report);
    expect(csv).toContain("Sin compartida: excluye habitación 42 (3 camas)");
    expect(csv).not.toContain("Con compartida: incluye");
  });

  it("distingue null de cero real tanto en tarjetas como en tablas", () => {
    const report = buildRevenueReport(
      { fromDate: "2027-01-14", toDate: "2027-01-14", groupBy: "day" },
      [{ date: "2027-01-14", roomRevenue: 0, roomsSold: 0, roomsAvailable: 4 }],
      {
        now: new Date("2027-01-15T12:00:00Z"),
        byRoomType: [
          { id: "zero", name: "Cero real", ...revenueMetrics(0, 0, 4) },
        ],
      }
    );
    const html = render(report);
    expect(html).toContain("0,00");
    expect(html).toContain("No disponible");
    expect(html).toContain('title="No disponible">—</td>');
    expect(report.totals.adr).toBeNull();
    expect(report.totals.revpar).toBe(0);
    expect(report.totals.occupancy).toBe(0);
    expect(formatRevenueMetric(null)).toBe("No disponible");
    expect(formatRevenueMetric(0)).toContain("0,00");
    expect(formatRevenueMetric(0, "nights")).toBe("0");
    expect(formatRevenueMetric(null, "percent", "—")).toBe("—");
  });

  it("no dibuja ingresos ficticios cuando no hay cobertura", () => {
    const report = buildRevenueReport(
      { fromDate: "2027-01-14", toDate: "2027-01-16", groupBy: "day" },
      [],
      { now: new Date("2027-01-15T12:00:00Z") }
    );
    const html = render(report);
    expect(html).toContain("No disponible");
    expect(html).not.toContain("0,00");
    expect(html).not.toContain("<canvas");
    expect(html).toContain("No hay valores disponibles para esta métrica");
    expect(html).toContain("Un divisor cero o datos ausentes");
    expect(html).not.toContain('aria-label="Cobertura y avisos del informe"');
    expect(html).not.toContain("bg-amber-50");
  });

  it("identifica pasado, presente provisional y reservas futuras en tabla y gráfico", () => {
    const html = render(fixture());
    expect(html).toContain("Periodo pasado");
    expect(html).toContain("Hoy · provisional");
    expect(html).toContain("Reservas existentes · previsión");
    expect(html).toContain("Mixto · provisional");
    expect(html).toContain("no ingresos garantizados");
    expect(html).toContain("Línea discontinua");
    expect(html).toContain("<canvas");
    expect(html).toContain(
      "Los valores exactos están en la tabla de evolución siguiente"
    );
    expect(html).toContain('scope="col"');
    expect(html).toContain('scope="row"');
    expect(html).toContain(
      'aria-label="Tabla de evolución, desplazamiento horizontal y vertical"'
    );
    expect(html).toContain('tabindex="0"');
    expect(html).toContain("overflow-auto");
  });

  it("muestra desgloses oficiales y tipo de habitación sin repartir ingresos", () => {
    const html = render(fixture());
    expect(html).toContain("Por tipo de habitación");
    expect(html).toContain("Por habitación");
    expect(html).toContain("Habitación &quot;Azul&quot;; balcón");
    expect(html).toContain("Tipo: Doble");
    expect(html).toContain("Asignación estimada");
    expect(html).toContain("no se reparten ingresos localmente");
    expect(html).toContain("120,00");
    expect(html).not.toContain("135,00");
  });

  it("mantiene el resumen y el desglose disponible, sin avisos ni sección vacía cuando falla el otro", () => {
    const report = fixture();
    report.byRoom = [];
    report.warnings = [
      "Habitaciones: permisos insuficientes para consultar el desglose.",
      "Tipos: cobertura parcial en Cloudbeds.",
    ];
    const html = render(report);
    expect(html).toContain("270,00");
    expect(html).not.toContain("Habitaciones: permisos insuficientes");
    expect(html).not.toContain("Tipos: cobertura parcial");
    expect(html).not.toContain('aria-label="Por habitación"');
    expect(html).toContain('aria-label="Por tipo de habitación"');
    expect(html).not.toContain('aria-label="Cobertura y avisos del informe"');
    expect(html).not.toContain("bg-amber-50");
  });

  it("oculta ambos apartados cuando Cloudbeds no facilita desgloses", () => {
    const report = fixture();
    report.byRoom = [];
    report.byRoomType = [];
    report.warnings = ["El dataset oficial Occupancy no está disponible de forma inequívoca."];
    const html = render(report);
    expect(html).toContain("270,00");
    expect(html).toContain("67,50");
    expect(html).toContain("Evolución del periodo");
    expect(html).not.toContain('aria-label="Por habitación"');
    expect(html).not.toContain('aria-label="Por tipo de habitación"');
    expect(html).not.toContain("Desglose por");
    expect(html).not.toContain("dataset oficial Occupancy");
    expect(buildRevenueReportCsv(report)).toContain(report.warnings[0]);
  });

  it("mantiene el desglose por habitación aunque el desglose por tipo esté vacío", () => {
    const report = fixture();
    report.byRoomType = [];
    const html = render(report);
    expect(html).toContain('aria-label="Por habitación"');
    expect(html).not.toContain('aria-label="Por tipo de habitación"');
    expect(html).toContain("Habitación &quot;Azul&quot;; balcón");
  });

  it("muestra métricas ausentes dentro del desglose sin reemplazarlas por cero", () => {
    const report = fixture();
    report.byRoom[0] = {
      id: "unknown",
      name: "Sin tipo",
      ...revenueMetrics(null, null, null),
    };
    const html = render(report);
    expect(html).toContain("Tipo: No disponible");
    expect(html).toContain('title="No disponible">—</td>');
    const roomSection = html.slice(html.indexOf('aria-label="Por habitación"'));
    const roomTable = roomSection.slice(0, roomSection.indexOf("</table>"));
    expect(roomTable.match(/title="No disponible">—<\/td>/g)).toHaveLength(6);
    expect(roomTable).not.toMatch(/>0,00/);
  });

  it("ofrece actualización manual y conserva los datos durante el refresco", () => {
    const html = render(fixture(), {
      refreshing: true,
      onRefresh: () => undefined,
    });
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("Actualizando…");
    expect(html).toContain("se conservan los últimos datos recibidos");
    expect(html).toContain("270,00");
    expect(html).toContain("Exportar CSV");
    expect(render(fixture())).not.toContain(">Actualizar</button>");
  });

  it("no modifica el informe recibido al renderizar ni al exportarlo", () => {
    const report = fixture();
    const original = JSON.stringify(report);
    render(report);
    buildRevenueReportCsv(report);
    expect(JSON.stringify(report)).toBe(original);
  });
});

describe("CSV del informe mostrado", () => {
  it("exporta resumen, todos los periodos, tipos, habitaciones, estado y avisos", () => {
    const report = fixture();
    const rows = readCsv(buildRevenueReportCsv(report));
    expect(rows.every(row => row.length === 20)).toBe(true);
    expect(rows.filter(row => row[0] === "Evolución")).toHaveLength(3);
    expect(rows.some(row => row[0] === "Resumen" && row[8] === "270.00")).toBe(
      true
    );
    expect(
      rows.some(row => row[0] === "Tipos de habitación" && row[6] === "Doble")
    ).toBe(true);
    const room = rows.find(row => row[0] === "Habitaciones")!;
    expect(room[6]).toBe('Habitación "Azul"; balcón');
    expect(room[7]).toBe("Doble");
    expect(room[8]).toBe("120.00");
    expect(room[16]).toBe("Sí");
    expect(rows.some(row => row[4] === "Reservas existentes · previsión")).toBe(
      true
    );
    expect(
      rows.some(row => row[0] === "Aviso" && row[19] === report.warnings[0])
    ).toBe(true);
    expect(rows[1][19]).toContain("no son cobros");
  });

  it("deja celdas vacías para null y conserva ceros explícitos con punto decimal", () => {
    const report = fixture();
    report.totals = revenueMetrics(0, 0, 12);
    report.byRoomType[0] = {
      id: "unknown",
      name: "Sin ingresos disponibles",
      ...revenueMetrics(null, null, null),
    };
    const rows = readCsv(buildRevenueReportCsv(report));
    const summary = rows.find(row => row[0] === "Resumen")!;
    expect(summary.slice(8, 14)).toEqual([
      "0.00",
      "",
      "0.00",
      "0.00",
      "0",
      "12",
    ]);
    const roomType = rows.find(row => row[0] === "Tipos de habitación")!;
    expect(roomType.slice(8, 14)).toEqual(["", "", "", "", "", ""]);
  });

  it("escapa comillas, separadores, saltos de línea y posibles fórmulas de nombres", () => {
    const report = fixture();
    report.byRoom[0].name = '=SUM(1;2) "habitación"\nsegunda línea';
    const csv = buildRevenueReportCsv(report);
    expect(csv).toContain('"\'=SUM(1;2) ""habitación""\nsegunda línea"');
    const row = readCsv(csv).find(row => row[0] === "Habitaciones")!;
    expect(row[6]).toBe('\'=SUM(1;2) "habitación"\nsegunda línea');
    expect(row).toHaveLength(20);
  });

  it("incluye fechas sin cobertura y aviso de desgloses vacíos", () => {
    const report = buildRevenueReport(
      { fromDate: "2027-01-14", toDate: "2027-01-14", groupBy: "day" },
      [],
      { now: new Date("2027-01-15T12:00:00Z") }
    );
    const rows = readCsv(buildRevenueReportCsv(report));
    expect(
      rows.some(
        row => row[0] === "Día sin cobertura" && row[19] === "2027-01-14"
      )
    ).toBe(true);
    expect(
      rows.filter(row => row[19].includes("Desglose sin registros disponibles"))
    ).toHaveLength(2);
    expect(rows.find(row => row[0] === "Resumen")!.slice(8, 14)).toEqual([
      "",
      "",
      "",
      "",
      "",
      "",
    ]);
  });
});

describe("MonthlyRevenueSummaryCard: resumen mensual independiente", () => {
  const renderSummary = (
    options: {
      report?: RevenueReport;
      loading?: boolean;
      error?: string;
      refreshing?: boolean;
      monthStart?: string;
      previousReport?: RevenueReport;
      previousLoading?: boolean;
      previousError?: string;
    } = {}
  ) =>
    renderToStaticMarkup(
      createElement(Router, {
        ssrPath: "/",
        children: createElement(MonthlyRevenueSummaryCard, {
          monthStart: "2027-01-01",
          loading: false,
          onRefresh: () => undefined,
          ...options,
        }),
      })
    );

  it("identifica los datos provisionales del mes sin cuadro amarillo ni explicación larga", () => {
    const html = renderSummary({ report: fixture() });
    expect(html).toContain("Datos provisionales Enero de 2027");
    expect(html).toContain("Enero de 2026 · mes completo");
    expect(html).toContain("ADR");
    expect(html).toContain("RevPAR");
    expect(html).toContain("Ocupación");
    expect(html).toContain("67,50");
    expect(html).toContain("22,50");
    expect(html).toContain("270,00");
    expect(html).not.toContain("on-the-books");
    expect(html).not.toContain("no ingresos garantizados ni cobros");
    expect(html).not.toContain("Cobertura:");
    expect(html).not.toContain("Avisos del informe");
    expect(html).not.toContain("bg-amber-50");
    expect(html).toContain('href="/historico-cajas/revenue-management"');
    expect(html).toContain(
      'aria-label="Actualizar Revenue Management mensual"'
    );
  });

  it("actualiza el mes y año del encabezado automáticamente", () => {
    expect(renderSummary({ monthStart: "2028-02-01" })).toContain("Datos provisionales Febrero de 2028");
  });

  it("presenta los cuatro indicadores del año anterior de forma discreta e independiente", () => {
    const previous = fixture();
    previous.fromDate = "2026-01-01";
    previous.toDate = "2026-01-31";
    previous.totals = revenueMetrics(480, 6, 20);
    const html = renderSummary({ report: fixture(), previousReport: previous });
    expect(html).toContain("Enero de 2026 · mes completo");
    expect(html).toContain("80,00");
    expect(html).toContain("Ocupación 30 %");
    expect(html).toContain("24,00");
    expect(html).toContain("480,00");
    expect(html).toContain("270,00");
    expect(html).not.toContain("750,00");
    expect(html).toContain('class="space-y-1 border-t pt-2 text-[11px] leading-relaxed text-muted-foreground"');
    expect(html).not.toContain("bg-amber-50");
  });

  it("mantiene el resumen actual durante carga y error del histórico sin inventar ceros", () => {
    const loading = renderSummary({ report: fixture(), previousLoading: true });
    expect(loading).toContain("Consultando el año anterior");
    expect(loading).toContain("270,00");
    const failed = renderSummary({ report: fixture(), previousError: "Sin permisos" });
    expect(failed).toContain("Datos del año anterior no disponibles");
    expect(failed).toContain("270,00");
    expect(failed.split('aria-label="Revenue Management del mismo mes del año anterior"')[1]).not.toContain("0,00");
    expect(failed).not.toContain("Resumen mensual no disponible");
    expect(renderSummary({ monthStart: "2029-02-01" })).toContain("Febrero de 2028 · mes completo");
  });

  it("conserva los ceros reales y null del histórico y sus últimos datos tras un fallo", () => {
    const previous = fixture();
    previous.fromDate = "2026-01-01";
    previous.totals = revenueMetrics(0, 0, 12);
    const html = renderSummary({ report: fixture(), previousReport: previous, previousError: "Cloudbeds no responde" });
    expect(html).toContain("0,00");
    expect(html).toContain("No disponible");
    expect(html).toContain("No se pudo actualizar el año anterior");
    expect(html).toContain("270,00");
    previous.totals = revenueMetrics(null, null, null);
    const absent = renderSummary({ report: fixture(), previousReport: previous });
    expect(absent.split('aria-label="Revenue Management del mismo mes del año anterior"')[1]).not.toContain("0,00");
    expect(absent.match(/No disponible/g)).toHaveLength(4);
  });

  it("no inventa KPIs durante carga o error y permite reintentar", () => {
    const loading = renderSummary({ loading: true });
    expect(loading).toContain("Consultando indicadores del mes");
    expect(loading).not.toContain("0,00");
    const error = renderSummary({
      error: "Permisos insuficientes en Cloudbeds.",
    });
    expect(error).toContain("Resumen mensual no disponible");
    expect(error).toContain("Permisos insuficientes");
    expect(error).toContain("Reintentar");
    expect(error).not.toContain("0,00");
  });

  it("mantiene ceros reales, null y último informe visible ante un fallo al actualizar", () => {
    const report = fixture();
    report.totals = revenueMetrics(0, 0, 12);
    const html = renderSummary({ report, error: "Cloudbeds no responde." });
    expect(html).toContain("0,00");
    expect(html).toContain("No disponible");
    expect(html).toContain("No se pudo actualizar el resumen mensual");
    expect(html).toContain("Se conservan los últimos datos recibidos");
    expect(html).not.toContain("Aviso de habitación");
  });
});
