import React, { useEffect, useState } from "react";
import { CalendarDays, Clock } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { trpc } from "@/lib/trpc";
import { madridDateParts } from "@shared/provisionalExternalCash";
import type { Shift } from "../../../drizzle/schema";

type TodayShift = Pick<Shift, "id" | "userId" | "scheduledStart" | "scheduledEnd" | "status">;
type ShiftEmployee = { id: number; name: string | null; username?: string | null };

const shiftStates = {
  scheduled: { label: "Programado", className: "border-blue-200 bg-blue-50 text-blue-800" },
  in_progress: { label: "En curso", className: "border-emerald-200 bg-emerald-50 text-emerald-800" },
  completed: { label: "Completado", className: "border-slate-200 bg-slate-100 text-slate-700" },
  cancelled: { label: "Cancelado", className: "border-red-200 bg-red-50 text-red-800" },
};

export function TodayShiftsCard({
  date, shifts, employees, loading, error, onRetry,
}: {
  date: string;
  shifts: TodayShift[];
  employees: ShiftEmployee[];
  loading: boolean;
  error: boolean;
  onRetry: () => void;
}) {
  const employeeNames = new Map(employees.map(employee => [
    employee.id, employee.name?.trim() || employee.username?.trim() || `Empleado #${employee.id}`,
  ]));

  return (
    <Card className="min-w-0" aria-label="Turnos de hoy">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-1.5">
          <CardTitle className="flex items-center gap-2 text-lg">
            <CalendarDays className="h-5 w-5 shrink-0 text-primary" />Turnos de hoy
          </CardTitle>
          <CardDescription>{date.split("-").reverse().join("/")} · Horario de Sevilla</CardDescription>
        </div>
        <Button asChild variant="outline" className="w-full shrink-0 sm:w-auto">
          <Link href="/turnos?view=week">Ver turnos</Link>
        </Button>
      </CardHeader>
      <CardContent>
        {loading ? (
          <p role="status" className="py-3 text-sm text-muted-foreground">Cargando turnos de hoy…</p>
        ) : error ? (
          <div role="alert" className="flex flex-col gap-3 rounded-lg border border-red-200 p-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-red-700">No se pudieron cargar los turnos de hoy.</p>
            <Button variant="outline" className="shrink-0" onClick={onRetry}>Reintentar</Button>
          </div>
        ) : shifts.length === 0 ? (
          <p className="py-3 text-sm text-muted-foreground">No hay turnos asignados para hoy.</p>
        ) : (
          <ul className="divide-y rounded-lg border" aria-label="Empleados y horarios de hoy">
            {shifts.map(shift => {
              const state = shiftStates[shift.status];
              return (
                <li key={shift.id} className="flex min-w-0 flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                  <p className="min-w-0 break-words text-sm font-semibold">
                    {employeeNames.get(shift.userId) || `Empleado #${shift.userId}`}
                  </p>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2 sm:shrink-0">
                    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-sm tabular-nums">
                      <Clock className="h-4 w-4 text-muted-foreground" />
                      {shift.scheduledStart} – {shift.scheduledEnd}
                    </span>
                    <span className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${state.className}`}>
                      {state.label}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export default function TodayShifts({ enabled = true }: { enabled?: boolean }) {
  const [date, setDate] = useState(() => madridDateParts().date);

  useEffect(() => {
    const updateDate = () => setDate(madridDateParts().date);
    const onVisible = () => {
      if (document.visibilityState === "visible") updateDate();
    };
    window.addEventListener("focus", updateDate);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", updateDate);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const options = {
    enabled,
    retry: false,
    staleTime: 0,
    refetchOnMount: "always" as const,
    refetchOnWindowFocus: true,
  };
  const shifts = trpc.shifts.list.useQuery({ startDate: date, endDate: date }, options);
  const employees = trpc.users.list.useQuery(undefined, options);

  return (
    <TodayShiftsCard
      date={date}
      shifts={shifts.data || []}
      employees={employees.data || []}
      loading={!enabled || shifts.isLoading || employees.isLoading}
      error={shifts.isError || employees.isError}
      onRetry={() => { void shifts.refetch(); void employees.refetch(); }}
    />
  );
}
