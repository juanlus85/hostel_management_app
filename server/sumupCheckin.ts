export type SumupCheckout = {
  id: string;
  checkout_reference: string;
  amount: number;
  currency: string;
  merchant_code: string;
  status: string;
  hosted_checkout_url?: string;
  date?: string;
  valid_until?: string | null;
  transactions?: Array<{
    id?: string;
    transaction_code?: string;
    amount?: number;
    currency?: string;
    status?: string;
    merchant_code?: string;
  }>;
};

const API = "https://api.sumup.com";
const TIMEOUT_MS = 12_000;
const INVALID_RESPONSE = "SumUp devolvió datos incompletos o no válidos.";
type RecordValue = Record<string, unknown>;

class SumupRequestError extends Error {
  constructor(message: string, readonly uncertain: boolean) {
    super(message);
    this.name = "SumupRequestError";
  }
}

function record(value: unknown): RecordValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(INVALID_RESPONSE);
  return value as RecordValue;
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(value);
}

function configuration() {
  const apiKey = process.env.SUMUP_API_KEY?.trim();
  const merchantCode = process.env.SUMUP_MERCHANT_CODE?.trim();
  if (!nonempty(apiKey) || !nonempty(merchantCode)) {
    throw new Error("SumUp no está configurado correctamente.");
  }
  return { apiKey, merchantCode };
}

export function sumupConfigured(): boolean {
  return nonempty(process.env.SUMUP_API_KEY?.trim()) && nonempty(process.env.SUMUP_MERCHANT_CODE?.trim());
}

/** Only the documented Hosted Checkout origin/path is trusted, not arbitrary SumUp subdomains. */
export function isSumupCheckoutUrl(value: string): boolean {
  if (typeof value !== "string" || value !== value.trim() || /[\\\x00-\x20\x7f]/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "checkout.sumup.com" &&
      !url.username && !url.password && !url.port && !url.search && !url.hash &&
      /^\/pay\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname);
  } catch {
    return false;
  }
}

function validAppUrl(value: string): boolean {
  if (typeof value !== "string" || value !== value.trim() || /[\\\x00-\x20\x7f]/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** Decimal equality, without rounding away fractions of a cent or floating-point multiplication errors. */
function cents(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!match) return null;
  const result = Number(match[1]) * 100 + Number((match[2] || "").padEnd(2, "0"));
  return Number.isSafeInteger(result) ? result : null;
}

function validTimestamp(value: unknown): value is string {
  return typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value));
}

function normalizeCheckout(value: unknown): SumupCheckout {
  const payload = record(value);
  for (const key of ["id", "checkout_reference", "currency", "merchant_code", "status"]) {
    if (!nonempty(payload[key])) throw new Error(INVALID_RESPONSE);
  }
  if (cents(payload.amount) === null) throw new Error(INVALID_RESPONSE);
  if (payload.hosted_checkout_url !== undefined &&
      (typeof payload.hosted_checkout_url !== "string" || !isSumupCheckoutUrl(payload.hosted_checkout_url))) {
    throw new Error("SumUp devolvió un enlace de pago no válido.");
  }
  if (payload.date !== undefined && !validTimestamp(payload.date)) throw new Error(INVALID_RESPONSE);
  if (payload.valid_until !== undefined && payload.valid_until !== null && !validTimestamp(payload.valid_until)) {
    throw new Error(INVALID_RESPONSE);
  }
  // Deliberately whitelist fields. Never pass through card data or provider error payloads.
  const checkout: SumupCheckout = {
    id: payload.id as string,
    checkout_reference: payload.checkout_reference as string,
    amount: payload.amount as number,
    currency: payload.currency as string,
    merchant_code: payload.merchant_code as string,
    status: payload.status as string,
  };
  if (typeof payload.hosted_checkout_url === "string") checkout.hosted_checkout_url = payload.hosted_checkout_url;
  if (typeof payload.date === "string") checkout.date = payload.date;
  if (payload.valid_until === null || typeof payload.valid_until === "string") checkout.valid_until = payload.valid_until;
  if (payload.transactions !== undefined) {
    if (!Array.isArray(payload.transactions)) throw new Error(INVALID_RESPONSE);
    checkout.transactions = payload.transactions.map(value => {
      const transaction = record(value);
      const result: NonNullable<SumupCheckout["transactions"]>[number] = {};
      for (const key of ["id", "transaction_code", "currency", "status", "merchant_code"] as const) {
        if (transaction[key] !== undefined) {
          if (!nonempty(transaction[key])) throw new Error(INVALID_RESPONSE);
          result[key] = transaction[key];
        }
      }
      if (transaction.amount !== undefined) {
        if (cents(transaction.amount) === null) throw new Error(INVALID_RESPONSE);
        result.amount = transaction.amount as number;
      }
      return result;
    });
  }
  return checkout;
}

