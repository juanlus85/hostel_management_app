import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { getDb } from "./db";
import * as db from "./db";
import {
  accessCodes,
  externalUpcomingReservations,
  reservationMessageFlows,
  checkinPaymentSessions,
  guests,
  onlineCheckinLinks,
} from "../drizzle/schema";
import { appRouter } from "./routers";
import { receiveCheckinPaymentWebhook } from "./reservationMessageFlows";

const state = vi.hoisted(() => ({
  sequence: 0,
  checkouts: new Map<string, any>(),
  sync: vi.fn(),
  mail: vi.fn(),
}));
vi.mock("./sumupCheckin", async importOriginal => {
  const original = await importOriginal<typeof import("./sumupCheckin")>();
  return {
    ...original,
    sumupConfigured: () => true,
    getSumupMerchant: async () => ({
      merchantCode: "TEST-MERCHANT",
      sandbox: true,
    }),
    findSumupCheckout: async (reference: string) =>
      Array.from(state.checkouts.values()).find(
        checkout => checkout.checkout_reference === reference
      ) || null,
    getSumupCheckout: async (id: string) => {
      const checkout = state.checkouts.get(id);
      if (!checkout) throw new Error("Checkout de prueba no encontrado");
      return checkout;
    },
    createSumupCheckout: async (input: any) => {
      const checkout = {
        id: `test-${++state.sequence}`,
        checkout_reference: input.reference,
        merchant_code: "TEST-MERCHANT",
        amount: input.amountCents / 100,
        currency: "EUR",
        status: "PENDING",
        hosted_checkout_url: "https://checkout.sumup.com/test-only",
        transactions: [],
      };
      state.checkouts.set(checkout.id, checkout);
      return checkout;
    },
  };
});
vi.mock("./cloudbedsSumupSync", () => ({
  reconcileCloudbedsSumup: (...args: unknown[]) => state.sync(...args),
}));
vi.mock("./email", () => ({
  sendEmail: (...args: unknown[]) => state.mail(...args),
  sendOnlineCheckinConfirmation: vi.fn(async () => ({ success: true })),
}));
vi.mock("./generateGuestPDF", () => ({
  generateGuestPDF: vi.fn(async () => undefined),
}));

