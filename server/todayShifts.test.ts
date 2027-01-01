import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import TodayShifts, { TodayShiftsCard } from "../client/src/components/TodayShifts";

const queries = vi.hoisted(() => ({ shifts: vi.fn(), employees: vi.fn() }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    shifts: { list: { useQuery: queries.shifts } },
    users: { list: { useQuery: queries.employees } },
  },
}));

const queryResult = (data: unknown) => ({ data, isLoading: false, isError: false, refetch: vi.fn() });
const render = (element: ReturnType<typeof createElement>) => renderToStaticMarkup(
  createElement(Router, { ssrPath: "/", children: element })
);
const card = (props: Partial<Parameters<typeof TodayShiftsCard>[0]> = {}) => render(
  createElement(TodayShiftsCard, {
    date: "2027-01-01", shifts: [], employees: [], loading: false, error: false,
    onRetry: vi.fn(), ...props,
  })
);

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  queries.shifts.mockReturnValue(queryResult([]));
  queries.employees.mockReturnValue(queryResult([]));
});
afterEach(() => vi.useRealTimers());

describe("Turnos de hoy en el dashboard", () => {
  it.each([
    ["2026-12-31T23:30:00Z", "2027-01-01"],
    ["2027-01-01T04:00:00Z", "2027-01-01"],
    ["2027-07-01T22:30:00Z", "2027-07-02"],
    ["2027-03-28T01:30:00Z", "2027-03-28"],
  ])("consulta únicamente el día civil de Sevilla para %s", (now, date) => {
    vi.setSystemTime(new Date(now));
    render(createElement(TodayShifts));
    expect(queries.shifts).toHaveBeenCalledWith(
      { startDate: date, endDate: date },
      expect.objectContaining({ enabled: true, refetchOnMount: "always", refetchOnWindowFocus: true })
    );
    expect(queries.employees).toHaveBeenCalledWith(undefined, expect.objectContaining({ enabled: true }));
  });

  it("no consulta antes de tener un usuario autenticado", () => {
    render(createElement(TodayShifts, { enabled: false }));
    expect(queries.shifts.mock.calls[0][1].enabled).toBe(false);
    expect(queries.employees.mock.calls[0][1].enabled).toBe(false);
  });

  it("muestra empleado, horario, fecha y estado guardado", () => {
    const html = card({
      employees: [{ id: 3, name: "María López" }],
      shifts: [{ id: 1, userId: 3, scheduledStart: "09:00", scheduledEnd: "17:00", status: "in_progress" }],
    });
    expect(html).toContain("María López");
    expect(html).toContain("09:00");
    expect(html).toContain("17:00");
    expect(html).toContain("En curso");
    expect(html).toContain("01/01/2027");
    expect(html).toContain('href="/turnos?view=week"');
  });

  it.each([
    ["scheduled", "Programado"], ["in_progress", "En curso"],
    ["completed", "Completado"], ["cancelled", "Cancelado"],
  ] as const)("presenta el estado %s con texto, no solo color", (status, label) => {
    expect(card({ shifts: [{ id: 1, userId: 7, scheduledStart: "22:00", scheduledEnd: "06:00", status }] })).toContain(label);
  });

  it("conserva turnos sin nombre y permite usar el nombre de usuario", () => {
    const html = card({
      employees: [{ id: 1, name: "", username: "recepcion" }],
      shifts: [
        { id: 1, userId: 1, scheduledStart: "08:00", scheduledEnd: "12:00", status: "scheduled" },
        { id: 2, userId: 8, scheduledStart: "12:00", scheduledEnd: "16:00", status: "scheduled" },
      ],
    });
    expect(html).toContain("recepcion");
    expect(html).toContain("Empleado #8");
  });

  it("distingue ausencia, carga y error sin presentar un fallo como día vacío", () => {
    expect(card()).toContain("No hay turnos asignados para hoy.");
    const loading = card({ loading: true });
    expect(loading).toContain("Cargando turnos de hoy");
    expect(loading).not.toContain("No hay turnos asignados");
    const error = card({ error: true });
    expect(error).toContain("No se pudieron cargar los turnos de hoy.");
    expect(error).toContain("Reintentar");
    expect(error).not.toContain("No hay turnos asignados");
  });
});
