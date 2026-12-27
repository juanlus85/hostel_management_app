import { describe, expect, it } from "vitest";
import { storeSalesPeriodRange, moveStoreSalesPeriod, storeSalesImportBlocks } from "../shared/storeSalesPeriod";

describe("Periodos del histórico de Tienda", () => {
  it("consulta un único día", () => expect(storeSalesPeriodRange("2026-12-27", "day")).toEqual({ fromDate: "2026-12-27", toDate: "2026-12-27" }));
  it("incluye el domingo en la semana lunes-domingo", () => expect(storeSalesPeriodRange("2026-12-27", "week")).toEqual({ fromDate: "2026-12-21", toDate: "2026-12-27" }));
  it("resuelve semanas que atraviesan años", () => expect(storeSalesPeriodRange("2027-01-01", "week")).toEqual({ fromDate: "2026-12-28", toDate: "2027-01-03" }));
  it("resuelve febrero bisiesto", () => expect(storeSalesPeriodRange("2024-02-28", "month")).toEqual({ fromDate: "2024-02-01", toDate: "2024-02-29" }));
  it("resuelve febrero no bisiesto", () => expect(storeSalesPeriodRange("2026-02-28", "month")).toEqual({ fromDate: "2026-02-01", toDate: "2026-02-28" }));
  it("abarca el año seleccionado", () => expect(storeSalesPeriodRange("2026-12-27", "year")).toEqual({ fromDate: "2026-01-01", toDate: "2026-12-31" }));
  it("mueve el mes desde el día 31 sin saltar febrero", () => expect(moveStoreSalesPeriod("2026-01-31", "month", 1)).toBe("2026-02-01"));
  it("mueve años sin arrastrar el 29 de febrero", () => expect(moveStoreSalesPeriod("2024-02-29", "year", 1)).toBe("2025-02-01"));
  it("retrocede siete días de calendario", () => expect(moveStoreSalesPeriod("2026-03-30", "week", -1)).toBe("2026-03-23"));
  it("divide treinta días en bloques completos y conserva extremos", () => {
    const blocks = storeSalesImportBlocks("2026-11-28", "2026-12-27");
    expect(blocks).toHaveLength(5);
    expect(blocks[0]).toEqual({ fromDate: "2026-11-28", toDate: "2026-12-04" });
    expect(blocks[4]).toEqual({ fromDate: "2026-12-26", toDate: "2026-12-27" });
    expect(blocks[1].fromDate).toBe("2026-12-05");
  });
  it("permite un año bisiesto en cincuenta y tres bloques", () => expect(storeSalesImportBlocks("2024-01-01", "2024-12-31")).toHaveLength(53));
  it.each(["2026-02-30", "2026-13-01", "", "01/12/2026"])("rechaza la fecha inexistente %s", date => expect(() => storeSalesPeriodRange(date, "month")).toThrow());
  it("rechaza un rango invertido", () => expect(() => storeSalesImportBlocks("2026-12-27", "2026-12-01")).toThrow());
});
