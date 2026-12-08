import {
  aggregateLoyverseDashboardProducts,
  buildLoyverseDashboardReceipts,
  type LoyverseDashboardProduct,
  type LoyverseDashboardReceipt,
} from "../shared/provisionalExternalCash";
import { buildStoreDailyStats } from "../shared/storeDailyStats";
import { fetchLoyverseReceipts, getLoyverseOperationalWindow } from "./loyverseReceipts";

export type StoreDailyStatsResult = {
  status: "ready" | "unavailable" | "not_configured";
  businessDate: string;
  total: string;
  receiptCount: number;
  latestReceipts: LoyverseDashboardReceipt[];
  topProducts: LoyverseDashboardProduct[];
  stats: ReturnType<typeof buildStoreDailyStats>;
};

export async function fetchStoreDailyStats(businessDate: string, now = new Date()): Promise<StoreDailyStatsResult> {
  const empty = (status: "unavailable" | "not_configured"): StoreDailyStatsResult => ({
    status,
    businessDate,
    total: "0.00",
    receiptCount: 0,
    latestReceipts: [],
    topProducts: [],
    stats: buildStoreDailyStats([]),
  });
  const token = process.env.LOYVERSE_ACCESS_TOKEN;
  if (!token) return empty("not_configured");
  try {
    const { start, end } = getLoyverseOperationalWindow(businessDate);
    const receipts = await fetchLoyverseReceipts(token, start,
      new Date(Math.min(new Date(end).getTime(), now.getTime())).toISOString());
    const ticketDetails = buildLoyverseDashboardReceipts(receipts, businessDate);
    const stats = buildStoreDailyStats(ticketDetails);
    return {
      status: "ready",
      businessDate,
      total: stats.total.toFixed(2),
      receiptCount: stats.receiptCount,
      latestReceipts: ticketDetails.slice(0, 15),
      topProducts: aggregateLoyverseDashboardProducts(ticketDetails, 15),
      stats,
    };
  } catch {
    return empty("unavailable");
  }
}
