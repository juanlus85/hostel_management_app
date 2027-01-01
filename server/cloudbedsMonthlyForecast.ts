import { createHash } from "node:crypto";
import { madridDateParts } from "../shared/provisionalExternalCash";

export type CloudbedsMonthlyForecast = {
  asOfDate: string;
  month: string;
  total: number;
  updatedAt: string;
};

type CacheEntry = { value: CloudbedsMonthlyForecast; cachedAt: number };

const ENDPOINT = "https://api.cloudbeds.com/datainsights/v1.1/classic_reports/daily_financial_report/on_the_books_forecast";
const CACHE_TTL_MS = 2 * 60 * 1000;
const MAX_CACHE_ENTRIES = 100;
const MAX_IN_FLIGHT_ENTRIES = 1000;

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<CloudbedsMonthlyForecast>>();

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function keyFor(apiKey: string, propertyId: string, asOfDate: string) {
  const digest = createHash("sha256").update(apiKey).digest("hex");
  return `${digest}:${propertyId}:${asOfDate}`;
}

function isSafeCents(value: number) {
  const cents = Math.round(value * 100);
  return Number.isFinite(value) && Number.isSafeInteger(cents)
    && Math.abs(value * 100 - cents) < 0.000001;
}

export function parseCloudbedsMonthlyForecast(
  payload: unknown,
  asOfDate: string,
  fetchedAt: Date = new Date(),
): CloudbedsMonthlyForecast {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOfDate)) {
    throw new Error("La fecha de referencia de Cloudbeds no es válida.");
  }
  if (!(fetchedAt instanceof Date) || !Number.isFinite(fetchedAt.getTime())) {
    throw new Error("La fecha de lectura de Cloudbeds no es válida.");
  }
  const root = record(payload);
  if (!root || root.date !== asOfDate) {
    throw new Error("Cloudbeds devolvió una fecha distinta de la solicitada.");
  }
  const result = record(root.result);
  if (!result) throw new Error("Cloudbeds devolvió un resultado mensual inválido.");
  const total = result.room_revenue;
  if (typeof total !== "number" || !isSafeCents(total)) {
    throw new Error("Cloudbeds devolvió un room_revenue ausente o inválido.");
  }
  return {
    asOfDate,
    month: asOfDate.slice(0, 7),
    total: Math.round(total * 100) / 100,
    updatedAt: fetchedAt.toISOString(),
  };
}

function pruneCache(now: number) {
  for (const key of Array.from(cache.keys())) {
    const entry = cache.get(key);
    if (!entry) continue;
    if (now - entry.cachedAt >= CACHE_TTL_MS) cache.delete(key);
  }
  while (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value as string | undefined;
    if (!oldest) break;
    cache.delete(oldest);
  }
}

async function requestForecast(apiKey: string, propertyId: string, asOfDate: string) {
  const url = new URL(ENDPOINT);
  url.searchParams.set("date", asOfDate);
  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        "X-API-KEY": apiKey,
        "X-PROPERTY-ID": propertyId,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(12_000),
    });
  } catch (error) {
    if (error instanceof DOMException && ["AbortError", "TimeoutError"].includes(error.name)) {
      throw new Error("Cloudbeds agotó el tiempo de espera (12 s).");
    }
    throw new Error("No se pudo consultar la previsión mensual de Cloudbeds.");
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new Error(`Cloudbeds rechazó el acceso a la previsión mensual (HTTP ${response.status}). Revisa la API key, el Property ID y el permiso del informe financiero.`);
    }
    throw new Error(`Cloudbeds respondió HTTP ${response.status} al consultar la previsión mensual.`);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error("Cloudbeds devolvió una respuesta no JSON para la previsión mensual.");
  }
  return parseCloudbedsMonthlyForecast(payload, asOfDate, new Date());
}

export async function fetchCloudbedsMonthlyForecast(
  apiKey: string,
  propertyId: string,
  now: Date = new Date(),
): Promise<CloudbedsMonthlyForecast> {
  const asOfDate = madridDateParts(now).date;
  const key = keyFor(apiKey, propertyId, asOfDate);
  const current = cache.get(key);
  const timestamp = Date.now();
  if (current && timestamp - current.cachedAt < CACHE_TTL_MS) return current.value;
  if (current) cache.delete(key);

  const existing = inFlight.get(key);
  if (existing) return existing;
  if (inFlight.size >= MAX_IN_FLIGHT_ENTRIES) {
    throw new Error("Demasiadas consultas de previsión mensual de Cloudbeds en curso.");
  }

  const request = requestForecast(apiKey, propertyId, asOfDate)
    .then(value => {
      pruneCache(Date.now());
      cache.set(key, { value, cachedAt: Date.now() });
      return value;
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, request);
  return request;
}
