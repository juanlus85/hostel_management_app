import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSumupCheckout,
  findSumupCheckout,
  getSumupCheckout,
  getSumupMerchant,
  isSumupCheckoutUrl,
  sumupConfigured,
  verifySumupCheckout,
  type SumupCheckout,
} from "./sumupCheckin";

const FAKE_KEY = "fake-sandbox-key-not-a-real-secret";
const merchantCode = "MTESTONLY";
const reference = "checkin-test-1";
const checkoutId = "test-checkout-1";
const fetchMock = vi.fn<typeof fetch>();
const expected = { id: checkoutId, reference, amountCents: 1234, merchantCode };
const createInput = {
  reference,
  amountCents: 1234,
  returnUrl: "https://hostel.example/api/sumup/webhook",
  redirectUrl: "https://hostel.example/checkin/test/payment",
  description: "Pago de prueba check-in",
};
function checkout(overrides: Partial<SumupCheckout> = {}): SumupCheckout {
  return {
    id: checkoutId,
    checkout_reference: reference,
    amount: 12.34,
    currency: "EUR",
    merchant_code: merchantCode,
    status: "PENDING",
    hosted_checkout_url: `https://checkout.sumup.com/pay/${checkoutId}`,
    ...overrides,
  };
}
function paidCheckout(): SumupCheckout {
  return checkout({
    status: "PAID",
    transactions: [{ id: "transaction-test-1", transaction_code: "TXTEST1", amount: 12.34, currency: "EUR", status: "SUCCESSFUL", merchant_code: merchantCode }],
  });
}
function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => { throw new Error("Unexpected simulated fetch"); });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("SUMUP_API_KEY", FAKE_KEY);
  vi.stubEnv("SUMUP_MERCHANT_CODE", merchantCode);
  vi.stubEnv("SUMUP_ENVIRONMENT", "");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("SumUp configuration and merchant identity", () => {
  it("requires both settings and does not make a network request for configuration", () => {
    expect(sumupConfigured()).toBe(true);
    vi.stubEnv("SUMUP_API_KEY", "");
    expect(sumupConfigured()).toBe(false);
    vi.stubEnv("SUMUP_API_KEY", FAKE_KEY);
    vi.stubEnv("SUMUP_MERCHANT_CODE", "");
    expect(sumupConfigured()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each([true, false])("requires explicit sandbox=%s and sends server-only Bearer header", async sandbox => {
    fetchMock.mockResolvedValue(json({ merchant_code: merchantCode, sandbox, ignored: "private provider field" }));
    expect(await getSumupMerchant()).toEqual({ merchantCode, sandbox });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://api.sumup.com/v1/merchants/${merchantCode}`);
    expect(init?.headers).toEqual({ Authorization: `Bearer ${FAKE_KEY}`, Accept: "application/json" });
    expect(init?.redirect).toBe("error");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(String(url)).not.toContain(FAKE_KEY);
    expect(init?.body).toBeUndefined();
  });
  it.each([
    { merchant_code: merchantCode },
    { merchant_code: merchantCode, sandbox: "true" },
    { merchant_code: merchantCode, sandbox: 1 },
  ])("rejects unverified or invalid sandbox: %j", async payload => {
    fetchMock.mockResolvedValue(json(payload));
    await expect(getSumupMerchant()).rejects.toThrow(/entorno|sandbox/);
  });
  it("reports merchant mismatch without confusing it with sandbox", async () => {
    fetchMock.mockResolvedValue(json({ merchant_code: "WRONG", sandbox: false }));
    await expect(getSumupMerchant()).rejects.toThrow("no coincide con SUMUP_MERCHANT_CODE");
  });
  it("accepts an omitted sandbox field only for explicitly configured production", async () => {
    vi.stubEnv("SUMUP_ENVIRONMENT", "production");
    fetchMock.mockResolvedValue(json({ merchant_code: merchantCode }));
    await expect(getSumupMerchant()).resolves.toEqual({ merchantCode, sandbox: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]?.method).toBeUndefined();
  });
  it("does not label an unknown environment as sandbox", async () => {
    vi.stubEnv("SUMUP_ENVIRONMENT", "sandbox");
    fetchMock.mockResolvedValue(json({ merchant_code: merchantCode }));
    await expect(getSumupMerchant()).rejects.toThrow("no indica el entorno");
  });
  it.each([
    ["production", true, "esta cuenta es de pruebas"],
    ["sandbox", false, "esta cuenta es real"],
  ] as const)("rejects conflicting explicit %s environment", async (environment, sandbox, message) => {
    vi.stubEnv("SUMUP_ENVIRONMENT", environment);
    fetchMock.mockResolvedValue(json({ merchant_code: merchantCode, sandbox }));
    await expect(getSumupMerchant()).rejects.toThrow(message);
  });
  it("never overrides an invalid sandbox value with explicit production", async () => {
    vi.stubEnv("SUMUP_ENVIRONMENT", "production");
    fetchMock.mockResolvedValue(json({ merchant_code: merchantCode, sandbox: "false" }));
    await expect(getSumupMerchant()).rejects.toThrow("sandbox no válida");
  });
  it("rejects an unsupported declared environment", async () => {
    vi.stubEnv("SUMUP_ENVIRONMENT", "live");
    fetchMock.mockResolvedValue(json({ merchant_code: merchantCode, sandbox: false }));
    await expect(getSumupMerchant()).rejects.toThrow("production o sandbox");
  });
  it("never returns provider payloads, the API key, or network exception details", async () => {
    fetchMock.mockResolvedValueOnce(json({ error: `${FAKE_KEY} sensitive payload` }, 401));
    const error = await getSumupMerchant().catch(value => value as Error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("SumUp respondió HTTP 401.");
    expect(String(error)).not.toContain(FAKE_KEY);
    fetchMock.mockRejectedValueOnce(new Error(`socket ${FAKE_KEY} details`));
    await expect(getSumupMerchant()).rejects.toThrow("No se pudo confirmar la respuesta de SumUp.");
  });
  it("fails locally when not configured, without printing or sending secrets", async () => {
    vi.stubEnv("SUMUP_API_KEY", "");
    await expect(getSumupMerchant()).rejects.toThrow("no está configurado");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Hosted Checkout URL trust boundary", () => {
  it.each([
    "https://checkout.sumup.com/pay/test-id",
    "https://checkout.sumup.com/pay/8f9316a3-cda9-42a9-9771-54d534315676",
  ])("accepts documented HTTPS URL %s", value => {
    expect(isSumupCheckoutUrl(value)).toBe(true);
  });
  it.each([
    "http://checkout.sumup.com/pay/id",
    "https://checkout.sumup.com.evil.example/pay/id",
    "https://evil.example/checkout.sumup.com/pay/id",
    "https://checkout.sumup.com@evil.example/pay/id",
    "https://evil@checkout.sumup.com/pay/id",
    "https://checkout.sumup.com:444/pay/id",
    "https://api.sumup.com/pay/id",
    "https://checkout.sumup.com/pay/id?redirect=https://evil.example",
    "https://checkout.sumup.com/pay/id#https://evil.example",
    "https://checkout.sumup.com/pay/id%2F..",
    "https://checkout.sumup.com/other/id",
    "https://checkout.sumup.com/pay/",
    " https://checkout.sumup.com/pay/id",
    "https://checkout.sumup.com\\@evil.example/pay/id",
    "javascript:alert(1)",
    "//checkout.sumup.com/pay/id",
  ])("rejects unsafe URL %s", value => {
    expect(isSumupCheckoutUrl(value)).toBe(false);
  });
});

describe("checkout fetch, creation and conflict recovery", () => {
  it("creates hosted checkout in EUR, with safe headers and thirty-minute valid_until", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-01T12:00:00Z"));
    fetchMock.mockResolvedValue(json({ ...checkout(), card: { pan: "must-not-pass-through" } }, 201));
    expect(await createSumupCheckout(createInput)).toEqual(checkout());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.sumup.com/v0.1/checkouts");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({ Authorization: `Bearer ${FAKE_KEY}`, Accept: "application/json", "Content-Type": "application/json" });
    expect(JSON.parse(String(init?.body))).toEqual({
      checkout_reference: reference, amount: 12.34, currency: "EUR", merchant_code: merchantCode,
      description: createInput.description, return_url: createInput.returnUrl, redirect_url: createInput.redirectUrl,
      hosted_checkout: { enabled: true }, valid_until: "2027-01-01T12:30:00.000Z",
    });
    expect(String(init?.body)).not.toContain(FAKE_KEY);
  });
  it("recovers 409 using an exact checkout_reference GET, with one POST only", async () => {
    fetchMock.mockResolvedValueOnce(json({ error: "DUPLICATED_CHECKOUT" }, 409))
      .mockResolvedValueOnce(json([checkout({ checkout_reference: "not-the-reference" }), checkout()]));
    expect(await createSumupCheckout(createInput)).toEqual(checkout());
    expect(fetchMock.mock.calls.map(([, init]) => init?.method ?? "GET")).toEqual(["POST", "GET"]);
    expect(fetchMock.mock.calls[1][0]).toBe(`https://api.sumup.com/v0.1/checkouts?checkout_reference=${reference}`);
  });
  it.each([408, 429, 500, 502])("recovers uncertain HTTP %s using GET, never a second POST", async status => {
    fetchMock.mockResolvedValueOnce(json({ sensitive: FAKE_KEY }, status)).mockResolvedValueOnce(json([checkout()]));
    expect(await createSumupCheckout(createInput)).toEqual(checkout());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });
  it("does not retry or reconcile a definitive 400 rejection", async () => {
    fetchMock.mockResolvedValue(json({ error: FAKE_KEY }, 400));
    await expect(createSumupCheckout(createInput)).rejects.toThrow("HTTP 400");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("returns a safe review error if a conflict cannot be recovered", async () => {
    fetchMock.mockResolvedValueOnce(json({ error: FAKE_KEY }, 409)).mockResolvedValueOnce(json([]));
    const error = await createSumupCheckout(createInput).catch(value => value as Error);
    expect(String(error)).toContain("No se pudo recuperar");
    expect(String(error)).not.toContain(FAKE_KEY);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });
  it("recovers a timeout by reference and aborts the original request", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementationOnce(() => new Promise<Response>(() => {})).mockResolvedValueOnce(json([checkout()]));
    const promise = createSumupCheckout(createInput);
    await vi.advanceTimersByTimeAsync(12_001);
    expect(await promise).toEqual(checkout());
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });
  it("fails safely if both creation and recovery time out", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
    const assertion = expect(createSumupCheckout(createInput)).rejects.toThrow("No se ha repetido la creación");
    await vi.advanceTimersByTimeAsync(24_001);
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it("recovers a network error or malformed success only with GET", async () => {
    fetchMock.mockRejectedValueOnce(new Error(FAKE_KEY)).mockResolvedValueOnce(json([checkout()]));
    expect(await createSumupCheckout(createInput)).toEqual(checkout());
    fetchMock.mockResolvedValueOnce(new Response("invalid json", { status: 201 })).mockResolvedValueOnce(json([checkout()]));
    expect(await createSumupCheckout(createInput)).toEqual(checkout());
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(2);
  });
  it("rejects a malicious hosted URL from both POST and recovery", async () => {
    const malicious = checkout({ hosted_checkout_url: "https://checkout.sumup.com.evil.example/pay/id" });
    fetchMock.mockResolvedValueOnce(json(malicious, 201)).mockResolvedValueOnce(json([malicious]));
    await expect(createSumupCheckout(createInput)).rejects.toThrow("No se pudo recuperar");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it.each([
    { amount: 12.35 }, { currency: "USD" }, { merchant_code: "OTHER" },
    { checkout_reference: "OTHER" }, { hosted_checkout_url: undefined },
  ])("rejects unsafe recovered checkout %j", async overrides => {
    fetchMock.mockResolvedValueOnce(json({}, 409)).mockResolvedValueOnce(json([checkout(overrides)]));
    await expect(createSumupCheckout(createInput)).rejects.toThrow("No se pudo recuperar");
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });
  it.each([
    { amountCents: 0 }, { amountCents: -1 }, { amountCents: 12.5 },
    { reference: "" }, { reference: "x".repeat(65) },
    { returnUrl: "http://hostel.example/callback" }, { redirectUrl: "javascript:bad" },
  ])("rejects bad creation input before fetch %j", async overrides => {
    await expect(createSumupCheckout({ ...createInput, ...overrides })).rejects.toThrow("no son válidos");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("fetches by ID, whitelists transaction fields, and retains expiry", async () => {
    const paid = paidCheckout();
    fetchMock.mockResolvedValue(json({ ...paid, valid_until: null, date: "2027-01-01T12:00:00Z", transactions: paid.transactions?.map(transaction => ({ ...transaction, card: { pan: "private" } })) }));
    const actual = await getSumupCheckout(checkoutId);
    expect(actual).toEqual({ ...paid, valid_until: null, date: "2027-01-01T12:00:00Z" });
    expect(fetchMock.mock.calls[0][0]).toBe(`https://api.sumup.com/v0.1/checkouts/${checkoutId}`);
    expect(JSON.stringify(actual)).not.toContain("private");
  });
  it.each([
    {}, { ...checkout(), id: "other-id" }, { ...checkout(), merchant_code: "OTHER" },
    { ...checkout(), amount: "12.34" }, { ...checkout(), amount: 12.345 },
    { ...checkout(), transactions: [null] }, { ...checkout(), transactions: [{ status: 1 }] },
    { ...checkout(), hosted_checkout_url: "http://checkout.sumup.com/pay/id" },
    { ...checkout(), valid_until: "not-a-timestamp" }, { ...checkout(), date: "2027-01-01" },
    { ...checkout(), valid_until: "2027-99-99T12:00:00Z" },
  ])("rejects incomplete or mismatched GET data %j", async payload => {
    fetchMock.mockResolvedValue(json(payload));
    await expect(getSumupCheckout(checkoutId)).rejects.toThrow();
  });
  it("find returns null only for an exact-reference miss, and rejects duplicate matches", async () => {
    fetchMock.mockResolvedValueOnce(json([checkout({ checkout_reference: `${reference}-extra` })]));
    expect(await findSumupCheckout(reference)).toBeNull();
    fetchMock.mockResolvedValueOnce(json([checkout(), checkout({ id: "second" })]));
    await expect(findSumupCheckout(reference)).rejects.toThrow("varios checkouts");
  });
  it("requires a list response rather than treating malformed payload as not found", async () => {
    fetchMock.mockResolvedValue(json({ data: [checkout()] }));
    await expect(findSumupCheckout(reference)).rejects.toThrow("datos incompletos");
  });
  it("bounds a GET timeout and suppresses raw network errors", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
    const assertion = expect(getSumupCheckout(checkoutId)).rejects.toThrow("tiempo de espera");
    await vi.advanceTimersByTimeAsync(12_001);
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("authoritative PAID verification", () => {
  const unpaid = { paid: false, transactionCode: null, transactionId: null };
  it("requires PAID plus one complete SUCCESSFUL transaction and distinguishes its identifiers", () => {
    expect(verifySumupCheckout(paidCheckout(), expected)).toEqual({ paid: true, transactionCode: "TXTEST1", transactionId: "transaction-test-1" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("permits a transaction merchant omitted by API, but never a mismatched merchant", () => {
    const paid = paidCheckout();
    delete paid.transactions![0].merchant_code;
    expect(verifySumupCheckout(paid, expected).paid).toBe(true);
    paid.transactions![0].merchant_code = "WRONG";
    expect(verifySumupCheckout(paid, expected)).toEqual(unpaid);
  });
  it("handles exact cents such as 0.29 without rounding tolerance", () => {
    const paid = paidCheckout();
    paid.amount = 0.29;
    paid.transactions![0].amount = 0.29;
    expect(verifySumupCheckout(paid, { ...expected, amountCents: 29 }).paid).toBe(true);
    paid.amount = 0.291;
    expect(verifySumupCheckout(paid, { ...expected, amountCents: 29 })).toEqual(unpaid);
  });
  it.each([
    { id: "OTHER" }, { checkout_reference: "OTHER" }, { merchant_code: "OTHER" },
    { amount: 12.33 }, { amount: 12.34001 }, { currency: "USD" },
    { status: "PENDING" }, { status: "FAILED" }, { status: "EXPIRED" }, { status: "paid" },
    { transactions: undefined }, { transactions: [] },
  ])("fails closed for checkout mismatch or incomplete payment %j", overrides => {
    expect(verifySumupCheckout({ ...paidCheckout(), ...overrides }, expected)).toEqual(unpaid);
  });
  it.each([
    { id: undefined }, { transaction_code: undefined }, { amount: undefined }, { amount: 12.35 },
    { amount: 12.345 }, { currency: undefined }, { currency: "USD" }, { merchant_code: "WRONG" },
    { status: undefined }, { status: "PENDING" }, { status: "FAILED" }, { status: "REFUNDED" },
  ])("fails closed for invalid transaction %j", overrides => {
    const paid = paidCheckout();
    Object.assign(paid.transactions![0], overrides);
    expect(verifySumupCheckout(paid, expected)).toEqual(unpaid);
  });
  it("rejects an additional refunded transaction even if checkout still says PAID", () => {
    const paid = paidCheckout();
    paid.transactions!.push({ id: "refund", status: "REFUNDED", amount: 12.34, currency: "EUR" });
    expect(verifySumupCheckout(paid, expected)).toEqual(unpaid);
  });
  it("rejects two successful transactions as ambiguous", () => {
    const paid = paidCheckout();
    paid.transactions!.push({ ...paid.transactions![0], id: "another", transaction_code: "ANOTHER" });
    expect(verifySumupCheckout(paid, expected)).toEqual(unpaid);
  });
  it("does not infer payment from redirect/webhook payload or status alone", () => {
    expect(verifySumupCheckout({ event_type: "CHECKOUT_STATUS_CHANGED", id: checkoutId } as unknown as SumupCheckout, expected)).toEqual(unpaid);
    expect(verifySumupCheckout(checkout({ status: "PAID" }), expected)).toEqual(unpaid);
  });
});
