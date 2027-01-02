import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  currentRevenueMonth,
  type RevenueInput,
} from "../shared/revenueManagement";
import { protectedProcedure, router } from "./_core/trpc";
import {
  fetchCloudbedsRevenueReport,
  validateCloudbedsRevenueInput,
} from "./cloudbedsRevenueManagement";

// Same protected policy as costcoRouter, including the existing tablet restriction.
const adminProcedure = protectedProcedure.use(({ ctx, next }) => {
  if (ctx.user.role !== "admin") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Solo administradores pueden realizar esta acción",
    });
  }
  return next({ ctx });
});
const inputSchema = z
  .object({
    fromDate: z.string(),
    toDate: z.string(),
    groupBy: z.enum(["day", "week", "month", "year"]),
    excludeSharedRoom42: z.boolean().optional(),
  })
  .strict();

async function getReport(input: RevenueInput, includeBreakdowns: boolean) {
  try {
    validateCloudbedsRevenueInput(input);
  } catch (error) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: error instanceof Error ? error.message : "Periodo no válido.",
    });
  }
  const apiKey = process.env.CLOUDBEDS_API_KEY?.trim();
  const propertyId = process.env.CLOUDBEDS_PROPERTY_ID?.trim();
  if (
    !apiKey ||
    !propertyId ||
    !/^\d+$/.test(propertyId) ||
    !Number.isSafeInteger(Number(propertyId)) ||
    Number(propertyId) <= 0
  ) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "Configura CLOUDBEDS_API_KEY y CLOUDBEDS_PROPERTY_ID con credenciales válidas.",
    });
  }
  try {
    return await fetchCloudbedsRevenueReport(apiKey, propertyId, input, {
      includeBreakdowns,
    });
  } catch (error) {
    throw new TRPCError({
      code: "BAD_GATEWAY",
      message:
        error instanceof Error
          ? error.message
          : "No se pudo consultar Revenue Management en Cloudbeds.",
    });
  }
}

export const revenueManagementRouter = router({
  getReport: adminProcedure
    .input(inputSchema)
    .query(({ input }) => getReport(input, true)),
  summary: adminProcedure.query(() => getReport(currentRevenueMonth(), false)),
  previousYearSummary: adminProcedure.query(() => {
    const month = new Date(`${currentRevenueMonth().fromDate}T12:00:00Z`);
    month.setUTCFullYear(month.getUTCFullYear() - 1);
    return getReport(currentRevenueMonth(month), false);
  }),
});
