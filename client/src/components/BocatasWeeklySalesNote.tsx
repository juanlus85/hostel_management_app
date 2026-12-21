import React from "react";
import type { BocatasWeeklySalesResult } from "../../../server/bocatasWeeklySales";

export function BocatasWeeklySalesNote({ handle, data, pending, error }: {
  handle?: string;
  data?: BocatasWeeklySalesResult;
  pending?: boolean;
  error?: boolean;
}) {
  const className = "mt-1 text-[11px] font-normal leading-4 text-muted-foreground";
  if (!handle) return <p className={className} title="Vincula un artículo para ver ventas">Sin vincular</p>;
  if (pending) return <p className={className}>Cargando ventas de la semana anterior…</p>;
  if (data?.status === "not_configured") return <p className={className}>Loyverse no configurado</p>;
  if (error || !data || data.status !== "ready") return <p className={className}>Ventas no disponibles</p>;
  const units = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 3 }).format(data.unitsByHandle[handle] ?? 0);
  const shortDate = (date: string) => date.slice(5).split("-").reverse().join("/");
  return (
    <p className={className} title={`Unidades netas vendidas de lunes a domingo, del ${data.startDate.split("-").reverse().join("/")} al ${data.endDate.split("-").reverse().join("/")}. Jornadas 07:00–07:00, hora de Sevilla. Devoluciones descontadas; tickets cancelados excluidos.`}>
      <span className="block whitespace-nowrap">{units} uds. vendidas</span>
      <span className="block">{shortDate(data.startDate)}–{shortDate(data.endDate)}</span>
    </p>
  );
}
