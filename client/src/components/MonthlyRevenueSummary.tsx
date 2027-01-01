import React from "react";
import { BarChart3, RefreshCw } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { trpc } from "@/lib/trpc";
import {
  currentRevenueMonth,
  type RevenueReport,
} from "@shared/revenueManagement";
import { formatRevenueMetric } from "@/components/RevenueReportView";

const dateLabel = (date: string) => date.split("-").reverse().join("/");
const monthLabel = (date: string) => {
  const label = new Intl.DateTimeFormat("es-ES", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T12:00:00Z`));
  return label.charAt(0).toUpperCase() + label.slice(1);
};

export type MonthlyRevenueSummaryCardProps = {
  report?: RevenueReport;
  monthStart: string;
  loading: boolean;
  previousReport?: RevenueReport;
  previousLoading?: boolean;
  previousError?: string | null;
  error?: string | null;
  refreshing?: boolean;
  onRefresh: () => void;
};

export function MonthlyRevenueSummaryCard({
  report,
  monthStart,
  loading,
  previousReport,
  previousLoading = false,
  previousError,
  error,
  refreshing = false,
  onRefresh,
}: MonthlyRevenueSummaryCardProps) {
  const previousMonthStart =
    previousReport?.fromDate ??
    `${Number(monthStart.slice(0, 4)) - 1}${monthStart.slice(4)}`;
  return (
    <Card
      className="h-full min-w-0 max-w-full"
      aria-label="Revenue Management del mes actual"
    >
      <CardHeader className="gap-3 pb-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 space-y-1.5">
            <CardTitle className="flex items-center gap-2 text-lg">
              <BarChart3 className="h-5 w-5 shrink-0 text-cyan-600" />
              Revenue Management
            </CardTitle>
            <CardDescription>
              {`Datos provisionales ${monthLabel(monthStart)}`}
            </CardDescription>
          </div>
          <Button
            variant="outline"
            size="icon"
            className="h-10 w-10 shrink-0"
            aria-label="Actualizar Revenue Management mensual"
            title="Actualizar resumen mensual"
            disabled={loading || refreshing}
            onClick={onRefresh}
          >
            <RefreshCw
              className={`h-4 w-4 ${refreshing || loading ? "animate-spin" : ""}`}
            />
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {loading && !report ? (
          <p role="status" className="py-4 text-sm text-muted-foreground">
            Consultando indicadores del mes en Cloudbeds…
          </p>
        ) : (
          <>
            {error && (
              <div
                role="alert"
                className="space-y-1 rounded-lg border border-red-200 p-3 text-xs text-red-700 dark:text-red-300"
              >
                <p className="font-medium">
                  {report
                    ? "No se pudo actualizar el resumen mensual."
                    : "Resumen mensual no disponible."}
                </p>
                <p className="[overflow-wrap:anywhere]">{error}</p>
                <p>
                  {report
                    ? "Se conservan los últimos datos recibidos."
                    : "Un error no equivale a ingresos cero."}
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-1 min-h-9"
                  disabled={refreshing}
                  onClick={onRefresh}
                >
                  Reintentar
                </Button>
              </div>
            )}
            {report ? (
              <>
                <dl className="grid min-w-0 grid-cols-3 gap-2">
                  {[
                    { key: "adr", title: "ADR", kind: "money" },
                    { key: "occupancy", title: "Ocupación", kind: "percent" },
                    { key: "revpar", title: "RevPAR", kind: "money" },
                  ].map(({ key, title, kind }) => (
                    <div
                      key={key}
                      className="min-w-0 rounded-lg bg-cyan-50/60 p-2 dark:bg-cyan-950/20"
                    >
                      <dt className="text-[11px] text-muted-foreground">
                        {title}
                      </dt>
                      <dd
                        className={`mt-1 break-words font-semibold tabular-nums ${report.totals[key as "adr" | "occupancy" | "revpar"] === null ? "text-xs text-muted-foreground" : "text-sm text-cyan-800 sm:text-base dark:text-cyan-200"}`}
                      >
                        {formatRevenueMetric(
                          report.totals[key as "adr" | "occupancy" | "revpar"],
                          kind as "money" | "percent"
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
                <p className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  Ingresos de alojamiento{" "}
                  <span className="font-semibold text-cyan-800 dark:text-cyan-200">
                    {formatRevenueMetric(report.totals.roomRevenue)}
                  </span>
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Informe a {dateLabel(report.asOfDate)}
                  {refreshing ? " · actualizando…" : ""}
                </p>
              </>
            ) : (
              !error && (
                <p className="py-3 text-sm text-muted-foreground">
                  Resumen mensual no disponible. No equivale a cero.
                </p>
              )
            )}
          </>
        )}
        <section
          aria-label="Revenue Management del mismo mes del año anterior"
          className="space-y-1 border-t pt-2 text-[11px] leading-relaxed text-muted-foreground"
        >
          <h3 className="font-medium">
            {monthLabel(previousMonthStart)} · mes completo
          </h3>
          {previousReport ? (
            <>
              <p className="flex flex-wrap gap-x-3 gap-y-1 tabular-nums">
                <span>ADR {formatRevenueMetric(previousReport.totals.adr)}</span>
                <span>
                  Ocupación {formatRevenueMetric(previousReport.totals.occupancy, "percent")}
                </span>
                <span>RevPAR {formatRevenueMetric(previousReport.totals.revpar)}</span>
              </p>
              <p className="tabular-nums">
                Ingresos de alojamiento {formatRevenueMetric(previousReport.totals.roomRevenue)}
              </p>
              {previousError && (
                <p role="alert">No se pudo actualizar el año anterior; se conservan los últimos datos recibidos.</p>
              )}
            </>
          ) : previousLoading ? (
            <p role="status">Consultando el año anterior…</p>
          ) : (
            <p>{previousError ? "Datos del año anterior no disponibles." : "No disponible"}</p>
          )}
        </section>
        <Button
          asChild
          variant="outline"
          className="min-h-10 w-full border-cyan-200 text-cyan-800 dark:text-cyan-200"
        >
          <Link href="/historico-cajas/revenue-management">
            Ver Revenue Management
          </Link>
        </Button>
      </CardContent>
    </Card>
  );
}

export default function MonthlyRevenueSummary({
  enabled = true,
}: {
  enabled?: boolean;
}) {
  const options = {
    enabled,
    staleTime: 120_000,
    retry: false,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  } as const;
  const query = trpc.revenueManagement.summary.useQuery(undefined, options);
  const previousQuery = trpc.revenueManagement.previousYearSummary.useQuery(undefined, options);
  return (
    <MonthlyRevenueSummaryCard
      report={query.data}
      monthStart={query.data?.fromDate ?? currentRevenueMonth().fromDate}
      loading={!enabled || query.isLoading}
      previousReport={previousQuery.data}
      previousLoading={!enabled || previousQuery.isLoading}
      previousError={previousQuery.error?.message}
      error={query.error?.message}
      refreshing={!!query.data && (query.isFetching || previousQuery.isFetching)}
      onRefresh={() => {
        void query.refetch();
        void previousQuery.refetch();
      }}
    />
  );
}
