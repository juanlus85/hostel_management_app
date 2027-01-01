import type { Request, Response } from "express";
import {
  receiveCheckinPaymentWebhook,
  syncMessageFlowPayment,
} from "./reservationMessageFlows";

export async function handleCheckinPaymentWebhook(req: Request, res: Response) {
  if (req.body?.event_type !== "CHECKOUT_STATUS_CHANGED") {
    res.sendStatus(204);
    return;
  }
  if (
    typeof req.body?.id !== "string" ||
    !/^[a-zA-Z0-9-]{1,128}$/.test(req.body.id)
  ) {
    res.sendStatus(400);
    return;
  }
  let flowId: number | null;
  try {
    // GET autoritativo y pago + intención Cloudbeds pendientes guardados antes del ACK.
    flowId = await receiveCheckinPaymentWebhook(req.body.id, {
      deferCloudbeds: true,
    });
  } catch {
    // Incluye un callback temprano: el proveedor vuelve a intentar, no se descarta.
    res.sendStatus(503);
    return;
  }
  res.sendStatus(204);
  if (flowId) {
    try {
      await syncMessageFlowPayment(flowId);
    } catch {
      // La intención ya está en MySQL. La comprobación del huésped y recepción la recuperan.
      console.warn("Conciliación SumUp/Cloudbeds pendiente de recuperación");
    }
  }
}
