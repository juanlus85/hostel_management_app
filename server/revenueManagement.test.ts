import { describe, expect, it } from "vitest";
import { addRevenueDays, buildRevenueReport, currentRevenueMonth, isRevenueDate, revenueMetrics, validateRevenueInput } from "../shared/revenueManagement";

const now = new Date("2027-01-15T12:00:00Z");
const input = { fromDate: "2027-01-01", toDate: "2027-01-02", groupBy: "month" as const };
const rows = [
  { date: "2027-01-01", roomRevenue: 200, roomsSold: 4, roomsAvailable: 10 },
  { date: "2027-01-02", roomRevenue: 750, roomsSold: 6, roomsAvailable: 10 },
];

describe("Cálculos de Revenue Management", () => {
  it("pondera por noches y no promedia ADR ni porcentajes", () => {
    const report = buildRevenueReport(input, rows, { now });
    expect(report.totals).toEqual({ roomRevenue: 950, roomsSold: 10, roomsAvailable: 20, adr: 95, revpar: 47.5, occupancy: 50 });
    expect(report.trend[0].adr).toBe(95);
    expect(report.coverage.coveredDays).toBe(2);
  });
  it("conserva la exclusión elegida sin restar capacidad ni cambiar las métricas del informe recibido", () => {
    const report = buildRevenueReport({ ...input, excludeSharedRoom42: true }, rows, { now });
    expect(report.excludeSharedRoom42).toBe(true);
    expect(report.totals).toEqual(buildRevenueReport(input, rows, { now }).totals);
    expect(() => validateRevenueInput({ ...input, excludeSharedRoom42: "true" as unknown as boolean })).toThrow("filtro");
  });
  it("mantiene cero real y evita dividir por cero", () => {
    expect(revenueMetrics(0, 0, 10)).toEqual({ roomRevenue: 0, roomsSold: 0, roomsAvailable: 10, adr: null, revpar: 0, occupancy: 0 });
    expect(revenueMetrics(0, 0, 0).revpar).toBeNull();
  });
  it("conserva ajustes negativos de ingreso", () => {
    expect(revenueMetrics(-40, 2, 10)).toEqual({ roomRevenue: -40, roomsSold: 2, roomsAvailable: 10, adr: -20, revpar: -4, occupancy: 20 });
  });
  it("suma céntimos sin errores binarios", () => {
    const report = buildRevenueReport(input, rows.map(row => ({ ...row, roomRevenue: 19.99 })), { now });
    expect(report.totals.roomRevenue).toBe(39.98);
  });
  it("no inventa datos cuando faltan jornadas", () => {
    const report = buildRevenueReport(input, [rows[0]], { now });
    expect(report.totals.roomRevenue).toBeNull();
    expect(report.totals.occupancy).toBeNull();
    expect(report.coverage.missingDays).toEqual(["2027-01-02"]);
    expect(report.warnings.join(" ")).toContain("Cobertura incompleta");
  });
  it("sin capacidad conserva ingresos y ADR pero no inventa RevPAR ni ocupación", () => {
    const report = buildRevenueReport(input, rows.map(row => ({ ...row, roomsAvailable: null })), { now });
    expect(report.totals.roomRevenue).toBe(950);
    expect(report.totals.adr).toBe(95);
    expect(report.totals.revpar).toBeNull();
    expect(report.totals.occupancy).toBeNull();
  });
  it("rechaza días duplicados y fuera de rango", () => {
    expect(() => buildRevenueReport(input, [rows[0], rows[0]])).toThrow(/duplicados/);
    expect(() => buildRevenueReport(input, [{ ...rows[0], date: "2027-01-03" }])).toThrow(/fuera/);
  });
  it("identifica pasado, presente y futuro por fecha de estancia", () => {
    const report = buildRevenueReport({ fromDate: "2027-01-14", toDate: "2027-01-16", groupBy: "day" }, [], { now });
    expect(report.trend.map(row => row.phase)).toEqual(["past", "current", "future"]);
    expect(report.coverage.futureDays).toBe(1);
  });
  it("agrupa semanas de lunes a domingo sin perder extremos del periodo", () => {
    const report = buildRevenueReport({ fromDate: "2027-01-03", toDate: "2027-01-04", groupBy: "week" }, [], { now });
    expect(report.trend.map(row => row.period)).toEqual(["2026-12-28", "2027-01-04"]);
    expect(report.trend.map(row => row.expectedDays)).toEqual([1, 1]);
  });
  it("agrupa años y meses cruzando el cambio de año", () => {
    const report = buildRevenueReport({ fromDate: "2026-12-31", toDate: "2027-01-01", groupBy: "year" }, [], { now });
    expect(report.trend.map(row => row.period)).toEqual(["2026", "2027"]);
  });
  it("rechaza fechas inválidas, rango invertido y periodo excesivo", () => {
    expect(isRevenueDate("2027-02-29")).toBe(false);
    expect(isRevenueDate("2028-02-29")).toBe(true);
    expect(() => validateRevenueInput({ ...input, fromDate: "2027-01-03" })).toThrow();
    expect(() => validateRevenueInput({ ...input, toDate: "2031-01-01" })).toThrow(/tres años/);
    expect(() => revenueMetrics(100, -1, 10)).toThrow();
  });
  it("el mes completo del dashboard sigue la fecha de Madrid", () => {
    expect(currentRevenueMonth(new Date("2026-12-31T23:30:00Z"))).toEqual({ fromDate: "2027-01-01", toDate: "2027-01-31", groupBy: "day" });
    expect(currentRevenueMonth(new Date("2028-02-20T12:00:00Z")).toDate).toBe("2028-02-29");
    expect(addRevenueDays("2027-03-28", 1)).toBe("2027-03-29");
  });
});
