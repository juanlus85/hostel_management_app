import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reconcileCloudbedsSumup } from "./cloudbedsSumupSync";
import type { CloudbedsTransaction } from "./cloudbedsTransactions";

const FAKE_KEY = "fake-cloudbeds-test-key-not-real";
const fetchMock = vi.fn<typeof fetch>();
const input = {
  apiKey: FAKE_KEY,
  propertyId: "TEST-PROPERTY",
  reservationId: "FICTITIOUS-RESERVATION",
  amountCents: 1234,
  transactionCode: "TXTEST1",
  sandbox: true,
  allowTestCloudbeds: true,
  mayPost: true,
};
const reference = `SUMUP:${input.transactionCode}`;
function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
}
function payment(overrides: Partial<CloudbedsTransaction> = {}): CloudbedsTransaction {
  return {
    id: "posted-payment-test", amount: "-12.34", currency: "EUR",
    sourceIdentifier: input.reservationId, sourceKind: "RESERVATION",
    transactionCategory: "PAYMENT", internalCode: "9200",
    description: reference, paymentMethodName: "SumUp",
    ...overrides,
  };
}
function accounting(rows: CloudbedsTransaction[] = [], nextPageToken?: string): Response {
  return json({ transactions: rows, ...(nextPageToken ? { nextPageToken } : {}) });
}
function methods(rows = [{ type: "sumup_custom", name: "SumUp" }]): Response {
  return json({ success: true, data: rows });
}
function snapshot(balance: number | string = "71.66"): Response {
  return json({ success: true, data: { reservationID: input.reservationId, balance } });
}
function postCalls() {
  return fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/postPayment"));
}
function queueSuccessfulPost() {
  fetchMock.mockResolvedValueOnce(accounting()).mockResolvedValueOnce(methods())
    .mockResolvedValueOnce(json({ success: true, paymentID: "test-payment" }))
    .mockResolvedValueOnce(snapshot());
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => { throw new Error("Unexpected simulated fetch"); });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("CLOUDBEDS_SUMUP_PAYMENT_METHOD", "");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Cloudbeds SumUp reconciliation", () => {
  it("skips sandbox flows without explicit per-flow authorization, with no Cloudbeds calls", async () => {
    expect(await reconcileCloudbedsSumup({ ...input, allowTestCloudbeds: false })).toMatchObject({ state: "test_skipped", amountPending: null });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("does not need test permission for a verified non-sandbox flow", async () => {
    fetchMock.mockResolvedValueOnce(accounting([payment()])).mockResolvedValueOnce(snapshot());
    expect(await reconcileCloudbedsSumup({ ...input, sandbox: false, allowTestCloudbeds: false })).toEqual({ state: "synced", note: null, amountPending: "71.66" });
    expect(postCalls()).toHaveLength(0);
  });
  it("recognizes existing posted PAYMENT by description and refreshes official balance, without catalog or POST", async () => {
    fetchMock.mockResolvedValueOnce(accounting([payment()])).mockResolvedValueOnce(snapshot("0.00"));
    expect(await reconcileCloudbedsSumup(input)).toEqual({ state: "synced", note: null, amountPending: "0.00" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(postCalls()).toHaveLength(0);
  });
  it("recognizes reference in notes even when payment label hides it", async () => {
    fetchMock.mockResolvedValueOnce(accounting([payment({ description: "Pago tarjeta", notes: `Registro (${reference}) test` })])).mockResolvedValueOnce(snapshot());
    expect((await reconcileCloudbedsSumup(input)).state).toBe("synced");
    expect(postCalls()).toHaveLength(0);
  });
  it("reconciliation-only mayPost=false can recognize an existing payment", async () => {
    fetchMock.mockResolvedValueOnce(accounting([payment()])).mockResolvedValueOnce(snapshot());
    expect((await reconcileCloudbedsSumup({ ...input, mayPost: false })).state).toBe("synced");
    expect(postCalls()).toHaveLength(0);
  });
  it("reconciliation-only mayPost=false never POSTs when reference is not found", async () => {
    fetchMock.mockResolvedValueOnce(accounting());
    const result = await reconcileCloudbedsSumup({ ...input, mayPost: false });
    expect(result.state).toBe("review");
    expect(result.note).toContain("envío previo incierto");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(postCalls()).toHaveLength(0);
  });
  it("posts once using a real unique SumUp method and the stable reference, then fetches official balance", async () => {
    queueSuccessfulPost();
    expect(await reconcileCloudbedsSumup(input)).toEqual({ state: "synced", note: null, amountPending: "71.66" });
    expect(postCalls()).toHaveLength(1);
    const [accountingUrl, accountingInit] = fetchMock.mock.calls[0];
    expect(accountingUrl).toBe("https://api.cloudbeds.com/accounting/v1.0/transactions");
    expect(accountingInit?.headers).toEqual({ Authorization: `Bearer ${FAKE_KEY}`, "X-Property-ID": input.propertyId, "Content-Type": "application/json", Accept: "application/json" });
    expect(accountingInit?.redirect).toBe("error");
    const accountingBody = JSON.parse(String(accountingInit?.body));
    expect(accountingBody).toEqual({ filters: { and: [
      { field: "source_identifier", operator: "equals", value: input.reservationId },
      { field: "source_kind", operator: "equals", value: "RESERVATION" },
    ] }, limit: 1100, sort: [{ field: "service_date", direction: "asc" }] });
    const [postUrl, postInit] = postCalls()[0];
    expect(String(postUrl)).toBe("https://api.cloudbeds.com/api/v1.3/postPayment");
    expect(postInit?.headers).toEqual({ "x-api-key": FAKE_KEY, Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" });
    expect(Object.fromEntries(new URLSearchParams(String(postInit?.body)))).toEqual({
      propertyID: input.propertyId, reservationID: input.reservationId, type: "sumup_custom",
      amount: "12.34", isDeposit: "false", description: reference,
    });
    for (const [url, init] of fetchMock.mock.calls) {
      expect(String(url)).not.toContain(FAKE_KEY);
      expect(String(init?.body ?? "")).not.toContain(FAKE_KEY);
    }
  });
  it("reads all pages even when the match appears early, and handles nested snake-case pagination", async () => {
    fetchMock.mockResolvedValueOnce(json({ transactions: [payment()], pagination: { next_page_token: "page-2" } }))
      .mockResolvedValueOnce(accounting([])).mockResolvedValueOnce(snapshot());
    expect((await reconcileCloudbedsSumup(input)).state).toBe("synced");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body)).pageToken).toBe("page-2");
    expect(postCalls()).toHaveLength(0);
  });
  it("finds a payment on the final page and accepts compatibility content", async () => {
    fetchMock.mockResolvedValueOnce(accounting([], "next"))
      .mockResolvedValueOnce(json({ content: [payment()] })).mockResolvedValueOnce(snapshot());
    expect((await reconcileCloudbedsSumup(input)).state).toBe("synced");
    expect(postCalls()).toHaveLength(0);
  });
  it("fails closed when a later page fails, even after an early match", async () => {
    fetchMock.mockResolvedValueOnce(accounting([payment()], "next")).mockRejectedValueOnce(new Error(FAKE_KEY));
    const result = await reconcileCloudbedsSumup(input);
    expect(result.state).toBe("pending");
    expect(result.note).toContain("folio completo");
    expect(JSON.stringify(result)).not.toContain(FAKE_KEY);
    expect(postCalls()).toHaveLength(0);
  });
  it("fails closed on repeated pagination tokens rather than treating the folio as complete", async () => {
    fetchMock.mockResolvedValueOnce(accounting([], "same")).mockResolvedValueOnce(accounting([], "same"));
    expect((await reconcileCloudbedsSumup(input)).state).toBe("pending");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(postCalls()).toHaveLength(0);
  });
  it("fails closed on the fifty-page cap rather than posting after truncated pagination", async () => {
    fetchMock.mockImplementation(async () => accounting([], `page-${fetchMock.mock.calls.length}`));
    expect((await reconcileCloudbedsSumup(input)).state).toBe("pending");
    expect(fetchMock).toHaveBeenCalledTimes(50);
    expect(postCalls()).toHaveLength(0);
  });
  it.each([
    { amount: "12.34" }, { amount: "-12.35" }, { amount: "-12.3401" },
    { transactionCategory: "CHARGE", internalCode: "1000" },
    { transactionCategory: "REFUND" }, { internalCode: "9200V" },
    { sourceIdentifier: "OTHER-RESERVATION" }, { sourceKind: "GUEST" },
    { currency: "USD" }, { sourceIdentifier: undefined }, { id: undefined },
  ])("does not identify invalid matching evidence as payment or create duplicates %j", async overrides => {
    fetchMock.mockResolvedValueOnce(accounting([payment(overrides)]));
    const result = await reconcileCloudbedsSumup(input);
    expect(result.state).toBe("review");
    expect(postCalls()).toHaveLength(0);
  });
  it("rejects refunded/void status with a payment-category negative record", async () => {
    fetchMock.mockResolvedValueOnce(json({ transactions: [{ ...payment(), status: "REFUNDED" }] }));
    expect((await reconcileCloudbedsSumup(input)).state).toBe("review");
    expect(postCalls()).toHaveLength(0);
  });
  it("never infers payment solely from a PAYMENT word in the description", async () => {
    fetchMock.mockResolvedValueOnce(accounting([payment({ transactionCategory: undefined, internalCode: "1000", description: `PAYMENT ${reference}` })]));
    expect((await reconcileCloudbedsSumup(input)).state).toBe("review");
    expect(postCalls()).toHaveLength(0);
  });
  it("does not match a reference prefix and therefore reconciliation-only returns review", async () => {
    fetchMock.mockResolvedValueOnce(accounting([payment({ description: `${reference}-extra` })]));
    expect((await reconcileCloudbedsSumup({ ...input, mayPost: false })).state).toBe("review");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(postCalls()).toHaveLength(0);
  });
  it("rejects duplicate payment IDs/reference records with conflicting evidence", async () => {
    fetchMock.mockResolvedValueOnce(accounting([payment(), payment({ amount: "-10.00" })]));
    expect((await reconcileCloudbedsSumup(input)).state).toBe("review");
    expect(postCalls()).toHaveLength(0);
  });
  it("deduplicates identical records by ID but flags two payments with the same reference", async () => {
    fetchMock.mockResolvedValueOnce(accounting([payment(), payment()])).mockResolvedValueOnce(snapshot());
    expect((await reconcileCloudbedsSumup(input)).state).toBe("synced");
    fetchMock.mockResolvedValueOnce(accounting([payment(), payment({ id: "second-payment" })]));
    expect((await reconcileCloudbedsSumup(input)).state).toBe("review");
    expect(postCalls()).toHaveLength(0);
  });
  it.each([
    { catalog: [] }, { catalog: [{ type: "credit_card", name: "Credit Card" }] },
    { catalog: [{ type: "credit_card", name: "SumUp" }] },
    { catalog: [{ type: "sumup_one", name: "SumUp" }, { type: "sumup_two", name: "Sum Up" }] },
  ])("missing/generic/ambiguous methods are pending and never silently substituted: %j", async ({ catalog }) => {
    fetchMock.mockResolvedValueOnce(accounting()).mockResolvedValueOnce(methods(catalog));
    const result = await reconcileCloudbedsSumup(input);
    expect(result.state).toBe("pending");
    expect(result.note).toContain("método SumUp único");
    expect(postCalls()).toHaveLength(0);
  });
  it("permits an explicit catalog method to disambiguate SumUp", async () => {
    vi.stubEnv("CLOUDBEDS_SUMUP_PAYMENT_METHOD", "sumup_two");
    fetchMock.mockResolvedValueOnce(accounting()).mockResolvedValueOnce(methods([
      { type: "sumup_one", name: "SumUp" }, { type: "sumup_two", name: "SumUp Online" },
    ])).mockResolvedValueOnce(json({ success: true })).mockResolvedValueOnce(snapshot());
    expect((await reconcileCloudbedsSumup(input)).state).toBe("synced");
    expect(new URLSearchParams(String(postCalls()[0][1]?.body)).get("type")).toBe("sumup_two");
  });
  it("requires an explicit environment method to exist in catalog, never invents its value", async () => {
    vi.stubEnv("CLOUDBEDS_SUMUP_PAYMENT_METHOD", "invented");
    fetchMock.mockResolvedValueOnce(accounting()).mockResolvedValueOnce(methods());
    expect((await reconcileCloudbedsSumup(input)).state).toBe("pending");
    expect(postCalls()).toHaveLength(0);
  });
  it.each([
    { type: "credit_card", name: "SumUp" },
    { type: "generic-id", name: "Credit Card" },
  ])("rejects explicitly configured generic methods %j", async method => {
    vi.stubEnv("CLOUDBEDS_SUMUP_PAYMENT_METHOD", method.type);
    fetchMock.mockResolvedValueOnce(accounting()).mockResolvedValueOnce(methods([method]));
    expect((await reconcileCloudbedsSumup(input)).state).toBe("pending");
    expect(postCalls()).toHaveLength(0);
  });
  it("uses safe pending notes for failures before the financial POST", async () => {
    fetchMock.mockResolvedValueOnce(accounting()).mockResolvedValueOnce(json({ success: false, message: `${FAKE_KEY} private catalog message` }));
    const result = await reconcileCloudbedsSumup(input);
    expect(result.state).toBe("pending");
    expect(result.note).toContain("catálogo");
    expect(JSON.stringify(result)).not.toContain(FAKE_KEY);
    expect(postCalls()).toHaveLength(0);
  });
  it.each([400, 401, 500])("any error DURING financial POST (HTTP %s) is review with no automatic repeat", async status => {
    fetchMock.mockResolvedValueOnce(accounting()).mockResolvedValueOnce(methods())
      .mockResolvedValueOnce(json({ message: `${FAKE_KEY} private financial payload` }, status));
    const result = await reconcileCloudbedsSumup(input);
    expect(result.state).toBe("review");
    expect(result.note).toContain("incierto");
    expect(JSON.stringify(result)).not.toContain(FAKE_KEY);
    expect(postCalls()).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
  it.each([{}, { success: "true" }, { success: false }, null])("an incomplete 2xx financial POST is review, not synced: %j", async payload => {
    fetchMock.mockResolvedValueOnce(accounting()).mockResolvedValueOnce(methods()).mockResolvedValueOnce(json(payload));
    expect((await reconcileCloudbedsSumup(input)).state).toBe("review");
    expect(postCalls()).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
  it("marks a financial POST network error review, and next mayPost=false only reconciles", async () => {
    fetchMock.mockResolvedValueOnce(accounting()).mockResolvedValueOnce(methods()).mockRejectedValueOnce(new Error(FAKE_KEY));
    expect((await reconcileCloudbedsSumup(input)).state).toBe("review");
    fetchMock.mockResolvedValueOnce(accounting());
    expect((await reconcileCloudbedsSumup({ ...input, mayPost: false })).state).toBe("review");
    expect(postCalls()).toHaveLength(1);
  });
  it("marks a POST timeout review, without assuming cancellation or repeating POST", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(accounting()).mockResolvedValueOnce(methods())
      .mockImplementationOnce(() => new Promise<Response>(() => {}));
    const promise = reconcileCloudbedsSumup(input);
    await vi.advanceTimersByTimeAsync(12_001);
    const result = await promise;
    expect(result.state).toBe("review");
    expect(result.amountPending).toBeNull();
    expect(postCalls()).toHaveLength(1);
  });
  it("marks Accounting timeout pending, aborts only the read, and never POSTs", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
    const promise = reconcileCloudbedsSumup(input);
    await vi.advanceTimersByTimeAsync(12_001);
    expect((await promise).state).toBe("pending");
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(postCalls()).toHaveLength(0);
  });
  it.each([true, false])("a failed snapshot does not undo an existing/newly recorded payment: existing=%s", async existing => {
    if (existing) fetchMock.mockResolvedValueOnce(accounting([payment()]));
    else fetchMock.mockResolvedValueOnce(accounting()).mockResolvedValueOnce(methods()).mockResolvedValueOnce(json({ success: true }));
    fetchMock.mockRejectedValueOnce(new Error(`${FAKE_KEY} private balance`));
    const result = await reconcileCloudbedsSumup(input);
    expect(result).toEqual({ state: "synced", amountPending: null, note: "El pago está registrado; no se pudo actualizar el saldo oficial de Cloudbeds." });
    expect(postCalls()).toHaveLength(existing ? 0 : 1);
    expect(JSON.stringify(result)).not.toContain(FAKE_KEY);
  });
  it("snapshot timeout leaves a confirmed payment synced and aborts only the balance read", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(accounting([payment()])).mockImplementationOnce(() => new Promise<Response>(() => {}));
    const promise = reconcileCloudbedsSumup(input);
    await vi.advanceTimersByTimeAsync(12_001);
    expect(await promise).toMatchObject({ state: "synced", amountPending: null });
    expect(fetchMock.mock.calls[1][1]?.signal?.aborted).toBe(true);
    expect(postCalls()).toHaveLength(0);
  });
  it("missing official balance remains null rather than subtracting amount locally", async () => {
    fetchMock.mockResolvedValueOnce(accounting([payment()])).mockResolvedValueOnce(json({ success: true, data: {} }));
    expect(await reconcileCloudbedsSumup(input)).toEqual({ state: "synced", amountPending: null, note: "El pago está registrado; Cloudbeds no facilitó el saldo oficial actualizado." });
  });
  it.each([
    { transactions: [] , errors: ["private error"] },
    { success: false, transactions: [] }, {}, { transactions: "invalid" },
  ])("invalid Accounting payload is not interpreted as an empty folio %j", async payload => {
    fetchMock.mockResolvedValueOnce(json(payload));
    expect((await reconcileCloudbedsSumup(input)).state).toBe("pending");
    expect(postCalls()).toHaveLength(0);
  });
  it("read failure for mayPost=false preserves review state instead of making it retryable", async () => {
    fetchMock.mockRejectedValueOnce(new Error(FAKE_KEY));
    expect((await reconcileCloudbedsSumup({ ...input, mayPost: false })).state).toBe("review");
    expect(postCalls()).toHaveLength(0);
  });
  it.each([
    { apiKey: "" }, { propertyId: "" }, { reservationId: "" },
    { amountCents: 0 }, { amountCents: 12.5 }, { transactionCode: "" },
    { transactionCode: "bad reference with spaces" },
  ])("invalid input is safely pending before any calls %j", async overrides => {
    expect((await reconcileCloudbedsSumup({ ...input, ...overrides })).state).toBe("pending");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
