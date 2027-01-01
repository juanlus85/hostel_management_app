import React, { useState } from "react";
import { Building2, Store, TrendingDown, TrendingUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { trpc } from "@/lib/trpc";
import type { MonthlyCashBusinessComparison } from "@shared/monthlyCashComparison";

export type MonthlyComparisonMode = "month" | "through-day";

const money = (value: number | null) => value === null
  ? "Sin datos"
  : new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(value);

const displayDate = (date: string) => date.split("-").reverse().join("/");

export function MonthlyCashBusinessCard({
  business, data, asOfDate, mode, forecast,
}: {
  business: "hostel" | "tienda";
  data: MonthlyCashBusinessComparison;
  asOfDate: string;
  mode: MonthlyComparisonMode;
  forecast?: {
    total: number | null;
    loading: boolean;
    error: boolean;
    message?: string;
    onRetry: () => void;
  };
}) {
  const name = business === "hostel" ? "Hostel" : "Tienda";
  const Icon = business === "hostel" ? Building2 : Store;
  const accent = business === "hostel" ? "text-cyan-700" : "text-violet-700";
  const bar = business === "hostel" ? "bg-cyan-500" : "bg-violet-500";
  const values = data.years.map(row => mode === "month" ? row.monthTotal : row.throughDayTotal);
  const max = Math.max(1, Math.abs(data.currentTotal ?? 0), ...values.map(value => Math.abs(value ?? 0)));
  const rows = [
    ...data.years.map((row, index) => ({
      year: row.year,
      total: values[index],
      percent: mode === "month" ? row.monthChangePercent : row.throughDayChangePercent,
      period: mode === "month"
        ? row.source === "historical" ? "Histórico mensual" : row.source === "daily" ? "Cajas registradas del mes" : "Sin datos"
        : `Hasta ${displayDate(row.cutoffDate)} · ${row.recordedDays > 0 ? `${row.recordedDays} días con caja` : row.throughDayTotal !== null ? "Histórico mensual completo" : "Sin desglose diario"}`,
      current: false,
    })),
    { year: Number(asOfDate.slice(0, 4)), total: data.currentTotal, percent: null,
      period: `Hasta ${displayDate(asOfDate)}`, current: true },
  ].sort((a, b) => b.year - a.year);

  return (
    <Card className="min-w-0 overflow-hidden">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-lg"><Icon className={`h-5 w-5 ${accent}`} />Acumulado mensual {name}</CardTitle>
        <CardDescription>Hasta {displayDate(asOfDate)} · cajas cerradas</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div>
          <p className={`text-3xl font-bold tracking-tight ${accent}`}>{money(data.currentTotal)}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {data.currentTotal === null ? "No hay cajas cerradas guardadas para este mes." : `${data.currentDays} días con cajas cerradas · última fecha: ${displayDate(data.latestClosingDate!)}`}
          </p>
          {business === "hostel" && forecast && (
            <div className="mt-2 space-y-1 text-xs text-muted-foreground" aria-live="polite">
              {forecast.loading ? (
                <p>Calculando estimación de reservas del mes…</p>
              ) : forecast.error || forecast.total === null ? (
                <>
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span>Estimación reservas del mes: no disponible.</span>
                    <button type="button" className="min-h-9 underline underline-offset-2 hover:text-foreground" onClick={forecast.onRetry}>Reintentar</button>
                  </p>
                  {forecast.message && <p className="break-words">{forecast.message}</p>}
                </>
              ) : (
                <>
                  <p>Estimación reservas del mes: <span className="font-semibold text-cyan-700">{money(forecast.total)}</span></p>
                  <p>Cloudbeds · mes completo según reservas existentes, cobradas o no · alojamiento sin impuestos ni tasas.</p>
                </>
              )}
            </div>
          )}
        </div>
        <div aria-label={`Comparación mensual de ${name}`} className="space-y-3">
          <div className="flex items-center justify-between gap-3 text-xs font-medium text-muted-foreground">
            <span>Año e importe</span><span className="text-right">Variación actual frente a ese año</span>
          </div>
          {rows.map(row => (
            <div key={row.year} className={`rounded-lg p-2.5 ${row.current ? "border bg-muted/40" : "bg-muted/15"}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-semibold">{row.year}{row.current ? " · actual" : ""} <span className="ml-1 font-normal">{money(row.total)}</span></p>
                  <p className="text-[11px] text-muted-foreground">{row.period}</p>
                </div>
                {!row.current && (
                  <div className="shrink-0 text-right">
                    {row.percent === null ? (
                      <span className="text-xs text-muted-foreground">{row.total === null ? "Sin datos" : row.total === 0 ? "Base cero" : "—"}</span>
                    ) : (
                      <span className={`inline-flex items-center gap-0.5 text-sm font-semibold ${row.percent > 0 ? "text-emerald-700" : row.percent < 0 ? "text-red-700" : "text-muted-foreground"}`}>
                        {row.percent > 0 ? <TrendingUp className="h-3.5 w-3.5" /> : row.percent < 0 ? <TrendingDown className="h-3.5 w-3.5" /> : null}
                        {row.percent > 0 ? "+" : ""}{new Intl.NumberFormat("es-ES", { maximumFractionDigits: 2 }).format(row.percent)} %
                      </span>
                    )}
                  </div>
                )}
              </div>
              <div aria-hidden="true" className="mt-2 h-2 overflow-hidden rounded-full bg-muted">
                {row.total !== null && <div className={`h-full rounded-full ${bar} ${row.current ? "" : "opacity-50"}`} style={{ width: `${Math.min(100, Math.abs(row.total) / max * 100)}%` }} />}
              </div>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

export default function MonthlyCashDashboard() {
  const [mode, setMode] = useState<MonthlyComparisonMode>("month");
  const query = trpc.dashboard.monthlyCashComparison.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnMount: "always",
    staleTime: 60_000,
  });
  const forecast = trpc.dashboard.hostelMonthlyForecast.useQuery(undefined, {
    enabled: !!query.data,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnMount: "always",
    staleTime: 60_000,
  });
  const monthName = query.data
    ? new Intl.DateTimeFormat("es-ES", { month: "long", timeZone: "UTC" }).format(new Date(`${query.data.asOfDate.slice(0, 7)}-01T12:00:00Z`))
    : "mes actual";

  return (
    <section aria-label="Comparativo mensual de cajas" className="min-w-0 space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div><h2 className="text-xl font-bold">Acumulado mensual · {monthName}</h2><p className="text-sm text-muted-foreground">Hostel y Tienda frente a los cinco años anteriores.</p></div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Periodo de comparación histórica">
          <Button size="sm" variant={mode === "month" ? "default" : "outline"} aria-pressed={mode === "month"} onClick={() => setMode("month")}>Mes completo</Button>
          <Button size="sm" variant={mode === "through-day" ? "default" : "outline"} aria-pressed={mode === "through-day"} onClick={() => setMode("through-day")}>Hasta el mismo día</Button>
        </div>
      </div>
      <p className="rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground">
        {mode === "month"
          ? "El año actual está acumulado hasta hoy; los históricos importados corresponden al mes completo. El porcentaje indica la variación frente a ese total, no un crecimiento interanual de periodos equivalentes."
          : "Compara del día 1 hasta el mismo día de cada año. Los históricos guardados solo como total mensual no permiten esta comparación mientras el periodo sea parcial: se muestran sin datos, sin estimaciones."}
        {" "}Se usan las Z de cajas cerradas guardadas, sin sumar la X provisional. Este bloque es independiente del filtro de periodo del dashboard.
      </p>
      {query.isLoading ? (
        <div className="grid gap-4 lg:grid-cols-2" aria-live="polite">{["Hostel", "Tienda"].map(name => <Card key={name}><CardContent className="py-10 text-sm text-muted-foreground">Cargando acumulado mensual {name}…</CardContent></Card>)}</div>
      ) : query.isError || !query.data ? (
        <Card><CardContent className="flex flex-wrap items-center justify-between gap-3 py-6"><p className="text-sm text-destructive">No se pudo cargar el comparativo mensual. Los importes no se han sustituido por cero.</p><Button variant="outline" size="sm" onClick={() => query.refetch()}>Reintentar</Button></CardContent></Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <MonthlyCashBusinessCard business="hostel" data={query.data.hostel} asOfDate={query.data.asOfDate} mode={mode} forecast={{
            total: forecast.data?.month === query.data.asOfDate.slice(0, 7) ? forecast.data.total : null,
            loading: forecast.isLoading,
            error: forecast.isError,
            message: forecast.error?.message,
            onRetry: () => { void forecast.refetch(); },
          }} />
          <MonthlyCashBusinessCard business="tienda" data={query.data.tienda} asOfDate={query.data.asOfDate} mode={mode} />
        </div>
      )}
    </section>
  );
}
