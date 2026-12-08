import { useState } from "react";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import {
  BarElement,
  CategoryScale,
  Chart as ChartJS,
  LinearScale,
  Tooltip,
  Legend,
} from "chart.js";
import { Bar } from "react-chartjs-2";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type {
  LoyverseDashboardProduct,
  LoyverseDashboardReceipt,
} from "@shared/provisionalExternalCash";
import { shiftStoreBusinessDate } from "@shared/storeDailyStats";

ChartJS.register(CategoryScale, LinearScale, BarElement, Tooltip, Legend);

const euro = (amount: number | string) =>
  new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(
    Number(amount)
  );

type StoreDay = {
  status: string;
  businessDate: string;
  latestReceipts: LoyverseDashboardReceipt[];
  topProducts: LoyverseDashboardProduct[];
  stats: {
    total: number;
    receiptCount: number;
    averageTicket: number;
    unitsSold: number;
    hourlySales: Array<{ hour: string; total: number; receiptCount: number }>;
  };
};

type Props = {
  date: string;
  today: string;
  onDateChange: (date: string) => void;
  data?: StoreDay;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  onReceipt: (receipt: LoyverseDashboardReceipt) => void;
};

export function StoreDailyStatistics({
  date,
  today,
  onDateChange,
  data,
  loading,
  error,
  onRetry,
  onReceipt,
}: Props) {
  const [tab, setTab] = useState<"products" | "summary" | "tickets">(
    "products"
  );
  const products = data?.topProducts || [];
  const receipts = data?.latestReceipts || [];
  const stats = data?.stats;
  const maxQuantity = Math.max(1, ...products.map(product => product.quantity));
  const sectionClass = (id: typeof tab) =>
    `${tab === id ? "block" : "hidden"} min-w-0 md:block`;

  return (
    <div className="flex min-h-0 min-w-0 flex-col overflow-hidden">
      <div className="shrink-0 space-y-3 border-b px-4 py-3 sm:px-0">
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="icon"
            className="h-10 w-10 shrink-0"
            aria-label="Jornada anterior"
            onClick={() => onDateChange(shiftStoreBusinessDate(date, -1))}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Input
            type="date"
            aria-label="Fecha de la jornada de tienda"
            value={date}
            max={today}
            onChange={event => {
              const value = event.target.value;
              if (value && value <= today) onDateChange(value);
            }}
            className="h-10 min-w-0 flex-1"
          />
          <Button
            variant="outline"
            size="icon"
            className="h-10 w-10 shrink-0"
            aria-label="Jornada siguiente"
            disabled={date >= today}
            onClick={() => onDateChange(shiftStoreBusinessDate(date, 1))}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
          <Button
            variant="outline"
            className="h-10 shrink-0 px-3"
            disabled={date === today}
            onClick={() => onDateChange(today)}
          >
            Hoy
          </Button>
        </div>
        <div
          className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1 md:hidden"
          aria-label="Ver estadísticas de tienda"
        >
          {(
            [
              ["products", "Artículos"],
              ["summary", "Resumen"],
              ["tickets", "Tickets"],
            ] as const
          ).map(([id, label]) => (
            <button
              type="button"
              key={id}
              aria-pressed={tab === id}
              onClick={() => setTab(id)}
              className={`min-h-10 rounded-md px-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 ${tab === id ? "bg-background text-violet-700 shadow-sm" : "text-muted-foreground"}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div
        className="min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain px-4 py-4 sm:px-0"
        aria-live="polite"
        aria-busy={loading}
      >
        {loading ? (
          <p className="py-12 text-center text-sm text-muted-foreground">
            Cargando jornada…
          </p>
        ) : error || data?.status !== "ready" ? (
          <div className="space-y-3 rounded-lg border border-dashed p-5 text-sm">
            <p>
              {data?.status === "not_configured"
                ? "La conexión con Loyverse no está configurada."
                : "No se ha podido cargar esta jornada. No se muestran importes para evitar confundirlos con ventas reales."}
            </p>
            <Button variant="outline" onClick={onRetry}>
              <RefreshCw className="mr-2 h-4 w-4" />
              Reintentar
            </Button>
          </div>
        ) : (
          <div className="grid min-w-0 gap-6 md:grid-cols-2">
            <section className={sectionClass("products")}>
              <h3 className="mb-3 text-sm font-semibold">
                15 artículos más vendidos{" "}
                <span className="font-normal text-muted-foreground">
                  · por unidades
                </span>
              </h3>
              {products.length ? (
                <div className="divide-y overflow-hidden rounded-xl border">
                  {products.map((product, index) => (
                    <div
                      key={product.name}
                      className="flex items-start gap-2.5 p-3"
                    >
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-violet-100 text-xs font-bold text-violet-700">
                        {index + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="break-words text-sm font-medium">
                          {product.name}
                        </p>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {product.quantity} unidades
                        </p>
                        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-violet-50">
                          <div
                            className="h-full rounded-full bg-violet-400"
                            style={{
                              width: `${(Math.max(0, product.quantity) / maxQuantity) * 100}%`,
                            }}
                          />
                        </div>
                      </div>
                      <p className="shrink-0 whitespace-nowrap text-sm font-semibold tabular-nums">
                        {euro(product.total)}
                      </p>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
                  No hay artículos vendidos en esta jornada.
                </p>
              )}
            </section>
            <section className={sectionClass("summary")}>
              <h3 className="mb-3 text-sm font-semibold">
                Resumen de la jornada
              </h3>
              <div className="grid grid-cols-2 gap-2">
                {[
                  ["Ventas", euro(stats?.total || 0)],
                  ["Tickets", stats?.receiptCount || 0],
                  ["Ticket medio", euro(stats?.averageTicket || 0)],
                  ["Unidades", stats?.unitsSold || 0],
                ].map(([label, value]) => (
                  <div
                    key={label}
                    className="min-w-0 rounded-xl border bg-violet-50/40 p-3"
                  >
                    <p className="text-xs text-muted-foreground">{label}</p>
                    <p className="mt-1 break-words text-xl font-bold tabular-nums text-violet-800">
                      {value}
                    </p>
                  </div>
                ))}
              </div>
              <div className="mt-4 rounded-xl border p-3">
                <h4 className="text-sm font-semibold">Ventas por hora</h4>
                <p className="mt-1 text-xs text-muted-foreground">
                  Jornada de 07:00 a 07:00 · hora de Sevilla
                </p>
                <div
                  className="relative mt-3 h-48 min-w-0"
                  role="img"
                  aria-label="Gráfico de ventas por hora de la jornada, disponible también como tabla"
                >
                  <Bar
                    data={{
                      labels: stats?.hourlySales.map(item => item.hour) || [],
                      datasets: [
                        {
                          label: "Ventas",
                          data:
                            stats?.hourlySales.map(item => item.total) || [],
                          backgroundColor: "#8b5cf6",
                          borderRadius: 3,
                        },
                      ],
                    }}
                    options={{
                      responsive: true,
                      maintainAspectRatio: false,
                      animation: false,
                      plugins: {
                        legend: { display: false },
                        tooltip: {
                          callbacks: {
                            label: context => euro(Number(context.raw)),
                          },
                        },
                      },
                      scales: {
                        x: {
                          grid: { display: false },
                          ticks: { maxTicksLimit: 6, maxRotation: 0 },
                        },
                        y: {
                          beginAtZero: true,
                          ticks: {
                            maxTicksLimit: 5,
                            callback: value => `${value} €`,
                          },
                        },
                      },
                    }}
                  />
                </div>
                <details className="mt-2 text-xs">
                  <summary className="cursor-pointer py-2 text-violet-700">
                    Ver importes por hora
                  </summary>
                  <table className="w-full text-left">
                    <thead>
                      <tr>
                        <th className="py-1">Hora</th>
                        <th>Tickets</th>
                        <th className="text-right">Ventas</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stats?.hourlySales.map(item => (
                        <tr key={item.hour} className="border-t">
                          <td className="py-1">{item.hour}</td>
                          <td>{item.receiptCount}</td>
                          <td className="text-right tabular-nums">
                            {euro(item.total)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              </div>
              <p className="mt-3 text-xs text-muted-foreground">
                Calculado con todos los tickets de la jornada, no solo los
                últimos 15.
                {date === today ? " La jornada actual es provisional." : ""}
              </p>
            </section>
            <section className={`${sectionClass("tickets")} md:col-span-2`}>
              <h3 className="mb-3 text-sm font-semibold">
                Últimos {receipts.length} tickets{" "}
                <span className="font-normal text-muted-foreground">
                  · pulsa para ver el recibo
                </span>
              </h3>
              {receipts.length ? (
                <div className="grid gap-2 md:grid-cols-2">
                  {receipts.map(receipt => (
                    <button
                      key={receipt.id}
                      type="button"
                      onClick={() => onReceipt(receipt)}
                      className="flex w-full min-w-0 items-center justify-between gap-3 rounded-lg border bg-card p-3 text-left hover:border-violet-300 hover:bg-violet-50/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold">
                          Ticket {receipt.number}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {receipt.createdAt &&
                          Number.isFinite(Date.parse(receipt.createdAt))
                            ? new Intl.DateTimeFormat("es-ES", {
                                timeZone: "Europe/Madrid",
                                hour: "2-digit",
                                minute: "2-digit",
                              }).format(new Date(receipt.createdAt))
                            : "—"}{" "}
                          · {receipt.lines.length} artículos
                        </p>
                      </div>
                      <p className="shrink-0 font-semibold tabular-nums text-violet-700">
                        {euro(receipt.total)}
                      </p>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
                  No hay tickets en esta jornada.
                </p>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
