import { compactLoyverseHandle } from "../server/loyverseInventory";
import { loyverseReceiptDate } from "./loyverseDailyCash";
import { madridDateParts } from "./provisionalExternalCash";

export function getPreviousBocatasSalesWeek(now = new Date()): {
  startDate: string;
  endDate: string;
} {
  const { date } = madridDateParts(now);
  const monday = new Date(`${date}T12:00:00.000Z`);
  const daysSinceMonday = (monday.getUTCDay() + 6) % 7;
  monday.setUTCDate(monday.getUTCDate() - daysSinceMonday - 7);
  const sunday = new Date(monday);
  sunday.setUTCDate(sunday.getUTCDate() + 6);
  return {
    startDate: monday.toISOString().slice(0, 10),
    endDate: sunday.toISOString().slice(0, 10),
  };
}

function identifier(value: unknown): string {
  return typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
    ? String(value).trim()
    : "";
}

function finiteQuantity(value: unknown): number | undefined {
  if (typeof value !== "number" && typeof value !== "string") return;
  if (typeof value === "string" && !value.trim()) return;
  const quantity = Number(value);
  return Number.isFinite(quantity) ? quantity : undefined;
}

/** Server-only: uses the same pure handle function as the Loyverse catalog. */
export function aggregateBocatasSalesByHandle(
  receipts: Array<Record<string, unknown>>,
  period: { startDate: string; endDate: string }
): Record<string, number> {
  const seenReceipts = new Set<string>();
  const totals = new Map<
    string,
    { itemId: string; variantId: string; quantity: number }
  >();

  for (const receipt of receipts) {
    if (receipt.cancelled_at != null || receipt.canceled_at != null) continue;
    const businessDate = loyverseReceiptDate(receipt);
    if (
      !businessDate ||
      businessDate < period.startDate ||
      businessDate > period.endDate
    )
      continue;

    // id and receipt_id are aliases; a repeated receipt_number also identifies
    // the same receipt. Receipts without any identifier must remain eligible.
    const identities = [
      ...[receipt.id, receipt.receipt_id]
        .map(identifier)
        .filter(Boolean)
        .map(id => `id:${id}`),
      ...[receipt.receipt_number]
        .map(identifier)
        .filter(Boolean)
        .map(number => `number:${number}`),
    ];
    const duplicate = identities.some(identity => seenReceipts.has(identity));
    for (const identity of identities) seenReceipts.add(identity);
    if (duplicate || !Array.isArray(receipt.line_items)) continue;

    const refund = identifier(receipt.receipt_type).toUpperCase() === "REFUND";
    for (const value of receipt.line_items) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const line = value as Record<string, unknown>;
      const itemId = identifier(line.item_id);
      const variantId =
        line.variant_id == null ? itemId : identifier(line.variant_id);
      const quantity = finiteQuantity(line.quantity);
      if (!itemId || !variantId || quantity === undefined) continue;

      const key = JSON.stringify([itemId, variantId]);
      const total = totals.get(key) ?? { itemId, variantId, quantity: 0 };
      total.quantity += refund ? -Math.abs(quantity) : quantity;
      totals.set(key, total);
    }
  }

  const result: Record<string, number> = {};
  for (const { itemId, variantId, quantity } of Array.from(totals.values())) {
    // Remove floating-point addition noise without rounding to whole units
    // or discarding genuine small fractional quantities.
    const rounded = quantity === 0 ? 0 : Number(quantity.toPrecision(15));
    result[compactLoyverseHandle(itemId, variantId)] = rounded;
    result[`loyverse:${itemId}:${variantId}`] = rounded;
  }
  return result;
}
