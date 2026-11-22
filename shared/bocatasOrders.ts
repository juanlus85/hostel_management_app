export type ProductGroup = {
  title: string;
  unitsPerBox: number;
  products: string[];
};

export type ProductData = {
  name: string;
  boxesToOrder: number;
  currentUnits: number;
  loyverseProductHandle?: string;
};

export const PRODUCT_GROUPS: ProductGroup[] = [
  {
    title: "Bocatas",
    unitsPerBox: 6,
    products: [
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
    ],
  },
  {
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
  },
  {
    title: "Bocapizzas",
    unitsPerBox: 16,
    products: [
      "Bocapizza York",
      "Bocapizza Bacon",
      "Bocapizza BBQ",
      "Bocapizza 4Q",
      "Bocapizza Atun",
    ],
  },
];

// Reconcile by name, never by index: new tostas must not shift saved bocapizzas
// into the wrong family or overwrite their quantities and inventory bindings.
export function reconcileBocatasProducts(savedProducts?: unknown): ProductData[] {
  const savedByName = new Map<string, Record<string, unknown>>();
  if (Array.isArray(savedProducts)) {
    for (const product of savedProducts) {
      if (
        product &&
        typeof product === "object" &&
        typeof product.name === "string" &&
        !savedByName.has(product.name)
      ) {
        savedByName.set(product.name, product);
      }
    }
  }

  return PRODUCT_GROUPS.flatMap(group =>
    group.products.map(name => {
      const saved = savedByName.get(name);
      return {
        name,
        boxesToOrder:
          typeof saved?.boxesToOrder === "number" && Number.isFinite(saved.boxesToOrder)
            ? saved.boxesToOrder
            : 0,
        currentUnits:
          typeof saved?.currentUnits === "number" && Number.isFinite(saved.currentUnits)
            ? saved.currentUnits
            : 0,
        ...(typeof saved?.loyverseProductHandle === "string" && saved.loyverseProductHandle
          ? { loyverseProductHandle: saved.loyverseProductHandle }
          : {}),
      };
    })
  );
}

export function restoreBocatasDraft(raw: string | null): {
  products: ProductData[];
  orderDate?: string;
} {
  let saved: { products?: unknown; orderDate?: unknown } | null = null;
  try {
    saved = raw ? JSON.parse(raw) : null;
  } catch {
    // An invalid local draft must not prevent opening the current catalogue.
  }
  return {
    products: reconcileBocatasProducts(saved?.products),
    ...(typeof saved?.orderDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(saved.orderDate)
      ? { orderDate: saved.orderDate }
      : {}),
  };
}
