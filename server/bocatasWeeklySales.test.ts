import { describe, expect, it, vi } from "vitest";
import {
  aggregateBocatasSalesByHandle,
  getPreviousBocatasSalesWeek,
} from "../shared/bocatasWeeklySales";
import { compactLoyverseHandle } from "./loyverseInventory";

const period = { startDate: "2026-12-14", endDate: "2026-12-20" };
const handle = compactLoyverseHandle("item-1", "variant-1");
const legacyHandle = "loyverse:item-1:variant-1";

function line(quantity: unknown = 1, overrides: Record<string, unknown> = {}) {
  return { item_id: "item-1", variant_id: "variant-1", quantity, ...overrides };
}

function ticket(
  lines: Array<Record<string, unknown>> = [line()],
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    created_at: "2026-12-15T09:00:00.000Z",
    receipt_type: "SALE",
    line_items: lines,
    ...overrides,
  };
}

function expectTotal(
  receipts: Array<Record<string, unknown>>,
  quantity: number
) {
  expect(aggregateBocatasSalesByHandle(receipts, period)).toEqual({
    [handle]: quantity,
    [legacyHandle]: quantity,
  });
}

function deepFreeze(value: unknown): void {
  if (!value || typeof value !== "object") return;
  Object.freeze(value);
  for (const nested of Object.values(value)) deepFreeze(nested);
}

describe("semana civil anterior de Bocatas en Madrid", () => {
  it("devuelve del 14 al 20 de diciembre para el 21/12/2026 y usa now por defecto", () => {
    const now = new Date("2026-12-21T10:00:00.000Z");
    expect(getPreviousBocatasSalesWeek(now)).toEqual(period);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(now);
      expect(getPreviousBocatasSalesWeek()).toEqual(period);
    } finally {
      vi.useRealTimers();
    }
  });

  it("mantiene el mismo período en cualquier día de la semana civil", () => {
    for (let day = 21; day <= 27; day += 1) {
      expect(
        getPreviousBocatasSalesWeek(new Date(`2026-12-${day}T12:00:00.000Z`))
      ).toEqual(period);
    }
  });

  it("cambia de semana a medianoche de Madrid aunque UTC siga en domingo", () => {
    expect(
      getPreviousBocatasSalesWeek(new Date("2026-12-20T22:59:59.999Z"))
    ).toEqual({ startDate: "2026-12-07", endDate: "2026-12-13" });
    expect(
      getPreviousBocatasSalesWeek(new Date("2026-12-20T23:00:00.000Z"))
    ).toEqual(period);
  });

  it("el lunes antes de las 07:00 ya pertenece a la semana civil nueva", () => {
    expect(
      getPreviousBocatasSalesWeek(new Date("2026-12-21T05:59:59.999Z"))
    ).toEqual(period);
    expect(
      getPreviousBocatasSalesWeek(new Date("2026-12-21T06:00:00.000Z"))
    ).toEqual(period);
  });

  it("resuelve enero y el cambio de año con fechas string lunes-domingo", () => {
    for (const [now, expected] of [
      ["2026-01-01", { startDate: "2025-12-22", endDate: "2025-12-28" }],
      ["2027-01-01", { startDate: "2026-12-21", endDate: "2026-12-27" }],
      ["2027-01-04", { startDate: "2026-12-28", endDate: "2027-01-03" }],
    ] as const) {
      const result = getPreviousBocatasSalesWeek(new Date(`${now}T12:00:00Z`));
      expect(result).toEqual(expected);
      expect(typeof result.startDate).toBe("string");
      expect(typeof result.endDate).toBe("string");
    }
  });

  it("calcula la semana anterior tras el cambio al horario de verano", () => {
    expect(
      getPreviousBocatasSalesWeek(new Date("2026-03-29T22:30:00Z"))
    ).toEqual({ startDate: "2026-03-23", endDate: "2026-03-29" });
  });

  it("calcula la semana anterior tras el cambio al horario de invierno", () => {
    expect(
      getPreviousBocatasSalesWeek(new Date("2026-10-25T23:30:00Z"))
    ).toEqual({ startDate: "2026-10-19", endDate: "2026-10-25" });
  });

  it("no depende de la TZ del proceso para la semana ni las jornadas", () => {
    const originalTZ = process.env.TZ;
    try {
      for (const timezone of ["UTC", "America/New_York", "Asia/Tokyo"]) {
        process.env.TZ = timezone;
        expect(
          getPreviousBocatasSalesWeek(new Date("2026-12-20T23:30:00Z"))
        ).toEqual(period);
        expectTotal(
          [
            ticket([line(2)], { created_at: "2026-12-14T06:00:00Z" }),
            ticket([line(3)], { created_at: "2026-12-21T05:59:59Z" }),
            ticket([line(50)], { created_at: "2026-12-21T06:00:00Z" }),
          ],
          5
        );
      }
    } finally {
      if (originalTZ === undefined) delete process.env.TZ;
      else process.env.TZ = originalTZ;
    }
  });
});