const isolated = process.env.MANUS_WEBDEV_TEST_ACTIVE === "1";
describe.skipIf(!isolated)("Mensajes y pagos: router con MySQL aislado", () => {
  let connection: NonNullable<Awaited<ReturnType<typeof getDb>>>;
  const context = (role: "admin" | "user" | "housekeeping" | null = "admin") =>
    ({
      user: role ? { id: 1, openId: "isolated-test", role } : null,
      req: {
        header: (name: string) =>
          name === "x-forwarded-host"
            ? "isolated-test.manus.computer"
            : undefined,
        protocol: "https",
      },
      res: { clearCookie: vi.fn() },
    }) as any;
  const reception = () => appRouter.createCaller(context());
  const publicCaller = () => appRouter.createCaller(context(null));
  const input = (
    id: number,
    purpose: "early" | "access" | "manual" | "direct",
    payment = false
  ) => ({
    externalReservationId: id,
    purpose,
    language: "en" as const,
    requiresPayment: payment,
    amount: "25.00",
    allowTestCloudbeds: payment,
    requestId: `test-request-${++state.sequence}-${Date.now()}`,
  });
  const fixture = async () => {
    const result = await connection
      .insert(externalUpcomingReservations)
      .values({
        importRunId: 1,
        sourceReservationId: `TEST-${++state.sequence}`,
        reservationCode: `TEST-${state.sequence}`,
        guestName: "Huesped Ficticio",
        guestEmail: "ficticio@example.invalid",
        guestPhone: "+34000000000",
        checkInDate: "2027-02-01",
        checkOutDate: "2027-02-02",
        roomNumber: "999",
        roomType: "Double Room",
        guestCount: 1,
        amountPending: "25.00",
      });
    return result[0].insertId;
  };
  const guestInput = (token: string) => ({
    token,
    language: "en" as const,
    firstName: "Ficticio",
    lastName: "Aislado",
    documentType: "PAS" as const,
    documentNumber: "TEST000",
    gender: "Hombre" as const,
    nationality: "ESP",
    birthDate: "1990-01-01",
    street: "Calle Test",
    postalCode: "41001",
    city: "Sevilla",
    country: "ESP",
    phone: "+34000000000",
    email: "ficticio@example.invalid",
    signature: "firma-aislada-suficientemente-larga",
    acceptedTerms: true as const,
    acceptedPrivacy: true as const,
  });
  const tokenOf = (draft: { checkinUrl: string | null }) =>
    draft.checkinUrl!.split("/").pop()!;
  const payCheckout = (id: string) => {
    const checkout = state.checkouts.get(id)!;
    state.checkouts.set(id, {
      ...checkout,
      status: "PAID",
      transactions: [
        {
          id: `TX-${id}`,
          transaction_code: `TC-${id}`,
          amount: checkout.amount,
          currency: "EUR",
          merchant_code: "TEST-MERCHANT",
          status: "SUCCESSFUL",
        },
      ],
    });
  };
  beforeAll(async () => {
    if (
      !isolated ||
      !process.env.DATABASE_URL ||
      !["127.0.0.1", "localhost"].includes(
        new URL(process.env.DATABASE_URL).hostname
      )
    )
      throw new Error("Prueba permitida únicamente en MySQL aislado");
    connection = (await getDb())!;
    if (!connection) throw new Error("BD aislada no disponible");
    const mysql = await import("mysql2/promise");
    const ddl = await mysql.createConnection(process.env.DATABASE_URL);
    try {
      const sql = await readFile(
        new URL(
          "../drizzle/migrations/checkin_message_flows.sql",
          import.meta.url
        ),
        "utf8"
      );
      for (let pass = 0; pass < 2; pass++)
        for (const statement of sql.split(";").filter(value => value.trim()))
          await ddl.query(statement);
    } finally {
      await ddl.end();
    }
    await connection.insert(accessCodes).values({
      roomNumber: "999",
      roomType: "Double Room",
      roomCode: "989898",
      entranceCode: "123456",
      floor: "P1",
      floorLevel: "First floor",
    });
  }, 30000);
  beforeEach(() => {
    state.sync.mockReset().mockResolvedValue({
      state: "synced",
      note: null,
      amountPending: "0.00",
    });
    state.mail.mockReset().mockResolvedValue({ success: true });
  });

  it("no descarta un callback temprano y conserva el pago pendiente antes de conciliar", async () => {
    await expect(
      receiveCheckinPaymentWebhook("checkout-not-stored-yet", {
        deferCloudbeds: true,
      })
    ).rejects.toThrow("todavía no está asociado");
    const draft = await reception().checkin.messages.prepare(
      input(await fixture(), "access", true)
    );
    const token = tokenOf(draft);
    await publicCaller().checkin.messages.startPayment({ token });
    const [session] = await connection
      .select()
      .from(checkinPaymentSessions)
      .where(eq(checkinPaymentSessions.flowId, draft.flowId));
    payCheckout(session.checkoutId!);
    await expect(
      receiveCheckinPaymentWebhook(session.checkoutId!, {
        deferCloudbeds: true,
      })
    ).resolves.toBe(draft.flowId);
    const [stored] = await connection
      .select()
      .from(reservationMessageFlows)
      .where(eq(reservationMessageFlows.id, draft.flowId));
    expect(stored.paymentStatus).toBe("paid");
    expect(stored.cloudbedsStatus).toBe("pending");
    expect(state.sync).not.toHaveBeenCalled();
    await publicCaller().checkin.messages.verifyPayment({ token });
    expect(state.sync).toHaveBeenCalledTimes(1);
  });

  it("crea una sola invitación con requestId repetido y no cambia de idioma", async () => {
    const values = input(await fixture(), "early");
    const first = await reception().checkin.messages.prepare(values);
    const repeated = await reception().checkin.messages.prepare(values);
    expect(repeated.flowId).toBe(first.flowId);
    expect(repeated.checkinUrl).toBe(first.checkinUrl);
    const policy = await publicCaller().checkin.online.getPublic({
      token: tokenOf(first),
    });
    expect(policy.language).toBe("en");
    expect(policy.purpose).toBe("early");
    expect(policy.roomNumber).toBe("");
    expect(policy.floor).toBe("");
    expect(policy.roomCode).toBe("");
  });
  it("conserva el vínculo al editar correo y WhatsApp sin otro enlace", async () => {
    const draft = await reception().checkin.messages.prepare(
      input(await fixture(), "manual")
    );
    const message = `${draft.text}\nNota editable`;
    await reception().checkin.messages.prepareWhatsApp({
      flowId: draft.flowId,
      text: message,
    });
    await reception().checkin.messages.sendEmail({
      flowId: draft.flowId,
      subject: "Asunto personalizado",
      text: message,
    });
    const [stored] = await connection
      .select()
      .from(reservationMessageFlows)
      .where(eq(reservationMessageFlows.id, draft.flowId));
    expect(stored.sentAt).toBeInstanceOf(Date);
    expect(stored.message).toBe(message);
    expect(state.mail).toHaveBeenCalledTimes(1);
    await expect(
      reception().checkin.messages.sendEmail({
        flowId: draft.flowId,
        subject: "Asunto",
        text: message,
      })
    ).rejects.toThrow("ya se envió");
    await expect(
      reception().checkin.messages.prepareWhatsApp({
        flowId: draft.flowId,
        text: "Sin enlace",
      })
    ).rejects.toThrow("conservar el enlace");
  });
  it("confirma el claim antes de SMTP, bloquea otro envío y tolera un fallo del historial legacy", async () => {
    const draft = await reception().checkin.messages.prepare(
      input(await fixture(), "manual")
    );
    const edited = {
      flowId: draft.flowId,
      subject: "Asunto editado",
      text: `${draft.text}\nNota conservada antes del SMTP`,
    };
    await expect(
      reception().checkin.messages.sendEmail({ ...edited, text: "Sin enlace" })
    ).rejects.toThrow("conservar el enlace");
    const [untouched] = await connection
      .select()
      .from(reservationMessageFlows)
      .where(eq(reservationMessageFlows.id, draft.flowId));
    expect(untouched.emailClaimAt).toBeNull();
    expect(state.mail).not.toHaveBeenCalled();
    const history = vi
      .spyOn(db, "createExternalReservationCommunication")
      .mockRejectedValueOnce(new Error("Historial legacy no disponible"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      state.mail.mockImplementationOnce(async () => {
        // Esta lectura usa otra conexión del pool: no puede ver un claim sin COMMIT.
        const [claimed] = await connection
          .select()
          .from(reservationMessageFlows)
          .where(eq(reservationMessageFlows.id, draft.flowId));
        expect(claimed.emailClaimAt).toBeInstanceOf(Date);
        expect(claimed.sentAt).toBeNull();
        expect(claimed.subject).toBe(edited.subject);
        expect(claimed.message).toBe(edited.text);
        await expect(
          reception().checkin.messages.sendEmail(edited)
        ).rejects.toThrow("envío no confirmado; revisa antes de reenviar");
        return { success: true };
      });
      await expect(
        reception().checkin.messages.sendEmail(edited)
      ).resolves.toEqual({ success: true });
      const [sent] = await connection
        .select()
        .from(reservationMessageFlows)
        .where(eq(reservationMessageFlows.id, draft.flowId));
      expect(sent.sentAt).toBeInstanceOf(Date);
      expect(sent.emailClaimAt).toBeInstanceOf(Date);
      expect(history).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalledTimes(1);
      await expect(
        reception().checkin.messages.sendEmail(edited)
      ).rejects.toThrow("ya se envió");
      expect(state.mail).toHaveBeenCalledTimes(1);
    } finally {
      history.mockRestore();
      log.mockRestore();
    }
  });
  it("conserva claim y borrador sin reenvío ante SMTP o commit incierto", async () => {
    for (const failure of [
      "smtp-response",
      "smtp-throw",
      "claim-commit",
      "sent-commit",
    ]) {
      const draft = await reception().checkin.messages.prepare(
        input(await fixture(), "early")
      );
      const edited = {
        flowId: draft.flowId,
        subject: `Editado ${failure}`,
        text: `${draft.text}\nBorrador ${failure}`,
      };
      state.mail.mockClear();
      if (failure === "smtp-response")
        state.mail.mockResolvedValueOnce({
          success: false,
          error: "Timeout SMTP",
        });
      if (failure === "smtp-throw")
        state.mail.mockRejectedValueOnce(new Error("Respuesta SMTP perdida"));
      const originalTransaction = connection.transaction.bind(connection);
      const transaction = vi.spyOn(connection, "transaction");
      if (failure === "claim-commit")
        transaction.mockImplementationOnce(async (callback, config) => {
          await originalTransaction(callback, config);
          throw new Error("Respuesta del COMMIT del claim perdida");
        });
      if (failure === "sent-commit") {
        transaction.mockImplementationOnce(originalTransaction);
        transaction.mockImplementationOnce((callback, config) =>
          originalTransaction(async tx => {
            await callback(tx);
            throw new Error("No se confirmó el COMMIT después de SMTP");
          }, config)
        );
      }
      try {
        await expect(
          reception().checkin.messages.sendEmail(edited)
        ).rejects.toThrow("envío no confirmado; revisa antes de reenviar");
        const [stored] = await connection
          .select()
          .from(reservationMessageFlows)
          .where(eq(reservationMessageFlows.id, draft.flowId));
        expect(stored.emailClaimAt).toBeInstanceOf(Date);
        expect(stored.sentAt).toBeNull();
        expect(stored.subject).toBe(edited.subject);
        expect(stored.message).toBe(edited.text);
        await expect(
          reception().checkin.messages.sendEmail(edited)
        ).rejects.toThrow("envío no confirmado; revisa antes de reenviar");
        expect(state.mail).toHaveBeenCalledTimes(
          failure === "claim-commit" ? 0 : 1
        );
      } finally {
        transaction.mockRestore();
      }
    }
  });
  it("el check-in manual termina sin códigos, conservando la habitación interna", async () => {
    const draft = await reception().checkin.messages.prepare(
      input(await fixture(), "manual")
    );
    const completed = await publicCaller().checkin.online.completePublic(
      guestInput(tokenOf(draft))
    );
    expect(completed.purpose).toBe("manual");
    expect(completed.sendCodes).toBe(false);
    expect(completed.roomCode).toBeNull();
    const [link] = await connection
      .select()
      .from(onlineCheckinLinks)
      .where(eq(onlineCheckinLinks.token, tokenOf(draft)));
    const [guest] = await connection
      .select()
      .from(guests)
      .where(eq(guests.id, link.guestId!));
    expect(guest.roomNumber).toBe("999");
    expect(guest.roomCode).toBeNull();
    const reopened = await publicCaller().checkin.online.getPublic({
      token: tokenOf(draft),
    });
    expect(reopened.completed).toBe(true);
    expect(reopened.sendCodes).toBe(false);
    expect(reopened.roomCode).toBe("");
  });
  it("bloquea completar y oculta códigos antes de pago, incluso con API directa", async () => {
    const draft = await reception().checkin.messages.prepare(
      input(await fixture(), "access", true)
    );
    const token = tokenOf(draft);
    const policy = await publicCaller().checkin.online.getPublic({ token });
    expect(policy.formUnlocked).toBe(false);
    expect(policy.roomNumber).toBe("");
    expect(policy.roomCode).toBe("");
    await expect(
      publicCaller().checkin.online.completePublic(guestInput(token))
    ).rejects.toThrow("completar el pago");
    const payment = await publicCaller().checkin.messages.startPayment({
      token,
    });
    expect(payment.paid).toBe(false);
    const repeated = await publicCaller().checkin.messages.startPayment({
      token,
    });
    expect(repeated.url).toBe(payment.url);
    const records = await connection
      .select()
      .from(checkinPaymentSessions)
      .where(eq(checkinPaymentSessions.flowId, draft.flowId));
    expect(records).toHaveLength(1);
  });
  it("pago verificado + formulario entrega códigos; webhook repetido no duplica Cloudbeds", async () => {
    const draft = await reception().checkin.messages.prepare(
      input(await fixture(), "access", true)
    );
    const token = tokenOf(draft);
    await publicCaller().checkin.messages.startPayment({ token });
    const [session] = await connection
      .select()
      .from(checkinPaymentSessions)
      .where(eq(checkinPaymentSessions.flowId, draft.flowId));
    payCheckout(session.checkoutId!);
    await receiveCheckinPaymentWebhook(session.checkoutId!);
    await receiveCheckinPaymentWebhook(session.checkoutId!);
    expect(state.sync).toHaveBeenCalledTimes(1);
    expect(state.sync.mock.calls[0][0]).toMatchObject({
      sandbox: true,
      allowTestCloudbeds: true,
      amountCents: 2500,
    });
    const policy = await publicCaller().checkin.online.getPublic({ token });
    expect(policy.formUnlocked).toBe(true);
    expect(policy.roomCode).toBe("");
    const completed = await publicCaller().checkin.online.completePublic(
      guestInput(token)
    );
    expect(completed.roomCode).toBe("989898");
    expect(completed.entranceCode).toBe("123456");
  });
  it("un error incierto de Cloudbeds mantiene el pago y el reintento solo concilia", async () => {
    state.sync.mockResolvedValue({
      state: "review",
      note: "Resultado incierto",
      amountPending: null,
    });
    const draft = await reception().checkin.messages.prepare(
      input(await fixture(), "manual", true)
    );
    const token = tokenOf(draft);
    await publicCaller().checkin.messages.startPayment({ token });
    const [session] = await connection
      .select()
      .from(checkinPaymentSessions)
      .where(eq(checkinPaymentSessions.flowId, draft.flowId));
    payCheckout(session.checkoutId!);
    await receiveCheckinPaymentWebhook(session.checkoutId!);
    const result = await reception().checkin.messages.retrySync({
      flowId: draft.flowId,
    });
    expect(result.cloudbedsStatus).toBe("review");
    expect(state.sync.mock.calls[1][0].mayPost).toBe(false);
    const policy = await publicCaller().checkin.online.getPublic({ token });
    expect(policy.paymentStatus).toBe("paid");
    expect(policy.formUnlocked).toBe(true);
  });
  it("protege nuevas invitaciones huérfanas y mantiene enlaces legacy", async () => {
    const draft = await reception().checkin.messages.prepare(
      input(await fixture(), "early")
    );
    const token = tokenOf(draft);
    await connection
      .delete(reservationMessageFlows)
      .where(eq(reservationMessageFlows.id, draft.flowId));
    await expect(
      publicCaller().checkin.online.getPublic({ token })
    ).rejects.toThrow("flujo de este enlace");
    const legacy = "f".repeat(64);
    await connection
      .update(onlineCheckinLinks)
      .set({ token: legacy })
      .where(eq(onlineCheckinLinks.token, token));
    const policy = await publicCaller().checkin.online.getPublic({
      token: legacy,
    });
    expect(policy.purpose).toBe("early");
    expect(policy.formUnlocked).toBe(true);
  });
  it("no genera dos solicitudes de pago para la misma reserva", async () => {
    const id = await fixture();
    const first = await reception().checkin.messages.prepare(
      input(id, "manual", true)
    );
    const repeated = await reception().checkin.messages.prepare(
      input(id, "manual", true)
    );
    expect(repeated.flowId).toBe(first.flowId);
    await expect(
      reception().checkin.messages.prepare(input(id, "access", true))
    ).rejects.toThrow("Ya existe una solicitud");
  });
  it("el mensaje directo tiene códigos pero no admite un pago previo sin formulario", async () => {
    const id = await fixture();
    const draft = await reception().checkin.messages.prepare(
      input(id, "direct")
    );
    expect(draft.checkinUrl).toBeNull();
    expect(draft.text).toContain("989898");
    await expect(
      reception().checkin.messages.prepare(input(id, "direct", true))
    ).rejects.toThrow("requiere un formulario");
  });
  it("deniega acceso al compositor a usuarios anónimos y limpieza", async () => {
    const id = await fixture();
    await expect(
      publicCaller().checkin.messages.prepare(input(id, "early"))
    ).rejects.toThrow();
    await expect(
      appRouter
        .createCaller(context("housekeeping"))
        .checkin.messages.status({ externalReservationId: id })
    ).rejects.toThrow("permisos de recepción");
  });
});
