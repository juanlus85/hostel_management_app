import React, { useEffect, useRef, useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { trpc } from "@/lib/trpc";

export function HistoricalForecastDetails({
  year, month, total, loading, error, message, onRetry,
}: {
  year: number;
  month: number;
  total: number | null;
  loading: boolean;
  error: boolean;
  message?: string;
  onRetry: () => void;
}) {
  const label = new Intl.DateTimeFormat("es-ES", { month: "long", timeZone: "UTC" })
    .format(new Date(Date.UTC(year, month - 1, 1)));
  return (
    <div className="space-y-2 text-sm" aria-live="polite">
      <p className="font-semibold capitalize">Reservas · {label} {year}</p>
      {loading ? <p className="text-muted-foreground">Consultando Cloudbeds…</p> : error || total === null ? (
        <>
          <p>Estimación no disponible.</p>
          {message && <p className="break-words text-xs text-muted-foreground">{message}</p>}
          <Button size="sm" variant="outline" onClick={onRetry}>Reintentar</Button>
        </>
      ) : (
        <>
          <p className="text-xl font-semibold text-cyan-700">{new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(total)}</p>
          <p className="text-xs text-muted-foreground">Estimación del mes completo según reservas existentes, cobradas o no.</p>
          <p className="text-xs text-muted-foreground">Cloudbeds · alojamiento sin impuestos ni tasas. No se suma a las cajas.</p>
        </>
      )}
    </div>
  );
}

export default function HistoricalMonthForecast({ year, month, children }: {
  year: number;
  month: number;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelTimer = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  const schedule = (value: boolean, delay: number) => {
    cancelTimer();
    timer.current = setTimeout(() => { timer.current = null; setOpen(value); }, delay);
  };
  useEffect(() => () => { if (timer.current !== null) clearTimeout(timer.current); }, []);

  const query = trpc.dashboard.hostelMonthlyForecast.useQuery({ year, month }, {
    enabled: open,
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 2 * 60_000,
  });
  const expectedMonth = `${year}-${String(month).padStart(2, "0")}`;

  return (
    <Popover open={open} onOpenChange={value => { cancelTimer(); setOpen(value); }}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Ver estimación de reservas de ${String(month).padStart(2, "0")}/${year}`}
          className="-mx-1 inline-flex min-h-7 min-w-7 cursor-help items-center justify-center rounded-sm px-1 hover:bg-cyan-50 hover:text-cyan-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-600"
          onPointerEnter={event => { if (event.pointerType === "mouse") schedule(true, 250); }}
          onPointerLeave={event => { if (event.pointerType === "mouse") schedule(false, 150); }}
        >{children}</button>
      </PopoverTrigger>
      <PopoverContent
        className="w-72 max-w-[calc(100vw-2rem)]"
        onOpenAutoFocus={event => event.preventDefault()}
        onPointerEnter={cancelTimer}
        onPointerLeave={event => { if (event.pointerType === "mouse") schedule(false, 150); }}
      >
        <HistoricalForecastDetails
          year={year}
          month={month}
          total={query.data?.month === expectedMonth ? query.data.total : null}
          loading={query.isLoading}
          error={query.isError}
          message={query.error?.message}
          onRetry={() => { void query.refetch(); }}
        />
      </PopoverContent>
    </Popover>
  );
}
