import { createHash } from "node:crypto";
import { aggregateBocatasSalesByHandle, getPreviousBocatasSalesWeek } from "../shared/bocatasWeeklySales";
import { fetchLoyverseReceipts, getLoyverseOperationalWindow } from "./loyverseReceipts";

export type BocatasWeeklySalesResult = {
  status: "ready" | "unavailable" | "not_configured";
  startDate: string;
  endDate: string;
  unitsByHandle: Record<string, number>;
};

const CACHE_MS = 5 * 60_000;
const cache = new Map<string, {
  expiresAt: number;
  promise: Promise<BocatasWeeklySalesResult>;
}>();

export async function fetchBocatasPreviousWeekSales(now = new Date()): Promise<BocatasWeeklySalesResult> {
  const period = getPreviousBocatasSalesWeek(now);
  const empty = (status: "unavailable" | "not_configured"): BocatasWeeklySalesResult => ({
    ...period, status, unitsByHandle: {},
  });
  const token = process.env.LOYVERSE_ACCESS_TOKEN?.trim();
  if (!token) return empty("not_configured");
  const key = `${period.startDate}:${period.endDate}:${createHash("sha256").update(token).digest("hex")}`;
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.promise;
  cache.delete(key);
  while (cache.size >= 4) cache.delete(cache.keys().next().value!);

  const promise = (async (): Promise<BocatasWeeklySalesResult> => {
    try {
      const { start } = getLoyverseOperationalWindow(period.startDate);
      const { end } = getLoyverseOperationalWindow(period.endDate);
      const receipts = await fetchLoyverseReceipts(token, start, end, { requireComplete: true });
      return { ...period, status: "ready", unitsByHandle: aggregateBocatasSalesByHandle(receipts, period) };
    } catch {
      return empty("unavailable");
    }
  })();
  cache.set(key, { expiresAt: Date.now() + CACHE_MS, promise });
  const result = await promise;
  if (result.status !== "ready" && cache.get(key)?.promise === promise) cache.delete(key);
  return result;
}