async function request(path: string, init: RequestInit = {}): Promise<unknown> {
  const { apiKey } = configuration();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new SumupRequestError("La petición a SumUp ha agotado el tiempo de espera.", true));
    }, TIMEOUT_MS);
  });
  const operation = async () => {
    let response: Response;
    try {
      response = await fetch(`${API}${path}`, {
        ...init,
        redirect: "error",
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
          ...(init.body ? { "Content-Type": "application/json" } : {}),
        },
      });
    } catch {
      throw new SumupRequestError("No se pudo confirmar la respuesta de SumUp.", true);
    }
    if (!response.ok) {
      throw new SumupRequestError(
        `SumUp respondió HTTP ${response.status}.`,
        response.status === 409 || response.status === 408 || response.status === 429 || response.status >= 500,
      );
    }
    try {
      return await response.json() as unknown;
    } catch {
      throw new SumupRequestError("SumUp devolvió una respuesta no válida.", true);
    }
  };
  try {
    return await Promise.race([operation(), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function getSumupMerchant(): Promise<{ merchantCode: string; sandbox: boolean }> {
  const { merchantCode } = configuration();
  const payload = record(await request(`/v1/merchants/${encodeURIComponent(merchantCode)}`));
  if (payload.merchant_code !== merchantCode) {
    throw new Error("El comercio devuelto por SumUp no coincide con SUMUP_MERCHANT_CODE. Usa el código y la clave API de la misma cuenta.");
  }
  const environment = process.env.SUMUP_ENVIRONMENT?.trim().toLowerCase();
  if (environment && !["production", "sandbox"].includes(environment)) {
    throw new Error("SUMUP_ENVIRONMENT debe ser production o sandbox.");
  }
  // sandbox es opcional en el contrato oficial. Su ausencia no demuestra que sea false.
  // Solo una elección explícita de producción permite continuar sin ese dato.
  if (payload.sandbox === undefined) {
    if (environment === "production") return { merchantCode, sandbox: false };
    throw new Error("SumUp no indica el entorno del comercio. Para una cuenta real, configura SUMUP_ENVIRONMENT=production; usa su código y clave API reales.");
  }
  if (typeof payload.sandbox !== "boolean") {
    throw new Error("SumUp devolvió una condición sandbox no válida; no se puede verificar el entorno.");
  }
  if (environment === "production" && payload.sandbox) {
    throw new Error("SumUp confirma que esta cuenta es de pruebas. Para pagos reales cambia SUMUP_API_KEY y SUMUP_MERCHANT_CODE por los de la cuenta real.");
  }
  if (environment === "sandbox" && !payload.sandbox) {
    throw new Error("SumUp confirma que esta cuenta es real, pero SUMUP_ENVIRONMENT está configurado como sandbox.");
  }
  return { merchantCode, sandbox: payload.sandbox };
}

export async function getSumupCheckout(id: string): Promise<SumupCheckout> {
  if (!nonempty(id)) throw new Error("Identificador de checkout no válido.");
  const { merchantCode } = configuration();
  const checkout = normalizeCheckout(await request(`/v0.1/checkouts/${encodeURIComponent(id)}`));
  if (checkout.id !== id || checkout.merchant_code !== merchantCode) throw new Error(INVALID_RESPONSE);
  return checkout;
}

export async function findSumupCheckout(reference: string): Promise<SumupCheckout | null> {
  if (!nonempty(reference) || reference.length > 64) throw new Error("Referencia de checkout no válida.");
  const { merchantCode } = configuration();
  const payload = await request(`/v0.1/checkouts?${new URLSearchParams({ checkout_reference: reference })}`);
  if (!Array.isArray(payload)) throw new Error(INVALID_RESPONSE);
  const matches = payload.filter(value => record(value).checkout_reference === reference);
  if (matches.length > 1) throw new Error("SumUp devolvió varios checkouts para la misma referencia. Requiere revisión.");
  if (!matches.length) return null;
  const checkout = normalizeCheckout(matches[0]);
  if (checkout.merchant_code !== merchantCode) throw new Error(INVALID_RESPONSE);
  return checkout;
}

export async function createSumupCheckout(input: {
  reference: string;
  amountCents: number;
  returnUrl: string;
  redirectUrl: string;
  description: string;
}): Promise<SumupCheckout> {
  const { merchantCode } = configuration();
  if (!nonempty(input.reference) || input.reference !== input.reference.trim() || input.reference.length > 64 ||
      !Number.isSafeInteger(input.amountCents) || input.amountCents <= 0 ||
      !validAppUrl(input.returnUrl) || !validAppUrl(input.redirectUrl) || !nonempty(input.description)) {
    throw new Error("Los datos para crear el checkout SumUp no son válidos.");
  }
  const validate = (checkout: SumupCheckout) => {
    if (checkout.checkout_reference !== input.reference || checkout.merchant_code !== merchantCode ||
        checkout.currency !== "EUR" || cents(checkout.amount) !== input.amountCents ||
        (checkout.status === "PENDING" && !checkout.hosted_checkout_url)) {
      throw new Error(INVALID_RESPONSE);
    }
    return checkout;
  };
  try {
    return validate(normalizeCheckout(await request("/v0.1/checkouts", {
      method: "POST",
      body: JSON.stringify({
        checkout_reference: input.reference,
        amount: input.amountCents / 100,
        currency: "EUR",
        merchant_code: merchantCode,
        description: input.description,
        return_url: input.returnUrl,
        redirect_url: input.redirectUrl,
        hosted_checkout: { enabled: true },
        valid_until: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      }),
    })));
  } catch (error) {
    // Even malformed 2xx responses may have created a checkout. Recover by GET only.
    if (error instanceof SumupRequestError && !error.uncertain) throw error;
    try {
      const recovered = await findSumupCheckout(input.reference);
      if (recovered) return validate(recovered);
    } catch {
      // Only a fixed, safe message leaves this boundary; never provider payloads or secrets.
    }
    throw new Error("No se pudo recuperar el checkout SumUp por su referencia. No se ha repetido la creación; requiere revisión.");
  }
}

/** Call only with an authoritative API response, never a redirect/webhook payload. Invalid data fails closed. */
export function verifySumupCheckout(checkout: SumupCheckout, expected: {
  id: string;
  reference: string;
  amountCents: number;
  merchantCode: string;
}): { paid: boolean; transactionCode: string | null; transactionId: string | null } {
  const unpaid = { paid: false, transactionCode: null, transactionId: null };
  if (!checkout || !nonempty(expected.id) || !nonempty(expected.reference) || !nonempty(expected.merchantCode) ||
      !Number.isSafeInteger(expected.amountCents) || expected.amountCents <= 0 ||
      checkout.id !== expected.id || checkout.checkout_reference !== expected.reference ||
      checkout.merchant_code !== expected.merchantCode || checkout.currency !== "EUR" ||
      cents(checkout.amount) !== expected.amountCents || checkout.status !== "PAID" ||
      !Array.isArray(checkout.transactions) ||
      checkout.transactions.some(transaction => !transaction || /REFUND/i.test(transaction.status || ""))) return unpaid;
  const successful = checkout.transactions.filter(transaction => transaction.status === "SUCCESSFUL");
  if (successful.length !== 1) return unpaid;
  const transaction = successful[0];
  if (!nonempty(transaction.id) || !nonempty(transaction.transaction_code) ||
      transaction.currency !== "EUR" || cents(transaction.amount) !== expected.amountCents ||
      (transaction.merchant_code !== undefined && transaction.merchant_code !== expected.merchantCode)) return unpaid;
  return { paid: true, transactionCode: transaction.transaction_code, transactionId: transaction.id };
}
