import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Download, RefreshCw, Store, AlertTriangle } from "lucide-react";
import { Chart as ChartJS, CategoryScale, LinearScale, LineElement, PointElement, Tooltip, Filler } from "chart.js";
import { Line } from "react-chartjs-2";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { currentLoyverseOperationalDate } from "@shared/provisionalExternalCash";
import { shiftStoreBusinessDate } from "@shared/storeDailyStats";
import { moveStoreSalesPeriod, storeSalesPeriodRange, storeSalesImportBlocks, type StoreSalesPeriod } from "@shared/storeSalesPeriod";

ChartJS.register(CategoryScale, LinearScale, LineElement, PointElement, Tooltip, Filler);
const money = (value: number | null | undefined) => value == null ? "Sin datos" : new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(value);
const units = (value: number | null | undefined) => value == null ? "Sin datos" : new Intl.NumberFormat("es-ES", { maximumFractionDigits: 3 }).format(value);
const dateLabel = (date: string) => date.split("-").reverse().join("/");
const periods = [["day", "Día"], ["week", "Semana"], ["month", "Mes"], ["year", "Año"]] as const;

export default function EstadisticasTienda() {
  const { user, loading: authLoading } = useAuth();
  const isAdmin = user?.role === "admin";
  const today = currentLoyverseOperationalDate(new Date());
  const [anchor, setAnchor] = useState(today);
  const [period, setPeriod] = useState<StoreSalesPeriod>("month");
  const [sortBy, setSortBy] = useState<"amount" | "quantity">("amount");
  const [progress, setProgress] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const busy = useRef(false);
  const mounted = useRef(true);
  const automaticStarted = useRef(false);
  const range = storeSalesPeriodRange(anchor, period);
  const groupBy = period === "year" ? "month" : "day";
  const query = trpc.storeSalesHistory.get.useQuery({ ...range, groupBy, sortBy }, {
    enabled: isAdmin, staleTime: 60_000, retry: false, refetchOnWindowFocus: false,
  });
  const api = trpc.useUtils();
  const report = query.data;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  async function synchronize(mode: "recent" | "selected") {
    if (busy.current || !isAdmin) return;
    busy.current = true;
    setSyncError(null);
    const current = currentLoyverseOperationalDate(new Date());
    const selected = mode === "recent"
      ? { fromDate: shiftStoreBusinessDate(current, -29), toDate: current }
      : { fromDate: range.fromDate, toDate: range.toDate < current ? range.toDate : current };
    try {
      const blocks = storeSalesImportBlocks(selected.fromDate, selected.toDate);
      for (let index = 0; index < blocks.length; index++) {
        if (!mounted.current) break;
        const block = blocks[index];
        setProgress(`Guardando bloque ${index + 1}/${blocks.length} · ${dateLabel(block.fromDate)} – ${dateLabel(block.toDate)}`);
        await api.client.storeSalesHistory.sync.mutate(block);
        if (mounted.current) await api.storeSalesHistory.get.invalidate();
      }
    } catch (error) {
      if (mounted.current) setSyncError(error instanceof Error ? error.message : "No se ha podido sincronizar. Lo ya guardado se conserva.");
    } finally {
      busy.current = false;
      if (mounted.current) {
        setProgress(null);
        await api.storeSalesHistory.get.invalidate();
      }
    }
  }

  useEffect(() => {
    if (!isAdmin || !report || automaticStarted.current) return;
    automaticStarted.current = true;
    const last = report.coverage.lastSyncedAt;
    if (!last || !Number.isFinite(Date.parse(last)) || Date.now() - Date.parse(last) >= 3_600_000) {
      void synchronize("recent");
    }
  }, [isAdmin, report]);

  async function downloadCsv() {
    setDownloading(true);
    try {
      const result = await api.client.storeSalesHistory.exportCsv.query(range);
      const url = URL.createObjectURL(new Blob([result.csv], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = result.filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch (error) {
      setSyncError(error instanceof Error ? error.message : "No se ha podido exportar el CSV.");
    } finally { setDownloading(false); }
  }

  if (authLoading) return <p className="p-6">Cargando…</p>;
  if (!isAdmin) return <p className="p-6">Este apartado está disponible para administradores.</p>;
  const coverage = report?.coverage;
  const incomplete = !!coverage && (coverage.missingDays > 0 || coverage.partialDays > 0);
  const products = report?.products ?? [];
  const scale = Math.max(1, ...products.map(product => Math.abs(product[sortBy])));
  const currentYear = Number(today.slice(0, 4));
  const years = Array.from(new Set([currentYear, ...Array.from({ length: 5 }, (_, index) => currentYear - index - 1), ...(report?.availableYears ?? [])])).sort((a, b) => b - a);
  const next = moveStoreSalesPeriod(anchor, period, 1);
  const nextDisabled = storeSalesPeriodRange(next, period).fromDate > today;

  return (
    <div className="mx-auto w-full min-w-0 max-w-6xl space-y-5 p-3 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold sm:text-2xl"><Store className="h-6 w-6 text-violet-600" />Estadísticas Tienda</h1>
          <p className="mt-1 text-sm text-muted-foreground">Ventas por producto · archivo permanente en vuestra base de datos</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={downloadCsv} disabled={downloading || !report || !coverage || coverage.completeDays + coverage.partialDays === 0}>
            <Download className="mr-2 h-4 w-4" />{downloading ? "Exportando…" : "CSV completo"}
          </Button>
          <Button size="sm" onClick={() => void synchronize("recent")} disabled={!!progress}>
            <RefreshCw className={`mr-2 h-4 w-4 ${progress ? "animate-spin" : ""}`} />Actualizar últimos 30 días
          </Button>
        </div>
      </header>

      <section className="space-y-3 rounded-xl border bg-card p-3 sm:p-4" aria-label="Filtros del histórico">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="grid w-full grid-cols-4 gap-1 rounded-lg bg-muted p-1 sm:w-auto">
            {periods.map(([id, title]) => <button key={id} type="button" aria-pressed={period === id} onClick={() => setPeriod(id)} className={`min-h-10 rounded-md px-4 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 ${period === id ? "bg-background text-violet-700 shadow-sm" : "text-muted-foreground"}`}>{title}</button>)}
          </div>
          <label className="flex items-center gap-2 text-sm">Ordenar por
            <select aria-label="Ordenar productos" className="h-10 rounded-md border bg-background px-2" value={sortBy} onChange={event => setSortBy(event.target.value as typeof sortBy)}>
              <option value="amount">Importe</option><option value="quantity">Unidades</option>
            </select>
          </label>
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <Button variant="outline" size="icon" className="h-10 w-10 shrink-0" aria-label="Periodo anterior" onClick={() => setAnchor(moveStoreSalesPeriod(anchor, period, -1))}><ChevronLeft className="h-4 w-4" /></Button>
          {period === "year" ? (
            <select className="h-10 min-w-0 flex-1 rounded-md border bg-background px-3" aria-label="Año del histórico" value={anchor.slice(0, 4)} onChange={event => setAnchor(`${event.target.value}-01-01`)}>
              {Array.from(new Set([...years, Number(anchor.slice(0, 4))])).sort((a, b) => b - a).map(year => <option key={year} value={year}>{year}</option>)}
            </select>
          ) : (
            <Input type={period === "month" ? "month" : "date"} className="h-10 min-w-0 flex-1" aria-label="Fecha del histórico" value={period === "month" ? anchor.slice(0, 7) : anchor} max={period === "month" ? today.slice(0, 7) : today} onChange={event => {
              const value = event.target.value;
              if (value && value <= (period === "month" ? today.slice(0, 7) : today)) setAnchor(period === "month" ? `${value}-01` : value);
            }} />
          )}
          <Button variant="outline" size="icon" className="h-10 w-10 shrink-0" aria-label="Periodo siguiente" disabled={nextDisabled} onClick={() => setAnchor(next)}><ChevronRight className="h-4 w-4" /></Button>
          <Button variant="outline" className="h-10 shrink-0 px-3" onClick={() => setAnchor(today)}>Actual</Button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <p>{dateLabel(report?.fromDate ?? range.fromDate)} – {dateLabel(report?.toDate ?? (range.toDate < today ? range.toDate : today))} · jornadas 07:00–07:00 (Madrid)</p>
          <button type="button" className="min-h-9 text-violet-700 underline underline-offset-2 disabled:opacity-50" disabled={!!progress} onClick={() => void synchronize("selected")}>Importar este periodo desde Loyverse</button>
        </div>
      </section>

      {progress && <p role="status" className="rounded-lg border border-violet-200 bg-violet-50 p-3 text-sm text-violet-900">{progress}. Puedes consultar lo ya archivado; mantén abierta esta pantalla hasta terminar.</p>}
      {(syncError || query.error) && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900"><p>{syncError || query.error?.message}</p><p className="mt-1">El error no elimina las ventas guardadas.</p>{query.error && <Button variant="outline" size="sm" className="mt-2" onClick={() => void query.refetch()}>Reintentar consulta</Button>}</div>}

      {query.isLoading && !report ? <p className="py-10 text-center text-muted-foreground">Consultando el archivo…</p> : report && <>
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-xl border bg-card p-4"><p className="text-xs text-muted-foreground">Importe de los días archivados</p><p className="mt-1 text-xl font-bold text-violet-700 sm:text-3xl">{money(report.totals.amount)}</p></div>
          <div className="rounded-xl border bg-card p-4"><p className="text-xs text-muted-foreground">Unidades netas</p><p className="mt-1 text-xl font-bold sm:text-3xl">{units(report.totals.quantity)}</p></div>
        </div>
        <div className={`rounded-lg border p-3 text-sm ${incomplete ? "border-amber-200 bg-amber-50 text-amber-950" : "bg-muted/30"}`}>
          <p className="flex items-center gap-2 font-medium">{incomplete && <AlertTriangle className="h-4 w-4 shrink-0" />}{coverage?.completeDays} de {coverage?.expectedDays} jornadas completas{coverage?.partialDays ? ` · ${coverage.partialDays} provisional(es)` : ""}{coverage?.missingDays ? ` · ${coverage.missingDays} sin importar` : ""}</p>
          {incomplete && <p className="mt-1 text-xs">Los totales son de lo disponible, no del periodo completo. «Sin importar» no significa ventas cero.</p>}
        </div>
        <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[1.2fr_1fr]">
          <section className="min-w-0 rounded-xl border bg-card" aria-label="Ranking de productos">
            <div className="border-b p-4"><h2 className="font-semibold">50 productos más vendidos</h2><p className="mt-1 text-xs text-muted-foreground">Por {sortBy === "amount" ? "importe" : "unidades"} · devoluciones descontadas</p></div>
            {products.length ? <ol className="divide-y">
              {products.map((product, index) => <li key={product.key} className="flex items-start gap-3 p-3 sm:p-4">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-violet-100 text-xs font-semibold text-violet-700">{index + 1}</span>
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-medium">{product.name}</p>
                  {product.sku && <p className="mt-0.5 break-all text-xs text-muted-foreground">REF {product.sku}</p>}
                  <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs"><span>{units(product.quantity)} uds.</span><span className="font-semibold">{money(product.amount)}</span></div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true"><div className={`h-full rounded-full ${product[sortBy] < 0 ? "bg-red-400" : "bg-violet-500"}`} style={{ width: `${Math.min(100, Math.abs(product[sortBy]) / scale * 100)}%` }} /></div>
                </div>
              </li>)}
            </ol> : <p className="p-6 text-sm text-muted-foreground">{coverage && coverage.completeDays + coverage.partialDays > 0 ? "No hay ventas por producto en las jornadas archivadas de este periodo." : "Este periodo todavía no tiene datos importados."}</p>}
          </section>
          <section className="min-w-0 space-y-4 rounded-xl border bg-card p-4" aria-label="Evolución temporal">
            <div><h2 className="font-semibold">Evolución {period === "year" ? "mensual" : "diaria"}</h2><p className="mt-1 text-xs text-muted-foreground">{sortBy === "amount" ? "Importe de venta" : "Unidades netas"} de todos los productos, no solo los 50</p></div>
            <div className="relative h-56 w-full min-w-0">
              <Line data={{ labels: report.trend.map(point => point.period), datasets: [{ label: sortBy === "amount" ? "Importe (€)" : "Unidades", data: report.trend.map(point => point[sortBy]), borderColor: "#8b5cf6", backgroundColor: "rgba(139,92,246,.10)", fill: true, spanGaps: false, tension: 0.15, pointRadius: report.trend.length > 40 ? 0 : 3 }] }} options={{ responsive: true, maintainAspectRatio: false, scales: { x: { ticks: { maxTicksLimit: 6, maxRotation: 0 } }, y: { beginAtZero: true } }, plugins: { tooltip: { callbacks: { afterLabel: context => { const point = report.trend[context.dataIndex]; return `${point.coveredDays}/${point.expectedDays} jornadas archivadas`; } } } } }} />
            </div>
            <details className="text-xs"><summary className="cursor-pointer py-2 font-medium">Ver datos de la evolución</summary><div className="max-h-64 overflow-auto"><table className="w-full text-left"><thead><tr><th className="py-2">Periodo</th><th className="py-2 text-right">Unidades</th><th className="py-2 text-right">Importe</th><th className="py-2 text-right">Días</th></tr></thead><tbody>{report.trend.map(point => <tr key={point.period} className="border-t"><td className="py-2 pr-2">{point.period}</td><td className="text-right">{units(point.quantity)}</td><td className="whitespace-nowrap text-right">{money(point.amount)}</td><td className="text-right">{point.coveredDays}/{point.expectedDays}</td></tr>)}</tbody></table></div></details>
          </section>
        </div>
      </>}
      <footer className="space-y-1 rounded-xl bg-muted/40 p-4 text-xs leading-relaxed text-muted-foreground">
        <p>Se conservan todos los productos en MySQL. El CSV exporta todos los registros diarios del periodo, aunque no entren en el ranking.</p>
        <p>Importe final de las líneas tras descuentos y devoluciones; impuestos incluidos según los importes enviados por Loyverse. Tickets anulados excluidos. No modifica stock ni cajas.</p>
        <p>Loyverse limita esta cuenta a 31 días. Lo archivado aquí no caduca. La captura se realiza al abrir esta pantalla (como máximo una vez por hora) o al actualizar: si no la abres durante más de 31 días pueden quedar huecos irrecuperables sin ampliar el plan de Loyverse.</p>
        {coverage?.firstDate && <p>Archivo disponible: {dateLabel(coverage.firstDate)} – {dateLabel(coverage.lastDate ?? coverage.firstDate)}{coverage.lastSyncedAt ? ` · última actualización ${new Date(coverage.lastSyncedAt).toLocaleString("es-ES", { timeZone: "Europe/Madrid" })}` : ""}</p>}
      </footer>
    </div>
  );
}