describe("ventas semanales de Bocatas por vínculo Loyverse", () => {
  it("incluye desde el lunes a las 07:00 hasta el lunes siguiente a las 07:00 excluido", () => {
    expectTotal(
      [
        ticket([line(100)], { created_at: "2026-12-14T05:59:59.999Z" }),
        ticket([line(2)], { created_at: "2026-12-14T06:00:00.000Z" }),
        ticket([line(3)], { created_at: "2026-12-21T05:59:59.999Z" }),
        ticket([line(100)], { created_at: "2026-12-21T06:00:00.000Z" }),
      ],
      5
    );
  });

  it("incluye sábado y domingo y excluye las jornadas fuera del período", () => {
    expectTotal(
      [
        ticket([line(50)], { created_at: "2026-12-11T10:00:00Z" }),
        ticket([line(50)], { created_at: "2026-12-13T10:00:00Z" }),
        ticket([line(4)], { created_at: "2026-12-18T10:00:00Z" }),
        ticket([line(2)], { created_at: "2026-12-19T10:00:00Z" }),
        ticket([line(3)], { created_at: "2026-12-20T10:00:00Z" }),
        ticket([line(50)], { created_at: "2026-12-21T10:00:00Z" }),
      ],
      4 + 2 + 3
    );
  });

  it("aplica límites 07-07 correctos a semanas cercanas a ambos cambios DST", () => {
    for (const [startDate, endDate, monday, nextMonday] of [
      [
        "2026-03-23",
        "2026-03-29",
        "2026-03-23T06:00:00Z",
        "2026-03-30T05:00:00Z",
      ],
      [
        "2026-10-19",
        "2026-10-25",
        "2026-10-19T05:00:00Z",
        "2026-10-26T06:00:00Z",
      ],
    ]) {
      const beforeNextMonday = new Date(
        new Date(nextMonday).getTime() - 1
      ).toISOString();
      expect(
        aggregateBocatasSalesByHandle(
          [
            ticket([line(2)], { created_at: monday }),
            ticket([line(3)], { created_at: beforeNextMonday }),
            ticket([line(100)], { created_at: nextMonday }),
          ],
          { startDate, endDate }
        )
      ).toEqual({ [handle]: 5, [legacyHandle]: 5 });
    }
  });

  it("usa receipt_date si falta created_at e ignora fechas inválidas o ausentes", () => {
    expectTotal(
      [
        ticket([line(2)], {
          created_at: undefined,
          receipt_date: "2026-12-16T08:00:00Z",
        }),
        ticket([line(50)], { id: "valid-later", created_at: "fecha inválida" }),
        ticket([line(3)], { id: "valid-later" }),
        ticket([line(50)], { created_at: undefined }),
        ticket([line(50)], { created_at: 123 }),
      ],
      5
    );
  });

  it("separa variantes y artículos aunque compartan nombre y SKU", () => {
    const receipts = [
      ticket([
        line(2, { item_name: "Bocata", sku: "B-1" }),
        line(3, { variant_id: "variant-2", item_name: "Bocata", sku: "B-1" }),
        line(4, { item_id: "item-2", item_name: "Bocata", sku: "B-1" }),
      ]),
    ];
    expect(aggregateBocatasSalesByHandle(receipts, period)).toEqual({
      [handle]: 2,
      [legacyHandle]: 2,
      [compactLoyverseHandle("item-1", "variant-2")]: 3,
      "loyverse:item-1:variant-2": 3,
      [compactLoyverseHandle("item-2", "variant-1")]: 4,
      "loyverse:item-2:variant-1": 4,
    });
  });

  it("no intenta identificar líneas por nombres, SKU ni IDs alternativos", () => {
    expect(
      aggregateBocatasSalesByHandle(
        [
          ticket([
            { item_name: "Bocata", sku: "B-1", quantity: 50 },
            { variant_id: "variant-1", quantity: 50 },
            { itemId: "item-1", variantId: "variant-1", quantity: 50 },
            line(50, { item_id: "" }),
          ]),
        ],
        period
      )
    ).toEqual({});
  });

  it("usa item_id como variant_id solo cuando la variante está ausente", () => {
    expect(
      aggregateBocatasSalesByHandle(
        [
          ticket([
            { item_id: "item-1", quantity: 2 },
            line(3, { variant_id: null }),
            line(50, { variant_id: "" }),
            line(50, { variant_id: false }),
            line(4),
          ]),
        ],
        period
      )
    ).toEqual({
      [compactLoyverseHandle("item-1", "item-1")]: 5,
      "loyverse:item-1:item-1": 5,
      [handle]: 4,
      [legacyHandle]: 4,
    });
  });

  it("publica el mismo total en compact y legacy sin volver a sumar el alias", () => {
    expectTotal([ticket([line(2), line(3)])], 5);
    expect(handle).toMatch(/^lv_/);
  });

  it("conserva cantidades cero e ignora ausentes, vacías y no finitas", () => {
    const invalid = [
      { item_id: "item-1", variant_id: "variant-1" },
      ...[
        undefined,
        null,
        "",
        " ",
        "inválido",
        NaN,
        Infinity,
        -Infinity,
        true,
        {},
      ].map(quantity => ({ ...line(), quantity })),
    ];
    expectTotal([ticket([line(0), line("0"), ...invalid])], 0);
    expect(aggregateBocatasSalesByHandle([ticket(invalid)], period)).toEqual(
      {}
    );
    expectTotal([ticket([line("2.5")])], 2.5);
  });

  it("preserva unidades negativas de ventas normales", () => {
    expectTotal([ticket([line(-3), line(1.5)])], -1.5);
  });

  it("resta abs(quantity) en REFUND, tanto positivas como negativas", () => {
    expectTotal(
      [
        ticket([line(10)]),
        ticket([line(3), line(-2), line(0)], { receipt_type: "REFUND" }),
      ],
      5
    );
    expectTotal([ticket([line(-2.5)], { receipt_type: "REFUND" })], -2.5);
  });

  it("excluye cancelados por ambas grafías y acepta marcadores null", () => {
    expectTotal(
      [
        ticket([line(50)], {
          id: "valid-later",
          cancelled_at: "2026-12-15T10:00:00Z",
        }),
        ticket([line(50)], { canceled_at: "2026-12-15T10:00:00Z" }),
        ticket([line(50)], { cancelled_at: "" }),
        ticket([line(2)], {
          id: "valid-later",
          cancelled_at: null,
          canceled_at: null,
        }),
      ],
      2
    );
  });

  it("deduplica id, receipt_id y receipt_number sin confundir campos distintos", () => {
    expectTotal(
      [
        ticket([line(1)], { id: "A" }),
        ticket([line(50)], { id: "A" }),
        ticket([line(50)], { receipt_id: "A" }),
        ticket([line(2)], { receipt_id: "B" }),
        ticket([line(50)], { receipt_id: "B" }),
        ticket([line(3)], { receipt_number: "N" }),
        ticket([line(50)], { id: "C", receipt_number: "N" }),
        ticket([line(50)], { receipt_id: "C" }),
        ticket([line(4)], { id: "N" }),
        ticket([line(5)], { id: 0 }),
        ticket([line(50)], { receipt_id: 0 }),
      ],
      15
    );
  });

  it("conserva todos los recibos sin identificador incluso con igual fecha", () => {
    const anonymous = ticket([line(2)]);
    expectTotal(
      [anonymous, anonymous, ticket([line(3)], { id: "", receipt_id: null })],
      7
    );
  });

  it("elimina ruido flotante sin perder unidades decimales reales", () => {
    expectTotal([ticket([line(0.1), line(0.2)])], 0.3);
    expectTotal([ticket([line(1.23456789), line(0.000000001)])], 1.234567891);
    expectTotal([ticket([line(0.0000000001)])], 0.0000000001);
  });

  it("no trunca más de 15 tickets ni muta los recibos o el período", () => {
    const receipts = Array.from({ length: 30 }, (_, index) =>
      ticket([line(1)], { id: `ticket-${index}` })
    );
    const inputBefore = JSON.stringify(receipts);
    const frozenPeriod = { ...period };
    deepFreeze(receipts);
    deepFreeze(frozenPeriod);
    expect(aggregateBocatasSalesByHandle(receipts, frozenPeriod)).toEqual({
      [handle]: 30,
      [legacyHandle]: 30,
    });
    expect(JSON.stringify(receipts)).toBe(inputBefore);
    expect(frozenPeriod).toEqual(period);
    expect(aggregateBocatasSalesByHandle([], period)).toEqual({});
  });
});
