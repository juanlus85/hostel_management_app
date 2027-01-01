import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ receive: vi.fn(), sync: vi.fn() }));
vi.mock("./reservationMessageFlows", () => ({
  receiveCheckinPaymentWebhook: mocks.receive,
  syncMessageFlowPayment: mocks.sync,
}));
import { handleCheckinPaymentWebhook } from "./sumupCheckinWebhook";
const response = () => ({ sendStatus: vi.fn() }) as any;
const req = (body: unknown) => ({ body }) as any;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.receive.mockResolvedValue(7);
  mocks.sync.mockResolvedValue({});
});
describe("Webhook HTTP de check-in SumUp", () => {
  it("ignora otros eventos sin llamadas", async () => {
    const res = response();
    await handleCheckinPaymentWebhook(req({ event_type: "OTHER" }), res);
    expect(res.sendStatus).toHaveBeenCalledWith(204);
    expect(mocks.receive).not.toHaveBeenCalled();
  });
  it("rechaza identificadores inválidos", async () => {
    const res = response();
    await handleCheckinPaymentWebhook(
      req({ event_type: "CHECKOUT_STATUS_CHANGED", id: "../secret" }),
      res
    );
    expect(res.sendStatus).toHaveBeenCalledWith(400);
    expect(mocks.receive).not.toHaveBeenCalled();
  });
  it("pide reintento si el checkout aún no está asociado o la API falla", async () => {
    mocks.receive.mockRejectedValue(new Error("pendiente"));
    const res = response();
    await handleCheckinPaymentWebhook(
      req({ event_type: "CHECKOUT_STATUS_CHANGED", id: "abc-123" }),
      res
    );
    expect(res.sendStatus).toHaveBeenCalledWith(503);
    expect(mocks.sync).not.toHaveBeenCalled();
  });
  it("responde después de persistir pero antes de completar Cloudbeds", async () => {
    let finish!: () => void;
    mocks.sync.mockImplementation(
      () =>
        new Promise<void>(resolve => {
          finish = resolve;
        })
    );
    const res = response();
    const work = handleCheckinPaymentWebhook(
      req({ event_type: "CHECKOUT_STATUS_CHANGED", id: "abc-123" }),
      res
    );
    await vi.waitFor(() => expect(mocks.sync).toHaveBeenCalledWith(7));
    expect(res.sendStatus).toHaveBeenCalledWith(204);
    expect(mocks.receive).toHaveBeenCalledWith("abc-123", {
      deferCloudbeds: true,
    });
    finish();
    await work;
  });
  it("no responde dos veces si Cloudbeds falla después del ACK", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.sync.mockRejectedValue(new Error("sin conexión"));
    const res = response();
    await handleCheckinPaymentWebhook(
      req({ event_type: "CHECKOUT_STATUS_CHANGED", id: "abc-123" }),
      res
    );
    expect(res.sendStatus).toHaveBeenCalledTimes(1);
    expect(res.sendStatus).toHaveBeenCalledWith(204);
    warning.mockRestore();
  });
});
