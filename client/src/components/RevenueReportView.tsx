import React, { useState } from "react";
import { AlertTriangle, Download, RefreshCw } from "lucide-react";
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  LineElement,
  PointElement,
  Tooltip,
  Filler,
} from "chart.js";
import { Line } from "react-chartjs-2";
import { Button } from "@/components/ui/button";
import {
  revenuePhase,
  type RevenueBreakdownRow,
  type RevenueMetrics,
  type RevenuePhase,
  type RevenueReport,
} from "@shared/revenueManagement";

ChartJS.register(
  CategoryScale,
  LinearScale,
  LineElement,
  PointElement,
  Tooltip,
  Filler
);

const currency = new Intl.NumberFormat("es-ES", {
  style: "currency",
  currency: "EUR",
});
const decimal = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 2 });
const integer = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 0 });

export function formatRevenueMetric(
  value: number | null,
  kind: "money" | "percent" | "nights" = "money",
  missing = "No disponible"
): string {
  if (value == null || !Number.isFinite(value)) return missing;
  if (kind === "money") return currency.format(value);
  if (kind === "percent") return `${decimal.format(value)} %`;
  return integer.format(value);
}

const dateLabel = (date: string) => date.split("-").reverse().join("/");
const updatedLabel = (value: string) => {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString("es-ES", { timeZone: "Europe/Madrid" })
    : "No disponible";
};

function phaseLabel(
  phase: RevenuePhase,
  endDate: string,
  asOfDate: string
): string {
  if (phase === "past") return "Periodo pasado";
  if (phase === "current") return "Hoy · provisional";
  if (phase === "future") return "Reservas existentes · previsión";
  return endDate > asOfDate
    ? "Mixto · provisional y reservas existentes · previsión"
    : "Periodo en curso · provisional";
}

const metricColumns: Array<{
  key: keyof RevenueMetrics;
  title: string;
  kind: "money" | "percent" | "nights";
}> = [
  { key: "roomRevenue", title: "Ingresos", kind: "money" },
  { key: "adr", title: "ADR", kind: "money" },
  { key: "revpar", title: "RevPAR", kind: "money" },
  { key: "occupancy", title: "Ocupación", kind: "percent" },
  { key: "roomsSold", title: "Noches vendidas", kind: "nights" },
  { key: "roomsAvailable", title: "Capacidad (noches)", kind: "nights" },
];

// All rows have the same columns. Numeric fields use a decimal point, no grouping;
// null is an empty cell, never a fabricated zero. Text is quoted and CSV-safe.
export function buildRevenueReportCsv(report: RevenueReport): string {
  const headers = [
    "Sección",
    "Periodo",
    "Desde",
    "Hasta",
    "Estado",
    "ID",
    "Nombre",
    "Tipo de habitación",
    "Ingresos alojamiento EUR",
    "ADR EUR",
    "RevPAR EUR",
    "Ocupación %",
    "Noches vendidas",
    "Capacidad noches",
    "Días cubiertos",
    "Días esperados",
    "Asignación estimada",
    "Fecha de informe Madrid",
    "Actualizado UTC",
    "Nota",
  ];
  const rows: Array<Array<string | number | null>> = [headers];
  const metrics = (data: RevenueMetrics): Array<string | null> =>
    metricColumns.map(({ key, kind }) => {
      const value = data[key];
      return value == null || !Number.isFinite(value)
        ? null
        : kind === "nights"
          ? String(value)
          : value.toFixed(2);
    });
  const status = phaseLabel(
    revenuePhase(report.fromDate, report.toDate, report.asOfDate),
    report.toDate,
    report.asOfDate
  );
  const basis =
    "Cloudbeds · alojamiento sin impuestos ni tasas · fecha de estancia · bloqueos incluidos en capacidad · no son cobros";
  rows.push([
    "Resumen",
    report.groupBy,
    report.fromDate,
    report.toDate,
    status,
    "",
    "Hostel",
    "",
    ...metrics(report.totals),
    report.coverage.coveredDays,
    report.coverage.expectedDays,
    "",
    report.asOfDate,
    report.updatedAt,
    basis,
  ]);
  for (const row of report.trend) {
    rows.push([
      "Evolución",
      row.period,
      row.startDate,
      row.endDate,
      phaseLabel(row.phase, row.endDate, report.asOfDate),
      "",
      "",
      "",
      ...metrics(row),
      row.coveredDays,
      row.expectedDays,
      "",
      report.asOfDate,
      report.updatedAt,
      "",
    ]);
  }
  for (const [section, data] of [
    ["Tipos de habitación", report.byRoomType],
    ["Habitaciones", report.byRoom],
  ] as const) {
    for (const row of data) {
      rows.push([
        section,
        report.groupBy,
        report.fromDate,
        report.toDate,
        status,
        row.id,
        row.name,
        row.roomTypeName ?? "",
        ...metrics(row),
        null,
        null,
        row.assumedAssignment ? "Sí" : "",
        report.asOfDate,
        report.updatedAt,
        "",
      ]);
    }
    if (!data.length)
      rows.push([
        section,
        report.groupBy,
        report.fromDate,
        report.toDate,
        status,
        "",
        "",
        "",
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        "",
        report.asOfDate,
        report.updatedAt,
        "Desglose sin registros disponibles; consultar avisos.",
      ]);
  }
  const note = (section: string, text: string) =>
    rows.push([
      section,
      report.groupBy,
      report.fromDate,
      report.toDate,
      "",
      "",
      "",
      "",
      null,
      null,
      null,
      null,
      null,
      null,
      report.coverage.coveredDays,
      report.coverage.expectedDays,
      "",
      report.asOfDate,
      report.updatedAt,
      text,
    ]);
  note(
    "Cobertura",
    `${report.coverage.futureDays} días futuros: reservas existentes, no ingresos garantizados.`
  );
  for (const day of report.coverage.missingDays) note("Día sin cobertura", day);
  for (const warning of report.warnings) note("Aviso", warning);
  const escape = (value: string | number | null) => {
    if (value === null) return "";
    let text = String(value);
    // Prevent formula execution for free text, preserving signed numeric metrics.
    if (/^[\s]*[=+@-]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text))
      text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  };
  return rows.map(row => row.map(escape).join(";")).join("\r\n") + "\r\n";
}

