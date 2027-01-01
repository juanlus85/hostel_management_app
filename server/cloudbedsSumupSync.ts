import {
  fetchCloudbedsPaymentMethods,
  extractCloudbedsReservationSnapshot,
  recordCloudbedsReservationPayment,
  type CloudbedsPaymentMethod,
} from "./cloudbedsReservationActions";
import { summarizeCloudbedsReservationTransactions, type CloudbedsTransaction } from "./cloudbedsTransactions";

type SyncInput = {
  apiKey: string;
  propertyId: string;
  reservationId: string;
  amountCents: number;
  transactionCode: string;
  sandbox: boolean;
  allowTestCloudbeds: boolean;
  mayPost: boolean;
};
type SyncResult = {
  state: "synced" | "pending" | "review" | "test_skipped";
  note: string | null;
  amountPending: string | null;
};
type ApiRecord = Record<string, unknown>;
const TIMEOUT_MS = 12_000;
const MAX_PAGES = 50;

function asRecord(value: unknown): ApiRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Respuesta Cloudbeds no válida.");
  return value as ApiRecord;
}

async function withDeadline<T>(operation: () => Promise<T>, onTimeout?: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout?.();
      reject(new Error("Tiempo de espera agotado."));
    }, TIMEOUT_MS);
  });
  try {
    return await Promise.race([Promise.resolve().then(operation), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * fetchCloudbedsReservationPayments returns a summary, not raw description/notes, and caps pages
 * without asserting completion. Read the same reservation-scoped Accounting API here instead,
 * retaining reference evidence and failing closed on incomplete/repeated pagination. Existing
 * transaction classification is reused below; pending transactions are not posted PAYMENTs.
 */
async function fetchPostedTransactions(input: SyncInput): Promise<CloudbedsTransaction[]> {
  const records: CloudbedsTransaction[] = [];
  let pageToken: string | undefined;
  const seenTokens = new Set<string>();
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const controller = new AbortController();
    const payload = await withDeadline(async () => {
      const response = await fetch("https://api.cloudbeds.com/accounting/v1.0/transactions", {
        method: "POST",
        redirect: "error",
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${input.apiKey}`,
          "X-Property-ID": input.propertyId,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          filters: { and: [
            { field: "source_identifier", operator: "equals", value: input.reservationId },
            { field: "source_kind", operator: "equals", value: "RESERVATION" },
          ] },
          pageToken,
          limit: 1100,
          sort: [{ field: "service_date", direction: "asc" }],
        }),
      });
      if (!response.ok) throw new Error("No se pudo consultar Accounting API.");
      const value = asRecord(await response.json());
      if (value.success === false || (value.errors !== undefined && value.errors !== null &&
          !(Array.isArray(value.errors) && value.errors.length === 0))) throw new Error("Consulta Accounting API no válida.");
      return value;
    }, () => controller.abort());
    const rows = payload.transactions ?? payload.content;
    if (!Array.isArray(rows)) throw new Error("Faltan los movimientos oficiales de Cloudbeds.");
    records.push(...rows.map(value => asRecord(value) as CloudbedsTransaction));
    const pagination = payload.pagination == null ? {} : asRecord(payload.pagination);
    const token = payload.nextPageToken ?? payload.next_page_token ?? pagination.nextPageToken ?? pagination.next_page_token;
    if (token === undefined || token === null || token === "") return records;
    if (typeof token !== "string" || seenTokens.has(token)) throw new Error("Paginación Cloudbeds no válida.");
    seenTokens.add(token);
    pageToken = token;
  }
  throw new Error("La lectura de movimientos de Cloudbeds no está completa.");
}

function exactCents(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const match = /^(-?)(\d+)(?:[.,](\d{1,2}))?$/.exec(String(value).trim());
  if (!match) return null;
  const result = (Number(match[2]) * 100 + Number((match[3] || "").padEnd(2, "0"))) * (match[1] ? -1 : 1);
  return Number.isSafeInteger(result) ? result : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : typeof value === "number" ? String(value) : null;
}

function referenceMatches(value: unknown, reference: string): boolean {
  if (typeof value !== "string") return false;
  const escaped = reference.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Match a whole reference, never SUMUP:ABC as a prefix of SUMUP:ABC-other.
  return new RegExp(`(?:^|[\\s,;()\\[\\]{}])${escaped}(?=$|[\\s,;()\\[\\]{}])`).test(value);
}

function inspectExisting(records: CloudbedsTransaction[], input: SyncInput): "found" | "missing" | "ambiguous" {
  const reference = `SUMUP:${input.transactionCode}`;
  const matching = records.filter(transaction =>
    referenceMatches(transaction.description, reference) || referenceMatches(transaction.notes, reference));
  if (!matching.length) return "missing";
  const unique = new Map<string, CloudbedsTransaction>();
  for (const transaction of matching) {
    const id = text(transaction.id);
    if (!id) return "ambiguous";
    const previous = unique.get(id);
    if (previous && JSON.stringify(previous) !== JSON.stringify(transaction)) return "ambiguous";
    unique.set(id, transaction);
  }
  if (unique.size !== 1) return "ambiguous";
  const transaction = Array.from(unique.values())[0];
  const raw = transaction as ApiRecord;
  const reservationId = text(transaction.sourceIdentifier ?? transaction.source_identifier);
  const sourceKind = text(transaction.sourceKind ?? transaction.source_kind);
  const category = text(transaction.transactionCategory ?? transaction.transaction_category ?? transaction.category)?.toUpperCase();
  const code = text(transaction.internalCode ?? transaction.internalTransactionCode ?? transaction.internal_code)?.toUpperCase() || "";
  const status = text(raw.status ?? raw.transactionStatus ?? raw.transaction_status)?.toUpperCase() || "";
  // Accounting API stores received payments as negatives; positives are refunds, never payments.
  const isPayment = category ? category === "PAYMENT" : /^9\d{3}A?$/.test(code);
  if (reservationId !== input.reservationId || (sourceKind !== null && sourceKind !== "RESERVATION") ||
      !isPayment || /REFUND|VOID|CANCEL|FAIL|PENDING|REVERSED/.test(status) || /V$/.test(code) ||
      exactCents(transaction.amount) !== -input.amountCents ||
      (transaction.currency !== undefined && transaction.currency !== "EUR") ||
      summarizeCloudbedsReservationTransactions([transaction]).movements[0]?.kind !== "payment") return "ambiguous";
  return "found";
}

function selectPaymentMethod(methods: CloudbedsPaymentMethod[]): CloudbedsPaymentMethod | null {
  const configured = process.env.CLOUDBEDS_SUMUP_PAYMENT_METHOD?.trim();
  // Even an explicit setting cannot silently substitute a generic credit-card/cash method.
  const generic = /^(?:credit[\s_-]?card|card|cash|debit[\s_-]?card|bank[\s_-]?transfer|other)$/i;
  const matches = configured
    ? methods.filter(method => method.value === configured)
    : methods.filter(method => /\bsum[\s_-]?up\b/i.test(method.label) || /^sum[\s_-]?up$/i.test(method.value));
  return matches.length === 1 && !generic.test(matches[0].value) && !generic.test(matches[0].label) ? matches[0] : null;
}

async function fetchOfficialSnapshot(input: SyncInput) {
  // The existing fetch helper converts an absent balance to 0.00. Reuse its extractor
  // only after checking raw provenance so an unavailable official balance stays null.
  const url = new URL("https://api.cloudbeds.com/api/v1.3/getReservation");
  url.searchParams.set("propertyID", input.propertyId);
  url.searchParams.set("reservationID", input.reservationId);
  const controller = new AbortController();
  const payload = await withDeadline(async () => {
    const response = await fetch(url, {
      redirect: "error",
      signal: controller.signal,
      headers: { "x-api-key": input.apiKey, Accept: "application/json" },
    });
    if (!response.ok) throw new Error("No se pudo consultar el saldo oficial.");
    const value = asRecord(await response.json());
    if (value.success === false) throw new Error("No se pudo consultar el saldo oficial.");
    return value;
  }, () => controller.abort());
  let reservation = payload;
  for (let depth = 0; depth < 4; depth += 1) {
    let nested: ApiRecord | null = null;
    for (const key of ["reservation", "data", "result", "reservationDetails", "reservation_details"]) {
      const candidate = Array.isArray(reservation[key]) ? reservation[key][0] : reservation[key];
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate) && Object.keys(candidate).length) {
        nested = candidate as ApiRecord;
        break;
      }
    }
    if (!nested) break;
    reservation = nested;
  }
  const balance = reservation.balance ?? reservation.amountPending ?? reservation.amount_pending ?? reservation.balanceDue ?? reservation.balance_due;
  const snapshot = extractCloudbedsReservationSnapshot(payload);
  return { ...snapshot, amountPending: exactCents(balance) === null ? null : snapshot.amountPending };
}

async function syncedResult(input: SyncInput): Promise<SyncResult> {
  try {
    const snapshot = await fetchOfficialSnapshot(input);
    return {
      state: "synced",
      note: snapshot.amountPending === null ? "El pago está registrado; Cloudbeds no facilitó el saldo oficial actualizado." : null,
      amountPending: snapshot.amountPending,
    };
  } catch {
    return {
      state: "synced",
      note: "El pago está registrado; no se pudo actualizar el saldo oficial de Cloudbeds.",
      amountPending: null,
    };
  }
}

/** The caller owns the durable claim/lock. mayPost=false is reconciliation-only after an uncertain POST. */
export async function reconcileCloudbedsSumup(input: {
  apiKey: string;
  propertyId: string;
  reservationId: string;
  amountCents: number;
  transactionCode: string;
  sandbox: boolean;
  allowTestCloudbeds: boolean;
  mayPost: boolean;
}): Promise<{ state: "synced" | "pending" | "review" | "test_skipped"; note: string | null; amountPending: string | null }> {
  if (input.sandbox && !input.allowTestCloudbeds) {
    return { state: "test_skipped", note: "Pago sandbox: no se ha autorizado su registro en una reserva ficticia de Cloudbeds.", amountPending: null };
  }
  const beforePostState = input.mayPost ? "pending" as const : "review" as const;
  if (!input.apiKey?.trim() || /[\r\n]/.test(input.apiKey) || !input.propertyId?.trim() || !input.reservationId?.trim() ||
      !Number.isSafeInteger(input.amountCents) || input.amountCents <= 0 || !/^[A-Za-z0-9_-]{1,128}$/.test(input.transactionCode)) {
    return { state: beforePostState, note: "Faltan datos válidos para conciliar el pago SumUp con Cloudbeds.", amountPending: null };
  }
  let existing: ReturnType<typeof inspectExisting>;
  try {
    existing = inspectExisting(await fetchPostedTransactions(input), input);
  } catch {
    return { state: beforePostState, note: "No se pudo leer el folio completo de Cloudbeds. No se ha enviado ningún pago.", amountPending: null };
  }
  if (existing === "found") return syncedResult(input);
  if (existing === "ambiguous") {
    return { state: "review", note: "La referencia SumUp figura en movimientos incompatibles o duplicados. Revisa el folio; no se ha enviado otro pago.", amountPending: null };
  }
  if (!input.mayPost) {
    return { state: "review", note: "No se ha encontrado el pago en Cloudbeds tras un envío previo incierto. Requiere revisión; no se ha repetido el envío.", amountPending: null };
  }
  let method: CloudbedsPaymentMethod | null;
  try {
    method = selectPaymentMethod(await withDeadline(() => fetchCloudbedsPaymentMethods(input.apiKey, input.propertyId)));
  } catch {
    return { state: "pending", note: "No se pudo consultar el catálogo de métodos de pago de Cloudbeds. No se ha enviado ningún pago.", amountPending: null };
  }
  if (!method) {
    return { state: "pending", note: "Configura un método SumUp único del catálogo de Cloudbeds o CLOUDBEDS_SUMUP_PAYMENT_METHOD válido. No se usará un método genérico.", amountPending: null };
  }
  try {
    // The existing helper does not accept AbortSignal. A deadline therefore means UNKNOWN,
    // not cancellation: its eventual response must never authorize another automatic POST.
    const posted = await withDeadline(() => recordCloudbedsReservationPayment({
      apiKey: input.apiKey,
      propertyId: input.propertyId,
      reservationId: input.reservationId,
      type: method.value,
      amount: input.amountCents / 100,
      description: `SUMUP:${input.transactionCode}`,
      isDeposit: false,
    }));
    if (asRecord(posted).success !== true) throw new Error("Cloudbeds no confirmó el registro del pago.");
  } catch {
    return { state: "review", note: "El resultado del envío del pago a Cloudbeds es incierto. Revisa los movimientos antes de cualquier nuevo envío; no se ha repetido el POST.", amountPending: null };
  }
  return syncedResult(input);
}
