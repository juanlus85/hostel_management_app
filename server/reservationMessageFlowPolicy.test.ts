import { describe, expect, it } from "vitest";
import {
  flowHasForm,
  flowSendsCodes,
  messageAmountCents,
  publicFlowPolicy,
} from "../shared/reservationMessageFlow";
import {
  buildConfiguredOnlineCheckinEmail,
  configuredReservationTemplate,
} from "./reservationMessaging";

describe("Política del compositor de mensajes", () => {
  it.each(["early", "access", "manual"] as const)(
    "%s exige formulario y respeta el pago previo",
    purpose => {
      expect(flowHasForm(purpose)).toBe(true);
      expect(publicFlowPolicy(purpose, true, "pending").formUnlocked).toBe(
        false
      );
      expect(publicFlowPolicy(purpose, true, "paid").formUnlocked).toBe(true);
      expect(publicFlowPolicy(purpose, false, "none").formUnlocked).toBe(true);
    }
  );
  it("el modo manual no se convierte en anticipado y nunca entrega códigos", () => {
    expect(publicFlowPolicy("manual", true, "paid")).toEqual({
      purpose: "manual",
      formUnlocked: true,
      sendCodes: false,
      hideRoom: false,
    });
    expect(flowSendsCodes("manual")).toBe(false);
    expect(publicFlowPolicy("early", false, "none").hideRoom).toBe(true);
    expect(publicFlowPolicy("access", true, "pending").sendCodes).toBe(false);
    expect(publicFlowPolicy("access", true, "paid").sendCodes).toBe(true);
    expect(flowHasForm("direct")).toBe(false);
  });
  it.each(["0", "-1", "1.234", "Infinity", "1e2", "1,234.00", "", "0.001"])(
    "rechaza importe ambiguo %s",
    input => expect(() => messageAmountCents(input)).toThrow()
  );
  it.each([
    ["42,50", 4250],
    ["0.01", 1],
    ["100", 10000],
    [" 12.2 ", 1220],
  ] as const)("convierte %s en céntimos exactos", (input, expected) =>
    expect(messageAmountCents(input)).toBe(expected)
  );
  it.each(["es", "en"] as const)(
    "renderiza la plantilla manual %s sin prometer códigos automáticos",
    language => {
      const template = configuredReservationTemplate(
        null,
        "manual_checkin",
        "whatsapp",
        language
      );
      const message = buildConfiguredOnlineCheckinEmail(
        template,
        {
          guestName: "Prueba",
          checkInDate: "2027-02-01",
          checkOutDate: "2027-02-02",
          reservationCode: "TEST",
          roomNumber: "999",
          roomType: "Double",
          roomCode: "987654",
          entranceCode: "123456",
          floor: "P1",
        },
        "https://example.com/checkin-online/test",
        language,
        { name: "Hostel" },
        "manual"
      );
      expect(message.text).toContain("https://example.com/checkin-online/test");
      expect(message.text).not.toContain("987654");
      expect(message.text).not.toContain("123456");
      expect(message.text).not.toContain("999");
      expect(message.text).toContain(
        language === "es"
          ? "no recibirás códigos"
          : "not be delivered automatically"
      );
    }
  );
});