function MetricCells({ data }: { data: RevenueMetrics }) {
  return (
    <>
      {metricColumns.map(({ key, kind }) => (
        <td
          key={key}
          className="whitespace-nowrap px-3 py-3 text-right tabular-nums"
          title={data[key] === null ? "No disponible" : undefined}
        >
          {formatRevenueMetric(data[key], kind, "—")}
        </td>
      ))}
    </>
  );
}

function MetricHeaders() {
  return (
    <>
      {metricColumns.map(({ key, title }) => (
        <th
          key={key}
          scope="col"
          className="whitespace-nowrap px-3 py-3 text-right font-medium"
        >
          {title}
        </th>
      ))}
    </>
  );
}

function Breakdown({
  rows,
  rooms,
}: {
  rows: RevenueBreakdownRow[];
  rooms?: boolean;
}) {
  const title = rooms ? "Por habitación" : "Por tipo de habitación";
  return (
    <section
      className="min-w-0 max-w-full overflow-hidden rounded-xl border bg-card"
      aria-label={title}
    >
      <div className="space-y-1 border-b p-4">
        <h2 className="font-semibold">{title}</h2>
        <p className="text-xs text-muted-foreground">
          Ingresos e inventario del desglose oficial de Cloudbeds; no se
          reparten ingresos localmente.
        </p>
      </div>
      {rows.length ? (
        <div
          role="region"
          aria-label={`Tabla ${title.toLowerCase()}, desplazamiento horizontal y vertical`}
          tabIndex={0}
          className="max-h-96 w-full max-w-full overflow-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-600"
        >
          <table className="w-full min-w-[850px] text-left text-sm">
            <caption className="sr-only">
              {title}. Los valores no disponibles se indican con un guion largo.
            </caption>
            <thead className="sticky top-0 z-10 border-b bg-muted">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">
                  {rooms ? "Habitación y tipo" : "Tipo de habitación"}
                </th>
                <MetricHeaders />
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((row, index) => (
                <tr key={`${row.id}-${index}`}>
                  <th
                    scope="row"
                    className="max-w-64 px-4 py-3 font-medium [overflow-wrap:anywhere]"
                  >
                    <span className="block">{row.name}</span>
                    {rooms && (
                      <span className="mt-1 block text-xs font-normal text-muted-foreground">
                        Tipo: {row.roomTypeName ?? "No disponible"}
                      </span>
                    )}
                    {row.assumedAssignment && (
                      <span className="mt-1 block text-xs font-normal text-amber-800 dark:text-amber-300">
                        Asignación estimada
                      </span>
                    )}
                  </th>
                  <MetricCells data={row} />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="p-4 text-sm text-muted-foreground">
          Desglose {rooms ? "por habitación" : "por tipo de habitación"} sin
          registros disponibles. Consulta los avisos de acceso o cobertura; no
          equivale a ingresos cero.
        </p>
      )}
    </section>
  );
}

export type RevenueReportViewProps = {
  report: RevenueReport;
  refreshing?: boolean;
  onRefresh?: () => void;
};

export function RevenueReportView({
  report,
  refreshing = false,
  onRefresh,
}: RevenueReportViewProps) {
  const [metric, setMetric] = useState<"roomRevenue" | "occupancy" | "adr">(
    "roomRevenue"
  );
  const [exportError, setExportError] = useState<string | null>(null);
  const phase = revenuePhase(report.fromDate, report.toDate, report.asOfDate);
  const incomplete =
    report.coverage.coveredDays < report.coverage.expectedDays ||
    report.coverage.missingDays.length > 0;
  const metricName =
    metric === "roomRevenue"
      ? "Ingresos de alojamiento (€)"
      : metric === "occupancy"
        ? "Ocupación (%)"
        : "ADR (€)";
  const hasChartData = report.trend.some(row => row[metric] !== null);

  function downloadCsv() {
    setExportError(null);
    try {
      const blob = new Blob(["\uFEFF", buildRevenueReportCsv(report)], {
        type: "text/csv;charset=utf-8",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `revenue-management_${report.fromDate}_${report.toDate}_${report.groupBy}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch {
      setExportError("No se pudo descargar el CSV. Vuelve a intentarlo.");
    }
  }

  return (
    <section
      className="w-full min-w-0 max-w-full space-y-4"
      aria-label="Informe de Revenue Management"
      aria-busy={refreshing}
    >
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border bg-card p-4">
        <div className="min-w-0 space-y-1 text-sm">
          <h2 className="font-semibold">
            Resumen · {dateLabel(report.fromDate)} – {dateLabel(report.toDate)}
          </h2>
          <p className="font-medium text-cyan-800 dark:text-cyan-300">
            {phaseLabel(phase, report.toDate, report.asOfDate)}
          </p>
          <p className="text-xs text-muted-foreground">
            Fecha de informe: {dateLabel(report.asOfDate)} · actualizado{" "}
            {updatedLabel(report.updatedAt)} (Madrid)
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            className="min-h-10"
            onClick={downloadCsv}
          >
            <Download className="mr-2 h-4 w-4" />
            Exportar CSV
          </Button>
          {onRefresh && (
            <Button
              variant="outline"
              size="sm"
              className="min-h-10"
              disabled={refreshing}
              onClick={onRefresh}
            >
              <RefreshCw
                className={`mr-2 h-4 w-4 ${refreshing ? "animate-spin" : ""}`}
              />
              {refreshing ? "Actualizando…" : "Actualizar"}
            </Button>
          )}
        </div>
      </div>
      {refreshing && (
        <p role="status" className="text-sm text-muted-foreground">
          Actualizando el informe; se conservan los últimos datos recibidos.
        </p>
      )}
      {exportError && (
        <p
          role="alert"
          className="rounded-lg border border-red-200 p-3 text-sm text-red-700"
        >
          {exportError}
        </p>
      )}

      <dl className="grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-3">
        {[
          {
            key: "adr",
            title: "ADR",
            kind: "money",
            explanation: "Por noche vendida",
          },
          {
            key: "revpar",
            title: "RevPAR",
            kind: "money",
            explanation: "Por noche disponible",
          },
          {
            key: "occupancy",
            title: "Ocupación",
            kind: "percent",
            explanation: "Sobre capacidad oficial",
          },
          {
            key: "roomRevenue",
            title: "Ingresos de alojamiento",
            kind: "money",
            explanation: "Sin impuestos ni tasas",
          },
          {
            key: "roomsSold",
            title: "Noches vendidas",
            kind: "nights",
            explanation: "Por fecha de estancia",
          },
          {
            key: "roomsAvailable",
            title: "Capacidad en noches",
            kind: "nights",
            explanation: "Bloqueos incluidos",
          },
        ].map(({ key, title, kind, explanation }) => (
          <div
            key={key}
            className="min-w-0 rounded-xl border bg-card p-3 sm:p-4"
          >
            <dt className="text-xs font-medium text-muted-foreground">
              {title}
            </dt>
            <dd
              className={`mt-2 break-words font-bold tabular-nums ${report.totals[key as keyof RevenueMetrics] === null ? "text-sm text-muted-foreground" : "text-lg text-cyan-700 sm:text-2xl dark:text-cyan-300"}`}
            >
              {formatRevenueMetric(
                report.totals[key as keyof RevenueMetrics],
                kind as "money" | "percent" | "nights"
              )}
            </dd>
            <p className="mt-1 text-[11px] text-muted-foreground">
              {explanation}
            </p>
          </div>
        ))}
      </dl>

      <section
        className={`min-w-0 space-y-2 rounded-xl border p-4 text-sm ${incomplete || report.warnings.length ? "border-amber-300 bg-amber-50 text-amber-950 dark:bg-amber-950/20 dark:text-amber-200" : "bg-muted/30"}`}
        aria-label="Cobertura y avisos del informe"
      >
        <h2 className="flex items-center gap-2 font-semibold">
          {(incomplete || report.warnings.length > 0) && (
            <AlertTriangle className="h-4 w-4 shrink-0" />
          )}
          Cobertura: {report.coverage.coveredDays} /{" "}
          {report.coverage.expectedDays} días
        </h2>
        {incomplete && (
          <p>
            Informe incompleto. Los datos ausentes y agregados incompletos no se
            sustituyen por cero.
          </p>
        )}
        {report.coverage.futureDays > 0 && (
          <p>
            {report.coverage.futureDays} días futuros · Reservas existentes ·
            previsión (on-the-books), no ingresos garantizados ni cobros.
          </p>
        )}
        {report.fromDate <= report.asOfDate &&
          report.toDate >= report.asOfDate && (
            <p>El día actual y el periodo en curso son provisionales.</p>
          )}
        {report.warnings.length > 0 && (
          <ul
            className="list-disc space-y-1 pl-5 [overflow-wrap:anywhere]"
            aria-label="Avisos de Cloudbeds y desgloses"
          >
            {report.warnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        )}
        {report.coverage.missingDays.length > 0 && (
          <details>
            <summary className="min-h-10 cursor-pointer py-2 font-medium">
              Fechas sin cobertura ({report.coverage.missingDays.length})
            </summary>
            <p className="max-h-40 overflow-auto text-xs leading-relaxed">
              {report.coverage.missingDays.map(dateLabel).join(" · ")}
            </p>
          </details>
        )}
      </section>

      <section
        className="min-w-0 max-w-full overflow-hidden rounded-xl border bg-card"
        aria-label="Evolución temporal"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 p-4">
          <div className="space-y-1">
            <h2 className="font-semibold">Evolución del periodo</h2>
            <p className="text-xs text-muted-foreground">
              Los huecos son datos no disponibles. Línea discontinua: incluye
              previsión; punto ámbar: provisional.
            </p>
          </div>
          <label className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
            Métrica del gráfico
            <select
              className="h-10 max-w-full rounded-md border bg-background px-2"
              value={metric}
              onChange={event => setMetric(event.target.value as typeof metric)}
            >
              <option value="roomRevenue">Ingresos</option>
              <option value="occupancy">Ocupación</option>
              <option value="adr">ADR</option>
            </select>
          </label>
        </div>
        {hasChartData ? (
          <div className="relative h-64 w-full min-w-0 px-3 pb-4 sm:h-72 sm:px-4">
            <Line
              role="img"
              aria-label={`${metricName}. Los valores exactos están en la tabla de evolución siguiente.`}
              data={{
                labels: report.trend.map(row =>
                  row.startDate === row.endDate
                    ? dateLabel(row.startDate)
                    : `${dateLabel(row.startDate)} – ${dateLabel(row.endDate)}`
                ),
                datasets: [
                  {
                    label: metricName,
                    data: report.trend.map(row => row[metric]),
                    borderColor: "#0891b2",
                    backgroundColor: "rgba(6, 182, 212, 0.08)",
                    fill: true,
                    spanGaps: false,
                    tension: 0.12,
                    pointRadius: report.trend.length > 60 ? 0 : 3,
                    pointBackgroundColor: report.trend.map(row =>
                      row.phase === "current" || row.phase === "mixed"
                        ? "#d97706"
                        : "#0891b2"
                    ),
                    segment: {
                      borderDash: context =>
                        report.trend[context.p1DataIndex]?.endDate >
                        report.asOfDate
                          ? [5, 4]
                          : undefined,
                    },
                  },
                ],
              }}
              options={{
                responsive: true,
                maintainAspectRatio: false,
                scales: {
                  x: { ticks: { maxTicksLimit: 6, maxRotation: 0 } },
                  y: { beginAtZero: true },
                },
                plugins: {
                  tooltip: {
                    callbacks: {
                      label: context =>
                        `${metricName}: ${formatRevenueMetric(context.parsed.y, metric === "occupancy" ? "percent" : "money")}`,
                      afterLabel: context => {
                        const row = report.trend[context.dataIndex];
                        return [
                          phaseLabel(row.phase, row.endDate, report.asOfDate),
                          `${row.coveredDays}/${row.expectedDays} días cubiertos`,
                        ];
                      },
                    },
                  },
                },
              }}
            />
          </div>
        ) : (
          <p className="p-4 text-sm text-muted-foreground">
            No hay valores disponibles para esta métrica. Consulta la cobertura
            y la tabla; no se dibujan ceros ficticios.
          </p>
        )}
        <div
          role="region"
          aria-label="Tabla de evolución, desplazamiento horizontal y vertical"
          tabIndex={0}
          className="max-h-96 w-full max-w-full overflow-auto border-t focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-600"
        >
          <table className="w-full min-w-[1080px] text-left text-sm">
            <caption className="sr-only">
              Evolución de todos los indicadores. Un guion largo indica que el
              dato no está disponible.
            </caption>
            <thead className="sticky top-0 z-10 bg-muted">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">
                  Periodo de estancia
                </th>
                <th scope="col" className="px-3 py-3 font-medium">
                  Estado
                </th>
                <MetricHeaders />
                <th
                  scope="col"
                  className="whitespace-nowrap px-3 py-3 text-right font-medium"
                >
                  Días cubiertos
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {report.trend.length ? (
                report.trend.map((row, index) => (
                  <tr key={`${row.period}-${index}`}>
                    <th
                      scope="row"
                      className="whitespace-nowrap px-4 py-3 font-medium"
                    >
                      {dateLabel(row.startDate)}
                      {row.endDate !== row.startDate
                        ? ` – ${dateLabel(row.endDate)}`
                        : ""}
                    </th>
                    <td className="max-w-64 px-3 py-3 text-xs">
                      {phaseLabel(row.phase, row.endDate, report.asOfDate)}
                    </td>
                    <MetricCells data={row} />
                    <td className="px-3 py-3 text-right tabular-nums">
                      {row.coveredDays}/{row.expectedDays}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={9} className="p-4 text-muted-foreground">
                    Evolución sin registros disponibles.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <Breakdown rows={report.byRoomType} />
      <Breakdown rows={report.byRoom} rooms />

      <footer
        className="space-y-2 rounded-xl bg-muted/40 p-4 text-xs leading-relaxed text-muted-foreground"
        aria-label="Fórmulas y base del informe"
      >
        <p className="font-medium text-foreground">
          Base: alojamiento sin impuestos ni tasas · fecha de estancia ·
          capacidad oficial con bloqueos incluidos. Fuente: Cloudbeds. Estos
          ingresos no son cobros y no se suman a las cajas.
        </p>
        <p>
          ADR = ingresos de alojamiento / noches vendidas. RevPAR = ingresos de
          alojamiento / noches disponibles. Ocupación = noches vendidas / noches
          disponibles × 100.
        </p>
        <p>
          Los agregados se calculan sobre sumas de ingresos y noches; no se
          promedian ADR ni porcentajes diarios. Un divisor cero o datos ausentes
          se muestran como «No disponible» o «—».
        </p>
        <p>
          Los días futuros representan reservas existentes (on-the-books), no
          ingresos garantizados. Los desgloses mantienen la atribución oficial;
          las asignaciones estimadas se indican expresamente.
        </p>
        <p>
          CSV: informe mostrado con todas sus métricas, evolución, tipos,
          habitaciones, cobertura y avisos; separador punto y coma, números con
          punto decimal sin separador de miles y celdas vacías para datos no
          disponibles.
        </p>
      </footer>
    </section>
  );
}

export default RevenueReportView;
