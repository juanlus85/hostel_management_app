import { randomBytes } from "node:crypto";
import { and, desc, eq, isNull, lt, or } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import * as db from "./db";
import {
  onlineCheckinLinks,
  reservationMessageFlows as flows,
  checkinPaymentSessions as sessions,
  type ReservationMessageFlow,
  type InsertReservationMessageFlow,
} from "../drizzle/schema";
import { dayAfter, canAccessOnlineGuide } from "../shared/onlineGuideAccess";
import { findAccessCodeForRoom } from "../shared/accessCodes";
import {
  MESSAGE_FLOW_TOKEN_PREFIX,
  flowHasForm,
  flowMessageType,
  messageAmountCents,
  publicFlowPolicy,
  type MessageFlowPurpose,
} from "../shared/reservationMessageFlow";
import {
  buildConfiguredReservationWelcome,
  buildConfiguredOnlineCheckinEmail,
  buildEditedReservationEmail,
  configuredReservationTemplate,
} from "./reservationMessaging";
import {
  createSumupCheckout,
  findSumupCheckout,
  getSumupCheckout,
  getSumupMerchant,
  sumupConfigured,
  verifySumupCheckout,
} from "./sumupCheckin";
import { reconcileCloudbedsSumup } from "./cloudbedsSumupSync";
import { sendEmail } from "./email";

