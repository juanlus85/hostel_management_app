export const MESSAGE_FLOW_PURPOSES = [
  "early",
  "access",
  "manual",
  "direct",
] as const;
export type MessageFlowPurpose = (typeof MESSAGE_FLOW_PURPOSES)[number];
export const MESSAGE_FLOW_TOKEN_PREFIX = "c1f12027";

export function flowSendsCodes(purpose: MessageFlowPurpose) {
  return purpose === "access" || purpose === "direct";
}
export function flowHasForm(purpose: MessageFlowPurpose) {
  return purpose !== "direct";
}
export function flowMessageType(purpose: MessageFlowPurpose) {
  return purpose === "early"
    ? "early_checkin"
    : purpose === "direct"
      ? "welcome"
      : purpose === "manual"
        ? "manual_checkin"
        : "online_checkin";
}
export function messageAmountCents(value: string) {
  const normalized = value.trim().replace(",", ".");
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(normalized))
    throw new Error("Indica un importe válido con un máximo de dos decimales");
  const [whole, fraction = ""] = normalized.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents <= 0)
    throw new Error("El importe debe ser superior a 0 €");
  return cents;
}
export function publicFlowPolicy(
  purpose: Exclude<MessageFlowPurpose, "direct">,
  requiresPayment: boolean,
  paymentStatus: string
) {
  const formUnlocked = !requiresPayment || paymentStatus === "paid";
  return {
    purpose,
    formUnlocked,
    sendCodes: purpose === "access" && formUnlocked,
    hideRoom: purpose === "early" || !formUnlocked,
  };
}
