import React, { useState } from "react";
import { BarChart3, ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { Link } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import RevenueReportView from "@/components/RevenueReportView";
import { RevenueRoomScopeSelect } from "@/components/RevenueRoomScopeSelect";
import { madridDateParts } from "@shared/provisionalExternalCash";
import {
  addRevenueDays,
  currentRevenueMonth,
  isRevenueDate,
  validateRevenueInput,
  type RevenueGroupBy,
} from "@shared/revenueManagement";

type Period = "week" | "month" | "year" | "custom";
type DateRange = { fromDate: string; toDate: string };
const periods: Array<{ id: Period; label: string }> = [
  { id: "week", label: "Semana" },
  { id: "month", label: "Mes" },
  { id: "year", label: "Año" },
  { id: "custom", label: "Personalizado" },
];
const dateLabel = (date: string) => date.split("-").reverse().join("/");
const selectStyle =
  "h-10 min-w-0 rounded-md border bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-600";

function periodRange(
  anchor: string,
  period: Exclude<Period, "custom">
): DateRange {
  if (!isRevenueDate(anchor)) throw new Error("Introduce una fecha válida.");
  if (period === "week") {
    const weekday = new Date(`${anchor}T12:00:00Z`).getUTCDay();
    const fromDate = addRevenueDays(anchor, -((weekday + 6) % 7));
    return { fromDate, toDate: addRevenueDays(fromDate, 6) };
  }
  const year = Number(anchor.slice(0, 4));
  if (period === "year")
    return {
      fromDate: `${anchor.slice(0, 4)}-01-01`,
      toDate: `${anchor.slice(0, 4)}-12-31`,
    };
  const month = Number(anchor.slice(5, 7));
  return {
    fromDate: `${anchor.slice(0, 7)}-01`,
    toDate: new Date(Date.UTC(year, month, 0, 12)).toISOString().slice(0, 10),
  };
}

function shiftAnchor(
  anchor: string,
  period: Exclude<Period, "custom">,
  direction: -1 | 1
): string {
  if (period === "week") return addRevenueDays(anchor, direction * 7);
  const date = new Date(`${anchor.slice(0, 7)}-01T12:00:00Z`);
  if (period === "month") date.setUTCMonth(date.getUTCMonth() + direction);
  else date.setUTCFullYear(date.getUTCFullYear() + direction);
  const result = date.toISOString().slice(0, 10);
  if (!isRevenueDate(result))
    throw new Error("El periodo queda fuera del intervalo de fechas admitido.");
  return result;
}

export default function RevenueManagement() {
  const { user, loading: authLoading } = useAuth();
  const isAdmin = user?.role === "admin";
  const today = madridDateParts().date;
  const [period, setPeriod] = useState<Period>("month");
  const [anchor, setAnchor] = useState(() => madridDateParts().date);
  const [customRange, setCustomRange] = useState<DateRange>(() => {
    const { fromDate, toDate } = currentRevenueMonth();
    return { fromDate, toDate };
  });
  const [draftFrom, setDraftFrom] = useState(customRange.fromDate);
  const [draftTo, setDraftTo] = useState(customRange.toDate);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [groupBy, setGroupBy] = useState<RevenueGroupBy>("day");
  const [excludeSharedRoom42, setExcludeSharedRoom42] = useState(false);
  const range = period === "custom" ? customRange : periodRange(anchor, period);
  const query = trpc.revenueManagement.getReport.useQuery(
    { ...range, groupBy, ...(excludeSharedRoom42 ? { excludeSharedRoom42: true } : {}) },
    {
      enabled: isAdmin,
      staleTime: 120_000,
      retry: false,
      refetchInterval: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    }
  );
  const report = query.data;
  const pendingChanges =
    period === "custom" &&
    (draftFrom !== customRange.fromDate || draftTo !== customRange.toDate);
  const years = Array.from(
    new Set([
      ...Array.from(
        { length: Math.min(2199, Number(today.slice(0, 4)) + 20) + 1 - 1970 },
        (_, index) => 1970 + index
      ),
      Number(anchor.slice(0, 4)),
    ])
  ).filter(year => year >= 1970 && year <= 2199).sort((a, b) => b - a);

  function changePeriod(next: Period) {
    if (next === "custom") {
      setCustomRange(range);
      setDraftFrom(range.fromDate);
      setDraftTo(range.toDate);
    }
    setPeriod(next);
    setValidationError(null);
  }

  function navigate(direction: -1 | 1) {
    try {
      if (period === "custom") {
        const days =
          (Date.parse(`${customRange.toDate}T12:00:00Z`) -
            Date.parse(`${customRange.fromDate}T12:00:00Z`)) /
            86_400_000 +
          1;
        const shifted = {
          fromDate: addRevenueDays(customRange.fromDate, days * direction),
          toDate: addRevenueDays(customRange.toDate, days * direction),
        };
        validateRevenueInput({ ...shifted, groupBy });
        setCustomRange(shifted);
        setDraftFrom(shifted.fromDate);
        setDraftTo(shifted.toDate);
      } else {
        const next = shiftAnchor(anchor, period, direction);
        validateRevenueInput({ ...periodRange(next, period), groupBy });
        setAnchor(next);
      }
      setValidationError(null);
    } catch (error) {
      setValidationError(
        error instanceof Error ? error.message : "Periodo no válido."
      );
    }
  }

  function chooseAnchor(value: string) {
    try {
      if (period === "custom") return;
      validateRevenueInput({ ...periodRange(value, period), groupBy });
      setAnchor(value);
      setValidationError(null);
    } catch (error) {
      setValidationError(
        error instanceof Error ? error.message : "Introduce una fecha válida."
      );
    }
  }

  function applyCustom(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      validateRevenueInput({ fromDate: draftFrom, toDate: draftTo, groupBy });
      setCustomRange({ fromDate: draftFrom, toDate: draftTo });
      setValidationError(null);
    } catch (error) {
      setValidationError(
        error instanceof Error
          ? error.message
          : "Introduce un intervalo válido."
      );
    }
  }

  function goToCurrent() {
    if (period === "custom") {
      const next = { fromDate: today, toDate: today };
      setCustomRange(next);
      setDraftFrom(today);
      setDraftTo(today);
    } else setAnchor(today);
    setValidationError(null);
  }

  if (authLoading)
    return (
      <p role="status" className="p-6 text-sm text-muted-foreground">
        Cargando sesión…
      </p>
    );
  if (!isAdmin)
    return (
      <p className="p-6">
        Revenue Management está disponible solo para administradores.
      </p>
    );

  return (
    <div className="mx-auto w-full min-w-0 max-w-6xl space-y-5 p-3 sm:p-6">
      <header className="min-w-0 space-y-3">
        <nav
          aria-label="Apartados de Histórico de Cajas"
          className="flex flex-wrap gap-2 text-sm"
        >
          <Link
            href="/historico-cajas"
            className="inline-flex min-h-10 items-center rounded-lg border px-3 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-600"
          >
            Histórico de Cajas
          </Link>
          <Link
            href="/historico-cajas/revenue-management"
            aria-current="page"
            className="inline-flex min-h-10 items-center rounded-lg border border-cyan-300 bg-cyan-50 px-3 font-medium text-cyan-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-600 dark:bg-cyan-950/30 dark:text-cyan-200"
          >
            Revenue Management
          </Link>
        </nav>
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold sm:text-2xl">
            <BarChart3 className="h-6 w-6 shrink-0 text-cyan-600" />
            Revenue Management
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Hostel · ingresos e inventario de Cloudbeds por fecha de estancia,
            no por fecha de cobro.
          </p>
        </div>
      </header>

      <section
        className="min-w-0 space-y-4 rounded-xl border bg-card p-3 sm:p-4"
        aria-label="Filtros del informe"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div
            className="grid w-full grid-cols-2 gap-1 rounded-lg bg-muted p-1 sm:w-auto sm:grid-cols-4"
            role="group"
            aria-label="Periodo del informe"
          >
            {periods.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                aria-pressed={period === id}
                onClick={() => changePeriod(id)}
                className={`min-h-10 rounded-md px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-600 ${period === id ? "bg-background text-cyan-700 shadow-sm dark:text-cyan-300" : "text-muted-foreground"}`}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="flex flex-wrap items-center gap-2 text-sm">
            Agrupar evolución
            <select
              aria-label="Agrupación de la evolución"
              className={selectStyle}
              value={groupBy}
              onChange={event =>
                setGroupBy(event.target.value as RevenueGroupBy)
              }
            >
              <option value="day">Día</option>
              <option value="week">Semana</option>
              <option value="month">Mes</option>
              <option value="year">Año</option>
            </select>
          </label>
        </div>

        <RevenueRoomScopeSelect
          excludeSharedRoom42={excludeSharedRoom42}
          onChange={setExcludeSharedRoom42}
        />

        {period === "custom" ? (
          <form
            onSubmit={applyCustom}
            noValidate
            className="grid min-w-0 grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_1fr_auto]"
          >
            <label className="min-w-0 space-y-1 text-sm">
              Desde
              <Input
                type="date"
                value={draftFrom}
                aria-label="Fecha inicial personalizada"
                aria-invalid={!!validationError}
                aria-describedby={
                  validationError
                    ? "revenue-filter-error"
                    : "revenue-custom-help"
                }
                className="mt-1 h-10 w-full min-w-0 max-w-full"
                onChange={event => {
                  setDraftFrom(event.target.value);
                  setValidationError(null);
                }}
              />
            </label>
            <label className="min-w-0 space-y-1 text-sm">
              Hasta
              <Input
                type="date"
                value={draftTo}
                aria-label="Fecha final personalizada"
                aria-invalid={!!validationError}
                aria-describedby={
                  validationError
                    ? "revenue-filter-error"
                    : "revenue-custom-help"
                }
                className="mt-1 h-10 w-full min-w-0 max-w-full"
                onChange={event => {
                  setDraftTo(event.target.value);
                  setValidationError(null);
                }}
              />
            </label>
            <Button
              type="submit"
              className="h-10 bg-cyan-700 text-white hover:bg-cyan-800"
            >
              Aplicar fechas
            </Button>
            <p
              id="revenue-custom-help"
              className="text-xs text-muted-foreground sm:col-span-3"
            >
              Máximo 1096 días, inclusive. Las fechas se consultan solo al
              aplicar.
              {pendingChanges
                ? " Hay cambios sin aplicar; el informe y el CSV conservan el intervalo consultado."
                : ""}
            </p>
          </form>
        ) : (
          <label className="flex min-w-0 flex-col gap-1 text-sm sm:max-w-sm">
            {period === "year"
              ? "Año del informe"
              : period === "month"
                ? "Mes del informe"
                : "Fecha de la semana (lunes a domingo)"}
            {period === "year" ? (
              <select
                aria-label="Año del informe"
                className={selectStyle}
                value={Number(anchor.slice(0, 4))}
                onChange={event =>
                  chooseAnchor(
                    `${String(event.target.value).padStart(4, "0")}-01-01`
                  )
                }
              >
                {years.map(year => (
                  <option key={year} value={year}>
                    {year}
                  </option>
                ))}
              </select>
            ) : (
              <Input
                type={period === "month" ? "month" : "date"}
                aria-label={
                  period === "month" ? "Mes del informe" : "Fecha de la semana"
                }
                className="h-10 w-full min-w-0 max-w-full"
                value={period === "month" ? anchor.slice(0, 7) : anchor}
                onChange={event =>
                  chooseAnchor(
                    period === "month"
                      ? `${event.target.value}-01`
                      : event.target.value
                  )
                }
              />
            )}
          </label>
        )}

        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
          <div
            className="flex flex-wrap items-center gap-2"
            role="group"
            aria-label="Navegar entre periodos"
          >
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-10 w-10 shrink-0"
              aria-label="Periodo anterior"
              disabled={pendingChanges}
              onClick={() => navigate(-1)}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-10 px-3"
              onClick={goToCurrent}
            >
              {period === "custom"
                ? "Hoy"
                : period === "week"
                  ? "Esta semana"
                  : period === "month"
                    ? "Este mes"
                    : "Este año"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-10 w-10 shrink-0"
              aria-label="Periodo siguiente"
              disabled={pendingChanges}
              onClick={() => navigate(1)}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
          <p className="min-w-0 text-xs text-muted-foreground">
            Periodo consultado: {dateLabel(range.fromDate)} –{" "}
            {dateLabel(range.toDate)} · fechas civiles de Madrid
          </p>
        </div>
        {validationError && (
          <p
            id="revenue-filter-error"
            role="alert"
            className="rounded-lg border border-red-200 p-3 text-sm text-red-700"
          >
            {validationError}
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          Puedes consultar pasado, presente y futuro. Las semanas son de lunes a
          domingo; no se recortan el mes ni el año a hoy. Sin actualización
          automática periódica.
        </p>
      </section>

      {query.error && (
        <div
          role="alert"
          className="space-y-2 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-900 dark:bg-red-950/20 dark:text-red-200"
        >
          <p className="font-medium">
            No se pudo {report ? "actualizar" : "consultar"} el informe de
            Cloudbeds{excludeSharedRoom42 ? " sin la habitación compartida 42" : ""}.
          </p>
          <p className="[overflow-wrap:anywhere]">{query.error.message}</p>
          <p>
            {report
              ? "Se conserva el último informe recibido para este periodo; revisa su fecha de actualización."
              : "Los datos no disponibles no se sustituyen por cero."}
          </p>
          <Button
            variant="outline"
            className="min-h-10"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw
              className={`mr-2 h-4 w-4 ${query.isFetching ? "animate-spin" : ""}`}
            />
            {query.isFetching ? "Consultando…" : "Reintentar"}
          </Button>
        </div>
      )}

      {!report && query.isFetching ? (
        <div
          role="status"
          className="rounded-xl border bg-card p-8 text-center text-sm text-muted-foreground"
        >
          Consultando Revenue Management en Cloudbeds…
        </div>
      ) : report ? (
        <RevenueReportView
          report={report}
          refreshing={query.isFetching}
          onRefresh={() => void query.refetch()}
        />
      ) : (
        !query.error && (
          <p className="rounded-xl border p-4 text-sm text-muted-foreground">
            No hay informe disponible para este periodo. No equivale a ingresos
            cero.
          </p>
        )
      )}
    </div>
  );
}
