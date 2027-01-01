import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { protectedProcedure, publicProcedure, router } from "./_core/trpc";
import { MESSAGE_FLOW_PURPOSES } from "../shared/reservationMessageFlow";
import {
  messageFlowStatus,
  prepareMessageFlow,
  sendMessageFlowEmail,
  prepareMessageFlowWhatsApp,
  startMessageFlowPayment,
  verifyMessageFlowPayment,
  syncMessageFlowPayment,
} from "./reservationMessageFlows";
import { getSetting, upsertSetting } from "./db";
import { reservationMessageTemplate } from "../shared/reservationMessageTemplates";

const receptionProcedure = protectedProcedure.use(({ ctx, next }) => {
  if (!["admin", "user"].includes(ctx.user.role))
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "La mensajería requiere permisos de recepción o administración",
    });
  return next({ ctx });
});
export function messageFlowOrigin(req: {
  header?: (name: string) => string | undefined;
  protocol?: string;
}) {
  const configured = process.env.PUBLIC_APP_URL?.trim();
  // Origin no es una fuente fiable para construir enlaces enviados a huéspedes.
  // El VPS usa PUBLIC_APP_URL; los hosts del gateway se validan explícitamente.
  const proxyHost =
    req.header?.("x-original-host") || req.header?.("x-forwarded-host");
  const host = proxyHost || req.header?.("host") || "";
  if (!configured && (!host || /[\s,\\/@?#]/.test(host)))
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "Configura PUBLIC_APP_URL con la dirección pública de la aplicación",
    });
  const raw =
    configured || `${proxyHost ? "https" : req.protocol || "http"}://${host}`;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "Configura PUBLIC_APP_URL con la dirección pública de la aplicación",
    });
  }
  if (
    url.username ||
    url.password ||
    !["https:", "http:"].includes(url.protocol) ||
    (url.protocol === "http:" &&
      !["localhost", "127.0.0.1"].includes(url.hostname))
  )
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "La dirección pública debe usar HTTPS",
    });
  const local = ["localhost", "127.0.0.1"].includes(url.hostname);
  const gateway = [".manus.computer", ".manusvm.computer", ".manus.space"].some(
    suffix => url.hostname.endsWith(suffix)
  );
  if (
    !configured &&
    !local &&
    (!proxyHost || !gateway || (url.port && url.port !== "443"))
  )
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "Configura PUBLIC_APP_URL con la dirección pública de la aplicación",
    });
  return url.origin;
}
const tokenInput = z.object({ token: z.string().regex(/^[a-f0-9]{64}$/) });
export const reservationMessageFlowRouter = router({
  getTemplates: receptionProcedure.query(async () => {
    const [es, en] = await Promise.all([
      getSetting("reservation_manual_template_es"),
      getSetting("reservation_manual_template_en"),
    ]);
    return {
      es:
        es?.settingValue || reservationMessageTemplate("manual_checkin", "es"),
      en:
        en?.settingValue || reservationMessageTemplate("manual_checkin", "en"),
    };
  }),
  updateTemplates: receptionProcedure
    .input(
      z.object({
        es: z.string().trim().min(1).max(10000),
        en: z.string().trim().min(1).max(10000),
      })
    )
    .mutation(async ({ input }) => {
      await upsertSetting(
        "reservation_manual_template_es",
        input.es,
        "Check-in manual ES: texto común email/WhatsApp"
      );
      await upsertSetting(
        "reservation_manual_template_en",
        input.en,
        "Check-in manual EN: texto común email/WhatsApp"
      );
      return { success: true as const };
    }),
  status: receptionProcedure
    .input(z.object({ externalReservationId: z.number().int().positive() }))
    .query(({ input, ctx }) =>
      messageFlowStatus(input.externalReservationId, messageFlowOrigin(ctx.req))
    ),
  prepare: receptionProcedure
    .input(
      z.object({
        externalReservationId: z.number().int().positive(),
        purpose: z.enum(MESSAGE_FLOW_PURPOSES),
        language: z.enum(["es", "en"]),
        requiresPayment: z.boolean().default(false),
        amount: z.string().max(20).default("0"),
        allowTestCloudbeds: z.boolean().default(false),
        requestId: z.string().min(16).max(64),
      })
    )
    .mutation(({ input, ctx }) =>
      prepareMessageFlow(input, ctx.user.id, messageFlowOrigin(ctx.req))
    ),
  sendEmail: receptionProcedure
    .input(
      z.object({
        flowId: z.number().int().positive(),
        subject: z.string().trim().min(1).max(255),
        text: z.string().trim().min(1).max(10000),
      })
    )
    .mutation(({ input, ctx }) =>
      sendMessageFlowEmail(input.flowId, input.subject, input.text, ctx.user.id)
    ),
  prepareWhatsApp: receptionProcedure
    .input(
      z.object({
        flowId: z.number().int().positive(),
        text: z.string().trim().min(1).max(10000),
      })
    )
    .mutation(({ input, ctx }) =>
      prepareMessageFlowWhatsApp(input.flowId, input.text, ctx.user.id)
    ),
  retrySync: receptionProcedure
    .input(z.object({ flowId: z.number().int().positive() }))
    .mutation(async ({ input }) => {
      const flow = await syncMessageFlowPayment(input.flowId);
      return { cloudbedsStatus: flow.cloudbedsStatus, syncNote: flow.syncNote };
    }),
  startPayment: publicProcedure
    .input(tokenInput)
    .mutation(({ input, ctx }) =>
      startMessageFlowPayment(input.token, messageFlowOrigin(ctx.req))
    ),
  verifyPayment: publicProcedure
    .input(tokenInput)
    .mutation(({ input }) => verifyMessageFlowPayment(input.token)),
});