function fail(
  message: string,
  code:
    | "BAD_REQUEST"
    | "PRECONDITION_FAILED"
    | "CONFLICT"
    | "NOT_FOUND" = "PRECONDITION_FAILED"
): never {
  throw new TRPCError({ code, message });
}
async function database() {
  const connection = await db.getDb();
  if (!connection) fail("Base de datos no disponible");
  return connection;
}
function migrationError(error: unknown): never {
  const candidate = error as {
    code?: string;
    cause?: { code?: string };
    message?: string;
  };
  if (
    [candidate.code, candidate.cause?.code].includes("ER_NO_SUCH_TABLE") ||
    /doesn't exist|does not exist|no such table/i.test(candidate.message || "")
  ) {
    fail(
      "Falta instalar el SQL de mensajes y pagos: checkin_message_flows.sql. Los enlaces anteriores siguen disponibles."
    );
  }
  throw error;
}
export async function getMessageFlow(id: number) {
  const connection = await database();
  const [flow] = await connection
    .select()
    .from(flows)
    .where(eq(flows.id, id))
    .limit(1);
  if (!flow) fail("No se encontró el borrador de mensaje", "NOT_FOUND");
  return flow;
}
export async function getMessageFlowByToken(token: string) {
  if (!token.startsWith(MESSAGE_FLOW_TOKEN_PREFIX)) return null;
  try {
    const connection = await database();
    const [flow] = await connection
      .select()
      .from(flows)
      .where(eq(flows.token, token))
      .limit(1);
    if (!flow || !flow.onlineLinkId)
      fail("El flujo de este enlace no está disponible");
    return flow;
  } catch (error) {
    return migrationError(error);
  }
}
export async function onlineMessagePolicy(link: {
  token: string;
  checkinMode: "access" | "early";
}) {
  const flow = await getMessageFlowByToken(link.token);
  const purpose =
    flow && flow.purpose !== "direct" ? flow.purpose : link.checkinMode;
  return {
    ...publicFlowPolicy(
      purpose,
      Boolean(flow?.requiresPayment),
      flow?.paymentStatus || "none"
    ),
    paymentRequired: Boolean(flow?.requiresPayment),
    paymentStatus: flow?.paymentStatus || "none",
    paymentAmountCents: flow?.amountCents || 0,
    paymentSandbox: Boolean(flow?.paymentSandbox),
  };
}
function draftResult(flow: ReservationMessageFlow, origin: string) {
  return {
    flowId: flow.id,
    subject: flow.subject,
    text: flow.message,
    checkinUrl: flow.onlineLinkId
      ? `${origin}/checkin-online/${flow.token}`
      : null,
    guestEmail: flow.guestEmail,
    guestPhone: flow.guestPhone,
    purpose: flow.purpose,
    language: flow.language,
    requiresPayment: flow.requiresPayment,
    amountCents: flow.amountCents,
    sandbox: flow.paymentSandbox,
  };
}
export async function prepareMessageFlow(
  input: {
    externalReservationId: number;
    purpose: MessageFlowPurpose;
    language: "es" | "en";
    requiresPayment: boolean;
    amount: string;
    allowTestCloudbeds: boolean;
    requestId: string;
  },
  createdBy: number,
  origin: string
) {
  try {
    const connection = await database();
    const [previous] = await connection
      .select()
      .from(flows)
      .where(eq(flows.requestId, input.requestId))
      .limit(1);
    if (previous) {
      if (
        previous.externalReservationId !== input.externalReservationId ||
        previous.purpose !== input.purpose ||
        previous.language !== input.language ||
        previous.requiresPayment !== input.requiresPayment ||
        previous.allowTestCloudbeds !== input.allowTestCloudbeds ||
        (input.requiresPayment &&
          previous.amountCents !== messageAmountCents(input.amount))
      )
        fail(
          "El identificador del borrador ya tiene otras opciones",
          "CONFLICT"
        );
      return draftResult(previous, origin);
    }
    const reservation = await db.getExternalUpcomingReservationById(
      input.externalReservationId
    );
    if (!reservation) fail("No se encontró la reserva", "NOT_FOUND");
    if (input.requiresPayment && !flowHasForm(input.purpose))
      fail(
        "El pago previo requiere un formulario, no un mensaje directo de códigos",
        "BAD_REQUEST"
      );
    const amountCents = input.requiresPayment
      ? messageAmountCents(input.amount)
      : 0;
    const merchant = input.requiresPayment ? await getSumupMerchant() : null;
    const paymentKey = input.requiresPayment
      ? `${process.env.CLOUDBEDS_PROPERTY_ID || "hostel"}:${reservation.sourceReservationId}`
      : null;
    if (paymentKey) {
      const [existing] = await connection
        .select()
        .from(flows)
        .where(eq(flows.paymentReservationKey, paymentKey))
        .limit(1);
      if (existing) {
        if (
          existing.purpose === input.purpose &&
          existing.language === input.language &&
          existing.amountCents === amountCents &&
          existing.allowTestCloudbeds === input.allowTestCloudbeds
        )
          return draftResult(existing, origin);
        fail(
          "Ya existe una solicitud de pago para esta reserva. Reutiliza su borrador; no se creará otro cobro con opciones distintas.",
          "CONFLICT"
        );
      }
    }
    const access = await db.getAllAccessCodes();
    const room = reservation.roomNumber
      ? findAccessCodeForRoom(access, reservation.roomNumber)
      : null;
    const settings = await db.getHostelSettings();
    const entrance =
      room?.entranceCode?.trim() ||
      access.find(item => item.roomNumber === "ENTRADA")?.roomCode?.trim() ||
      settings?.defaultEntranceCode?.trim() ||
      null;
    if (
      (input.purpose === "access" || input.purpose === "direct") &&
      (!room?.roomCode?.trim() || !entrance)
    )
      fail(
        "Asigna una habitación con códigos de acceso y configura el código de entrada antes de generar este mensaje",
        "BAD_REQUEST"
      );
    const token = MESSAGE_FLOW_TOKEN_PREFIX + randomBytes(28).toString("hex");
    const checkinUrl = `${origin}/checkin-online/${token}`;
    const context = {
      guestName: reservation.guestName,
      checkInDate: reservation.checkInDate,
      checkOutDate: reservation.checkOutDate,
      roomNumber: reservation.roomNumber,
      roomType: reservation.roomType || room?.roomType || null,
      reservationCode: reservation.reservationCode,
      floor: room?.floor,
      floorLevel: room?.floorLevel,
      roomCode: room?.roomCode,
      entranceCode: entrance,
    };
    const hostel = {
      name: settings?.hostelName,
      address: settings?.hostelAddress,
      phone: settings?.hostelPhone,
      email: settings?.hostelEmail,
      wifiPassword: settings?.wifiPassword,
    };
    const manualTemplate =
      input.purpose === "manual"
        ? (await db.getSetting(`reservation_manual_template_${input.language}`))
            ?.settingValue
        : null;
    let draft =
      input.purpose === "direct"
        ? buildConfiguredReservationWelcome(
            configuredReservationTemplate(
              settings,
              "welcome",
              "email",
              input.language
            ),
            context,
            input.language,
            hostel
          )
        : buildConfiguredOnlineCheckinEmail(
            manualTemplate ||
              configuredReservationTemplate(
                settings,
                input.purpose === "early"
                  ? "early_checkin"
                  : input.purpose === "manual"
                    ? "manual_checkin"
                    : "online_checkin",
                "email",
                input.language
              ),
            context,
            checkinUrl,
            input.language,
            hostel,
            input.purpose === "early"
              ? "early"
              : input.purpose === "manual"
                ? "manual"
                : "access"
          );
    if (input.requiresPayment) {
      const amount = new Intl.NumberFormat(
        input.language === "en" ? "en-GB" : "es-ES",
        { style: "currency", currency: "EUR" }
      ).format(amountCents / 100);
      const notice =
        input.language === "en"
          ? `Your booking has a pending payment of ${amount}. Open the link below and pay securely with SumUp first. Once we have confirmed the payment, you can complete the check-in form.${input.purpose === "access" ? " Access codes are provided only after payment and completion of every guest's details." : " Access codes will not be delivered automatically."}`
          : `Tu reserva tiene un importe pendiente de ${amount}. Abre el enlace y realiza primero el pago seguro con SumUp. Una vez confirmado el pago, podrás completar el formulario de check-in.${input.purpose === "access" ? " Los códigos se facilitarán únicamente después del pago y de completar los datos de todos los huéspedes." : " No se entregarán códigos automáticamente."}`;
      draft = buildEditedReservationEmail(
        draft.subject,
        `${notice}\n\n${draft.text}`
      );
    }
    const name = (reservation.guestName || "").trim().split(/\s+/);
    const checkOutDate =
      reservation.checkOutDate || dayAfter(reservation.checkInDate);
    const flow = await connection.transaction(async tx => {
      let onlineLinkId: number | null = null;
      if (flowHasForm(input.purpose)) {
        const result = await tx.insert(onlineCheckinLinks).values({
          token,
          checkinMode: input.purpose === "early" ? "early" : "access",
          language: input.language,
          email: reservation.guestEmail?.trim().toLowerCase() || "",
          prefilledFirstName: name.shift() || null,
          prefilledLastName: name.join(" ") || null,
          prefilledPhone: reservation.guestPhone || null,
          reservationNumber:
            reservation.reservationCode || reservation.sourceReservationId,
          reservationOrigin: /booking/i.test(reservation.bookingSource || "")
            ? "Booking.com"
            : "Other",
          checkInDate: reservation.checkInDate,
          checkOutDate,
          roomNumber:
            room?.roomNumber || reservation.roomNumber || "Por asignar",
          roomType: reservation.roomType || room?.roomType || null,
          roomCode: input.purpose === "access" ? room?.roomCode : null,
          entranceCode: input.purpose === "access" ? entrance : null,
          numberOfRooms: 1,
          numberOfGuests: reservation.guestCount || 1,
          paymentType: "PLATF",
          amountPaid: "0",
          amountPending: reservation.amountPending || "0",
          createdBy,
          expiresAt: dayAfter(reservation.checkInDate),
        });
        onlineLinkId = result[0].insertId;
      }
      const result = await tx.insert(flows).values({
        requestId: input.requestId,
        token,
        externalReservationId: reservation.id,
        sourceReservationId: reservation.sourceReservationId,
        onlineLinkId,
        purpose: input.purpose,
        language: input.language,
        guestEmail: reservation.guestEmail?.trim().toLowerCase() || "",
        guestPhone: reservation.guestPhone || "",
        subject: draft.subject,
        message: draft.text,
        requiresPayment: input.requiresPayment,
        amountCents,
        paymentReservationKey: paymentKey,
        paymentStatus: input.requiresPayment ? "pending" : "none",
        paymentSandbox: merchant?.sandbox || false,
        allowTestCloudbeds: input.allowTestCloudbeds,
        cloudbedsStatus: input.requiresPayment ? "pending" : "not_required",
        createdBy,
      });
      const [saved] = await tx
        .select()
        .from(flows)
        .where(eq(flows.id, result[0].insertId));
      return saved;
    });
    return draftResult(flow, origin);
  } catch (error) {
    return migrationError(error);
  }
}
export async function messageFlowStatus(
  externalReservationId: number,
  origin: string
) {
  try {
    const connection = await database();
    const records = await connection
      .select()
      .from(flows)
      .where(eq(flows.externalReservationId, externalReservationId))
      .orderBy(desc(flows.id))
      .limit(30);
    const items = await Promise.all(
      records.map(async flow => {
        const link = flow.onlineLinkId
          ? await db.getOnlineCheckinLinkByToken(flow.token)
          : null;
        return {
          id: flow.id,
          purpose: flow.purpose,
          language: flow.language,
          requiresPayment: flow.requiresPayment,
          amountCents: flow.amountCents,
          paymentStatus: flow.paymentStatus,
          cloudbedsStatus: flow.cloudbedsStatus,
          syncNote: flow.syncNote,
          sentAt: flow.sentAt,
          completed: link?.status === "completed",
          checkinUrl: flow.onlineLinkId
            ? `${origin}/checkin-online/${flow.token}`
            : null,
        };
      })
    );
    return { sumupConfigured: sumupConfigured(), flows: items };
  } catch (error) {
    return migrationError(error);
  }
}
export async function sendMessageFlowEmail(
  flowId: number,
  subject: string,
  text: string,
  userId: number
) {
  const connection = await database();
  const unconfirmed = "envío no confirmado; revisa antes de reenviar";
  const [flow] = await connection
    .select()
    .from(flows)
    .where(eq(flows.id, flowId))
    .limit(1);
  if (!flow) fail("No se encontró el borrador", "NOT_FOUND");
  if (flow.sentAt) fail("Este borrador ya se envió por correo", "CONFLICT");
  if (flow.emailClaimAt) fail(unconfirmed, "CONFLICT");
  if (!flow.guestEmail)
    fail("La reserva no tiene correo electrónico", "BAD_REQUEST");
  if (flow.onlineLinkId && !text.includes(`/checkin-online/${flow.token}`))
    fail(
      "El mensaje debe conservar el enlace de este formulario",
      "BAD_REQUEST"
    );
  const draft = buildEditedReservationEmail(subject, text);
  const emailClaimAt = new Date();
  let claimed: boolean;
  try {
    // El CAS debe quedar COMMIT antes del SMTP; nunca se libera a ciegas.
    claimed = await connection.transaction(async tx => {
      const result = await tx
        .update(flows)
        .set({ subject: draft.subject, message: draft.text, emailClaimAt })
        .where(
          and(
            eq(flows.id, flowId),
            isNull(flows.sentAt),
            isNull(flows.emailClaimAt)
          )
        );
      return result[0].affectedRows === 1;
    });
  } catch {
    fail(unconfirmed);
  }
  if (!claimed) fail(unconfirmed, "CONFLICT");
  const sentAt = new Date();
  try {
    const result = await sendEmail(
      flow.guestEmail,
      draft.subject,
      draft.html,
      draft.text
    );
    if (!result.success) fail(unconfirmed);
    sentAt.setTime(Date.now());
    await connection.transaction(async tx => {
      const saved = await tx
        .update(flows)
        .set({ sentAt })
        .where(
          and(
            eq(flows.id, flowId),
            eq(flows.emailClaimAt, emailClaimAt),
            isNull(flows.sentAt)
          )
        );
      if (saved[0].affectedRows !== 1) fail(unconfirmed);
    });
  } catch {
    // SMTP o COMMIT incierto: el claim duradero impide un segundo envío.
    fail(unconfirmed);
  }
  try {
    // El historial legacy es independiente del envío ya confirmado.
    await db.createExternalReservationCommunication({
      externalReservationId: flow.externalReservationId,
      channel: "email",
      status: "sent",
      messageType: flowMessageType(flow.purpose),
      notes: `Mensaje ${flow.purpose} · flujo ${flow.id}`,
      sentAt,
      createdBy: userId,
    });
  } catch (error) {
    console.error("[MessageFlow] Correo enviado; falló el historial legacy", {
      flowId,
      error,
    });
  }
  return { success: true as const };
}
export async function prepareMessageFlowWhatsApp(
  flowId: number,
  text: string,
  userId: number
) {
  const flow = await getMessageFlow(flowId);
  if (!flow.guestPhone.replace(/\D/g, ""))
    fail("La reserva no tiene un teléfono válido", "BAD_REQUEST");
  if (flow.onlineLinkId && !text.includes(`/checkin-online/${flow.token}`))
    fail(
      "El mensaje debe conservar el enlace de este formulario",
      "BAD_REQUEST"
    );
  const connection = await database();
  await connection
    .update(flows)
    .set({ message: text })
    .where(eq(flows.id, flowId));
  await db.createExternalReservationCommunication({
    externalReservationId: flow.externalReservationId,
    channel: "whatsapp",
    status: "prepared",
    messageType: flowMessageType(flow.purpose),
    notes: `Borrador manual · flujo ${flow.id}`,
    sentAt: null,
    createdBy: userId,
  });
  return { phone: flow.guestPhone, message: text };
}
export async function syncMessageFlowPayment(flowId: number) {
  const connection = await database();
  let flow = await getMessageFlow(flowId);
  if (
    flow.paymentStatus !== "paid" ||
    !flow.paidTransactionCode ||
    flow.cloudbedsStatus === "synced" ||
    flow.cloudbedsStatus === "not_required"
  )
    return flow;
  const previous = flow.cloudbedsStatus;
  const now = new Date();
  if (
    previous === "syncing" &&
    flow.cloudbedsClaimAt &&
    now.getTime() - flow.cloudbedsClaimAt.getTime() < 90_000
  )
    return flow;
  const claimed = await connection
    .update(flows)
    .set({ cloudbedsStatus: "syncing", cloudbedsClaimAt: now })
    .where(
      and(
        eq(flows.id, flow.id),
        eq(flows.cloudbedsStatus, previous),
        flow.cloudbedsClaimAt
          ? eq(flows.cloudbedsClaimAt, flow.cloudbedsClaimAt)
          : isNull(flows.cloudbedsClaimAt)
      )
    );
  if (!claimed[0].affectedRows) return getMessageFlow(flow.id);
  try {
    const result = await reconcileCloudbedsSumup({
      apiKey: process.env.CLOUDBEDS_API_KEY?.trim() || "",
      propertyId: process.env.CLOUDBEDS_PROPERTY_ID?.trim() || "",
      reservationId: flow.sourceReservationId,
      amountCents: flow.amountCents,
      transactionCode: flow.paidTransactionCode,
      sandbox: flow.paymentSandbox,
      allowTestCloudbeds: flow.allowTestCloudbeds,
      mayPost: previous === "pending" || previous === "test_skipped",
    });
    await connection
      .update(flows)
      .set({ cloudbedsStatus: result.state, syncNote: result.note })
      .where(eq(flows.id, flow.id));
    if (result.state === "synced" && result.amountPending !== null) {
      await db.updateExternalUpcomingReservationsBySourceReservationId(
        flow.sourceReservationId,
        { amountPending: result.amountPending }
      );
      if (flow.onlineLinkId)
        await db.updateOnlineCheckinLink(flow.onlineLinkId, {
          amountPending: result.amountPending,
        });
    }
  } catch {
    // Si el proceso o la respuesta financiera fallan, solo se concilia: nunca se repite el POST a ciegas.
    await connection
      .update(flows)
      .set({
        cloudbedsStatus: "review",
        syncNote:
          "No se pudo determinar el resultado de Cloudbeds. Se comprobarán sus movimientos antes de cualquier nuevo registro.",
      })
      .where(eq(flows.id, flow.id));
  }
  flow = await getMessageFlow(flow.id);
  return flow;
}
async function paymentFlow(token: string) {
  const flow = await getMessageFlowByToken(token);
  if (!flow?.requiresPayment)
    fail("Este enlace no tiene un pago previo", "BAD_REQUEST");
  const link = await db.getOnlineCheckinLinkByToken(token);
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Madrid",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  if (!link || !canAccessOnlineGuide(link, today))
    fail("Este enlace ya no está disponible", "BAD_REQUEST");
  return flow;
}
async function checkSession(
  flow: ReservationMessageFlow,
  session: typeof sessions.$inferSelect
) {
  const checkout = session.checkoutId
    ? await getSumupCheckout(session.checkoutId)
    : await findSumupCheckout(session.reference);
  if (!checkout) return null;
  const checked = verifySumupCheckout(checkout, {
    id: session.checkoutId || checkout.id,
    reference: session.reference,
    amountCents: session.amountCents,
    merchantCode: session.merchantCode,
  });
  const connection = await database();
  await connection
    .update(sessions)
    .set({
      checkoutId: checkout.id,
      checkoutUrl: checkout.hosted_checkout_url || session.checkoutUrl,
      status: checkout.status,
      verifiedAt: new Date(),
    })
    .where(eq(sessions.id, session.id));
  if (checked.paid && checked.transactionCode) {
    await connection.transaction(async tx => {
      const [locked] = await tx
        .select()
        .from(flows)
        .where(eq(flows.id, flow.id))
        .for("update");
      if (locked.paymentStatus === "paid") return;
      await tx
        .update(flows)
        .set({
          paymentStatus: "paid",
          paidAt: new Date(),
          paidCheckoutId: checkout.id,
          paidTransactionCode: checked.transactionCode,
          cloudbedsStatus: "pending",
        })
        .where(eq(flows.id, flow.id));
      if (flow.onlineLinkId)
        await tx
          .update(onlineCheckinLinks)
          .set({
            paymentType: "TARJT",
            amountPaid: (flow.amountCents / 100).toFixed(2),
          })
          .where(eq(onlineCheckinLinks.id, flow.onlineLinkId));
    });
  }
  return { checkout, paid: checked.paid };
}
export async function verifyMessageFlowPayment(token: string) {
  let flow = await paymentFlow(token);
  if (flow.paymentStatus !== "paid") {
    const connection = await database();
    const attempts = await connection
      .select()
      .from(sessions)
      .where(eq(sessions.flowId, flow.id))
      .orderBy(desc(sessions.id));
    for (const attempt of attempts) {
      const checked = await checkSession(flow, attempt);
      if (checked?.paid) break;
    }
    flow = await getMessageFlow(flow.id);
  }
  if (flow.paymentStatus === "paid") await syncMessageFlowPayment(flow.id);
  return {
    paid: flow.paymentStatus === "paid",
    paymentStatus: flow.paymentStatus,
  };
}
export async function startMessageFlowPayment(token: string, origin: string) {
  let flow = await paymentFlow(token);
  if (flow.paymentStatus === "paid") return { paid: true, url: null };
  const merchant = await getSumupMerchant();
  if (merchant.sandbox !== flow.paymentSandbox)
    fail(
      "La cuenta SumUp ha cambiado de pruebas a producción o viceversa. Genera un flujo nuevo para la cuenta correcta."
    );
  const connection = await database();
  const now = new Date();
  const claim = await connection
    .update(flows)
    .set({ paymentLockAt: now })
    .where(
      and(
        eq(flows.id, flow.id),
        or(
          isNull(flows.paymentLockAt),
          lt(flows.paymentLockAt, new Date(now.getTime() - 60_000))
        )
      )
    );
  if (!claim[0].affectedRows)
    fail(
      "Se está comprobando este pago. Espera unos segundos y vuelve a intentarlo.",
      "CONFLICT"
    );
  try {
    const attempts = await connection
      .select()
      .from(sessions)
      .where(eq(sessions.flowId, flow.id))
      .orderBy(desc(sessions.id));
    let resumable: typeof sessions.$inferSelect | null = null;
    for (const attempt of attempts) {
      const checked = await checkSession(flow, attempt);
      if (checked?.paid) {
        await syncMessageFlowPayment(flow.id);
        return { paid: true, url: null };
      }
      if (
        !checked ||
        !["EXPIRED", "FAILED"].includes(checked.checkout.status)
      ) {
        if (resumable)
          fail(
            "Existen varios intentos pendientes: recepción debe revisar el pago antes de continuar"
          );
        resumable = {
          ...attempt,
          checkoutId: checked?.checkout.id || attempt.checkoutId,
          checkoutUrl:
            checked?.checkout.hosted_checkout_url || attempt.checkoutUrl,
        };
      }
    }
    if (!resumable) {
      const reference = `CHECKIN-${flow.token.slice(8, 32)}-${attempts.length + 1}`;
      const result = await connection.insert(sessions).values({
        flowId: flow.id,
        reference,
        merchantCode: merchant.merchantCode,
        amountCents: flow.amountCents,
      });
      const [created] = await connection
        .select()
        .from(sessions)
        .where(eq(sessions.id, result[0].insertId));
      resumable = created;
    }
    if (resumable.checkoutId && resumable.checkoutUrl)
      return { paid: false, url: resumable.checkoutUrl };
    const checkout = await createSumupCheckout({
      reference: resumable.reference,
      amountCents: flow.amountCents,
      returnUrl: `${origin}/api/sumup/checkin-webhook`,
      redirectUrl: `${origin}/checkin-online/${flow.token}`,
      description: `Reserva ${flow.sourceReservationId} · Check-in`,
    });
    const checked = verifySumupCheckout(checkout, {
      id: checkout.id,
      reference: resumable.reference,
      amountCents: flow.amountCents,
      merchantCode: merchant.merchantCode,
    });
    await connection
      .update(sessions)
      .set({
        checkoutId: checkout.id,
        checkoutUrl: checkout.hosted_checkout_url || null,
        status: checkout.status,
      })
      .where(eq(sessions.id, resumable.id));
    if (checked.paid) {
      await checkSession(flow, { ...resumable, checkoutId: checkout.id });
      await syncMessageFlowPayment(flow.id);
      return { paid: true, url: null };
    }
    if (!checkout.hosted_checkout_url)
      fail("SumUp no ha devuelto una página de pago alojada");
    return { paid: false, url: checkout.hosted_checkout_url };
  } finally {
    await connection
      .update(flows)
      .set({ paymentLockAt: null })
      .where(and(eq(flows.id, flow.id), eq(flows.paymentLockAt, now)));
  }
}
export async function receiveCheckinPaymentWebhook(
  checkoutId: string,
  options: { deferCloudbeds?: boolean } = {}
): Promise<number | null> {
  const connection = await database();
  const [session] = await connection
    .select()
    .from(sessions)
    .where(eq(sessions.checkoutId, checkoutId))
    .limit(1);
  if (!session)
    fail(
      "El checkout todavía no está asociado; reintentar callback",
      "CONFLICT"
    );
  const flow = await getMessageFlow(session.flowId);
  if (!flow.requiresPayment) return null;
  await checkSession(flow, session);
  if ((await getMessageFlow(flow.id)).paymentStatus !== "paid") return null;
  if (!options.deferCloudbeds) await syncMessageFlowPayment(flow.id);
  return flow.id;
}
