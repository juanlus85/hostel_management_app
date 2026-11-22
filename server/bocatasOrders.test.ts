import { describe, expect, it } from "vitest";
import {
  PRODUCT_GROUPS,
  reconcileBocatasProducts,
  restoreBocatasDraft,
} from "../shared/bocatasOrders";

const product = (
  name: string,
  boxesToOrder: number,
  currentUnits: number,
  loyverseProductHandle?: string,
) => ({
  name,
  boxesToOrder,
  currentUnits,
  ...(loyverseProductHandle ? { loyverseProductHandle } : {}),
});

describe("bocatas orders catalogue and draft reconciliation", () => {
  it("includes both new tostas in the Tostas group with six units per box", () => {
    const tostas = PRODUCT_GROUPS.find(group => group.title === "Tostas");

    expect(tostas).toEqual({
      title: "Tostas",
      unitsPerBox: 6,
      products: [
        "Tosta Barbacoa",
        "Tosta Carbonara",
        "Tosta Pollo Bacon",
        "Tosta Rulo Cabra",
        "Tosta 3 Quesos",
        "Tosta York",
        "Tosta Piripi",
        "Tosta Serranito",
      ],
    });
  });

  it("keeps the complete catalogue in exact order without duplicates", () => {
    const names = PRODUCT_GROUPS.flatMap(group => group.products);

    expect(names).toEqual([
      "Burguer",
      "Lomo al Mojo",
      "Serranito",
      "Lomo W",
      "Frankfurt",
      "Tortilla",
      "Empanado",
      "BBQ",
      "Pollo Bacon",
      "Carbonara",
      "York",
      "Serrano",
      "Piripi",
      "Tosta Barbacoa",
      "Tosta Carbonara",
      "Tosta Pollo Bacon",
      "Tosta Rulo Cabra",
      "Tosta 3 Quesos",
      "Tosta York",
      "Tosta Piripi",
      "Tosta Serranito",
      "Bocapizza York",
      "Bocapizza Bacon",
      "Bocapizza BBQ",
      "Bocapizza 4Q",
      "Bocapizza Atun",
    ]);
    expect(new Set(names).size).toBe(names.length);
  });

  it("reconciles an old draft by name without shifting quantities or links", () => {
    const oldDraft = [
      product("Burguer", 2, 4, "loy-burguer"),
      product("Serranito", 3, 8, "loy-serranito"),
      product("Piripi", 1, 2, "loy-piripi"),
      product("Bocata Serranito", 7, 11, "loy-bocata-serranito"),
      product("Bocata Piripi", 5, 9, "loy-bocata-piripi"),
      product("Bocapizza York", 4, 13, "loy-bocapizza-york"),
      product("Tosta York", 6, 10, "loy-tosta-york"),
    ];

    const reconciled = reconcileBocatasProducts(oldDraft);
    const byName = new Map(reconciled.map(item => [item.name, item]));

    expect(reconciled).toHaveLength(26);
    expect(byName.get("Burguer")).toEqual(product("Burguer", 2, 4, "loy-burguer"));
    expect(byName.get("Serranito")).toEqual(product("Serranito", 3, 8, "loy-serranito"));
    expect(byName.get("Piripi")).toEqual(product("Piripi", 1, 2, "loy-piripi"));
    expect(byName.get("Bocapizza York")).toEqual(
      product("Bocapizza York", 4, 13, "loy-bocapizza-york"),
    );
    expect(byName.get("Tosta York")).toEqual(product("Tosta York", 6, 10, "loy-tosta-york"));
    expect(byName.get("Tosta Piripi")).toEqual(product("Tosta Piripi", 0, 0));
    expect(byName.get("Tosta Serranito")).toEqual(product("Tosta Serranito", 0, 0));
  });

  it("does not confuse similarly named Bocata and catalogue products", () => {
    const reconciled = reconcileBocatasProducts([
      product("Bocata Serranito", 7, 11, "loy-bocata-serranito"),
      product("Bocata Piripi", 5, 9, "loy-bocata-piripi"),
      product("Serranito", 2, 3, "loy-serranito"),
      product("Piripi", 1, 4, "loy-piripi"),
    ]);
    const byName = new Map(reconciled.map(item => [item.name, item]));

    expect(byName.get("Bocata Serranito")).toBeUndefined();
    expect(byName.get("Bocata Piripi")).toBeUndefined();
    expect(byName.get("Serranito")).toEqual(product("Serranito", 2, 3, "loy-serranito"));
    expect(byName.get("Piripi")).toEqual(product("Piripi", 1, 4, "loy-piripi"));
  });

  it("keeps new products' own quantities and links and is idempotent", () => {
    const saved = [
      product("Tosta Piripi", 8, 21, "loy-tosta-piripi"),
      product("Tosta Serranito", 9, 22, "loy-tosta-serranito"),
    ];

    const first = reconcileBocatasProducts(saved);
    const second = reconcileBocatasProducts(first);
    const byName = new Map(first.map(item => [item.name, item]));

    expect(byName.get("Tosta Piripi")).toEqual(product("Tosta Piripi", 8, 21, "loy-tosta-piripi"));
    expect(byName.get("Tosta Serranito")).toEqual(
      product("Tosta Serranito", 9, 22, "loy-tosta-serranito"),
    );
    expect(second).toEqual(first);
  });

  it("does not mutate the saved input", () => {
    const saved = [
      product("Bocapizza York", 4, 13, "loy-bocapizza-york"),
      product("Tosta Piripi", 8, 21, "loy-tosta-piripi"),
    ];
    const before = structuredClone(saved);

    reconcileBocatasProducts(saved);

    expect(saved).toEqual(before);
  });

  it.each([undefined, null, {}, "not-an-array", [null, 4, { name: 7 }]])(
    "handles invalid saved input safely: %j",
    saved => {
      const result = reconcileBocatasProducts(saved);

      expect(result).toHaveLength(26);
      expect(result.every(item => item.boxesToOrder === 0 && item.currentUnits === 0)).toBe(true);
    },
  );

  it("restores null and broken JSON safely and preserves only valid draft dates", () => {
    expect(restoreBocatasDraft(null)).toEqual({
      products: reconcileBocatasProducts(),
    });
    expect(restoreBocatasDraft("{broken json")).toEqual({
      products: reconcileBocatasProducts(),
    });

    const restored = restoreBocatasDraft(
      JSON.stringify({
        orderDate: "2026-11-22",
        products: [product("Bocapizza York", 4, 13, "loy-bocapizza-york")],
      }),
    );
    expect(restored.orderDate).toBe("2026-11-22");
    expect(restored.products.find(item => item.name === "Bocapizza York")).toEqual(
      product("Bocapizza York", 4, 13, "loy-bocapizza-york"),
    );

    expect(restoreBocatasDraft(JSON.stringify({ orderDate: "22-11-2026" }))).toEqual({
      products: reconcileBocatasProducts(),
    });
  });
});
