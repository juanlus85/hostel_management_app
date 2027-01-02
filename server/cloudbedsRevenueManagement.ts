import { createHash } from "node:crypto";
import {
  buildRevenueReport,
  isRevenueDate,
  revenueMetrics,
  validateRevenueInput,
  type RevenueBreakdownRow,
  type RevenueDailyRow,
  type RevenueInput,
  type RevenueReport,
} from "../shared/revenueManagement";
import { madridDateParts } from "../shared/provisionalExternalCash";

const BASE = "https://api.cloudbeds.com/datainsights/v1.1";
const TTL = 120_000;
const TIMEOUT = 12_000;
const MAX_CACHE = 100;
const MAX_PENDING = 100;
const MAX_HTTP = 4;
const MAX_QUEUE = 64;
const RUN_LIMIT = 12_000;
const cache = new Map<string, { at: number; report: RevenueReport }>();
const pending = new Map<string, Promise<RevenueReport>>();
let active = 0;
const queue: Array<() => void> = [];

type ObjectValue = Record<string, unknown>;
type YearRange = { year: string; fromDate: string; toDate: string };
type Cdf = { column: string; name: string; kind: string; type: "default" };
type Metadata = { id: number; fields: Map<string, Cdf> };
type BreakdownKind = "roomType" | "room";
const normalize = (value: string) =>
  value
    .normalize("NFKC")
    .trim()
    .replace(/[\s_-]+/g, "")
    .toLowerCase();
const object = (value: unknown): ObjectValue | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as ObjectValue)
    : null;
const own = (value: ObjectValue, key: string) =>
  Object.prototype.hasOwnProperty.call(value, key);

function finite(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new Error(`Cloudbeds devolvió ${label} ausente o no numérico.`);
  return value;
}
function nights(value: unknown, label: string): number {
  const number = finite(value, label);
  if (!Number.isSafeInteger(number) || number < 0)
    throw new Error(`Cloudbeds devolvió ${label} no válido.`);
  return number;
}
function money(value: unknown): number {
  const number = finite(value, "ingresos de alojamiento");
  const cents = Math.round(number * 100);
  if (
    !Number.isSafeInteger(cents) ||
    Math.abs(number * 100 - cents) > 0.000001
  ) {
    throw new Error(
      "Cloudbeds devolvió ingresos de alojamiento sin precisión válida de céntimos."
    );
  }
  return cents / 100;
}
function idNumber(value: unknown): number {
  if (
    (typeof value !== "number" && typeof value !== "string") ||
    !/^\d+$/.test(String(value))
  ) {
    throw new Error("Cloudbeds requiere un identificador numérico válido.");
  }
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new Error("Cloudbeds requiere un identificador numérico válido.");
  return id;
}

/** CompareYearsReportArg only accepts years 1970–2199. No historical/future cutoff is imposed. */
export function validateCloudbedsRevenueInput(
  input: RevenueInput
): RevenueInput {
  validateRevenueInput(input);
  if (
    ![input.fromDate, input.toDate].every(date =>
      /^(19[7-9]\d|20\d{2}|21\d{2})-/.test(date)
    )
  ) {
    throw new Error("Cloudbeds admite años entre 1970 y 2199.");
  }
  return input;
}
function yearRanges(input: RevenueInput): YearRange[] {
  const result: YearRange[] = [];
  for (
    let year = Number(input.fromDate.slice(0, 4));
    year <= Number(input.toDate.slice(0, 4));
    year++
  ) {
    const text = String(year);
    result.push({
      year: text,
      fromDate:
        input.fromDate > `${text}-01-01` ? input.fromDate : `${text}-01-01`,
      toDate: input.toDate < `${text}-12-31` ? input.toDate : `${text}-12-31`,
    });
  }
  return result;
}
function cloudbedsRevenueDate(value: unknown, year: string): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  const monthDay = /^(\d{2})-(\d{2})$/.exec(text);
  if (monthDay) {
    const date = `${year}-${monthDay[1]}-${monthDay[2]}`;
    return isRevenueDate(date) ? date : null;
  }
  // This field labels a stay day, not an instant: never shift it through UTC.
  const iso = /^(\d{4}-\d{2}-\d{2})(?:[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/.exec(text);
  return iso && isRevenueDate(iso[1]) ? iso[1] : null;
}
function parseDaily(payload: unknown, range: YearRange): RevenueDailyRow[] {
  const root = object(payload);
  if (
    !root ||
    root.year !== Number(range.year) ||
    !Array.isArray(root.results) ||
    root.results.length > 366
  ) {
    throw new Error(
      "Cloudbeds devolvió un informe diario inválido o un año distinto del solicitado."
    );
  }
  const dates = new Set<string>();
  return root.results.map(value => {
    const row = object(value);
    const date = cloudbedsRevenueDate(row?.date, range.year);
    if (
      !row ||
      !date ||
      date < range.fromDate ||
      date > range.toDate ||
      date.slice(0, 4) !== range.year
    ) {
      const received = typeof row?.date === "string"
        ? JSON.stringify(row.date.slice(0, 80))
        : "ausente o no textual";
      throw new Error(
        `Cloudbeds devolvió una fecha inválida o fuera del periodo solicitado: ${received}. Periodo: ${range.fromDate} – ${range.toDate}.`
      );
    }
    if (dates.has(date))
      throw new Error("Cloudbeds devolvió días duplicados.");
    dates.add(date);
    if (finite(row.occupancy, "ocupación oficial") < 0)
      throw new Error("Cloudbeds devolvió ocupación no válida.");
    return {
      date,
      roomRevenue: money(row.revenue),
      roomsSold: nights(row.accommodations_booked, "noches vendidas"),
      // Never derive capacity from the rounded official occupancy percentage.
      roomsAvailable: own(row, "capacity")
        ? nights(row.capacity, "capacidad")
        : null,
    };
  });
}
function safeSums(
  rows: Array<{
    roomRevenue: number | null;
    roomsSold: number | null;
    roomsAvailable: number | null;
  }>
) {
  for (const key of ["roomRevenue", "roomsSold", "roomsAvailable"] as const) {
    let sum = 0;
    for (const row of rows) {
      sum +=
        key === "roomRevenue"
          ? Math.round((row[key] ?? 0) * 100)
          : (row[key] ?? 0);
      if (!Number.isSafeInteger(sum))
        throw new Error(
          "Cloudbeds devolvió agregados fuera de la precisión numérica segura."
        );
    }
  }
}
async function acquire(): Promise<void> {
  if (active < MAX_HTTP) {
    active++;
    return;
  }
  if (queue.length >= MAX_QUEUE)
    throw new Error("Demasiadas consultas de Cloudbeds en curso.");
  await new Promise<void>(resolve => queue.push(resolve));
}
function release() {
  const next = queue.shift();
  if (next) next();
  else active--;
}
async function request(
  apiKey: string,
  propertyId: string,
  path: string,
  body?: unknown,
  api: "insights" | "pms" = "insights"
): Promise<unknown> {
  await acquire();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("Cloudbeds agotó el tiempo de espera (12 s)."));
    }, TIMEOUT);
  });
  try {
    return await Promise.race([
      timeout,
      (async () => {
        let response: Response;
        try {
          const base =
            api === "pms" ? "https://api.cloudbeds.com/api/v1.3" : BASE;
          response = await fetch(`${base}${path}`, {
            method: body === undefined ? "GET" : "POST",
            headers: {
              "X-API-KEY": apiKey,
              "X-PROPERTY-ID": propertyId,
              Accept: "application/json",
              ...(body === undefined
                ? {}
                : { "Content-Type": "application/json" }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            signal: controller.signal,
          });
        } catch {
          throw new Error(
            controller.signal.aborted
              ? "Cloudbeds agotó el tiempo de espera (12 s)."
              : "No se pudo conectar con Cloudbeds."
          );
        }
        if (!response.ok) {
          throw new Error(
            response.status === 401 || response.status === 403
              ? `Cloudbeds rechazó el acceso (HTTP ${response.status}). Revisa las credenciales y los permisos del informe.`
              : `Cloudbeds respondió HTTP ${response.status}.`
          );
        }
        try {
          return await response.json();
        } catch {
          throw new Error("Cloudbeds devolvió una respuesta no JSON.");
        }
      })(),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    release();
  }
}

// Names are used only for discovery; always send the exact API values back.
function roomTypeName(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/([a-z])(\d)/g, "$1 $2")
    .replace(/(\d)([a-z])/g, "$1 $2")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
function isSharedRoom42(name: string): boolean {
  if (/\b(?:private|privad[ao]s?)\b/.test(name)) return false;
  const shared =
    /\b(?:dorm|dormitory|dormitories)\b/.test(name) ||
    /\b(?:habitacion|habitaciones|dormitorios?) compartid[ao]s?\b/.test(name) ||
    /^compartida\b/.test(name) ||
    /\bshared (?:room|accommodation)\b/.test(name);
  if (!shared) return false;
  const beds = Array.from(
    name.matchAll(
      /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|una?|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez) (?:beds?|camas?)\b/g
    )
  );
  // A different explicit dorm size is not room 42, even if 42 occurs elsewhere.
  if (beds.some(match => !["3", "three", "tres"].includes(match[1])))
    return false;
  return beds.length > 0 || /\b42\b/.test(name);
}

type CatalogRoomType = { id: string; aliases: string[]; shared: boolean };

async function officialRoomTypeCatalog(
  apiKey: string,
  propertyId: string
): Promise<CatalogRoomType[]> {
  const result: CatalogRoomType[] = [];
  const seen = new Set<string>();
  let total: number | undefined;
  const invalid = () =>
    new Error(
      "Cloudbeds devolvió un catálogo de tipos incompleto o no válido."
    );
  // No dates: include sold-out types, not just today's available inventory.
  for (let page = 1; page <= 10; page++) {
    const params = new URLSearchParams({
      propertyIDs: propertyId,
      pageNumber: String(page),
      pageSize: "100",
    });
    const payload = object(
      await request(
        apiKey,
        propertyId,
        `/getRoomTypes?${params}`,
        undefined,
        "pms"
      )
    );
    if (
      payload?.success !== true ||
      !Array.isArray(payload.data) ||
      payload.data.length > 100
    )
      throw invalid();
    if (
      payload.count !== undefined &&
      (!Number.isSafeInteger(payload.count) ||
        payload.count !== payload.data.length)
    )
      throw invalid();
    if (payload.total !== undefined) {
      if (
        typeof payload.total !== "number" ||
        !Number.isSafeInteger(payload.total) ||
        payload.total < 0 ||
        (total !== undefined && total !== payload.total)
      )
        throw invalid();
      total = payload.total;
    }
    for (const value of payload.data) {
      const row = object(value);
      if (
        !row ||
        typeof row.roomTypeID !== "string" ||
        !row.roomTypeID.trim() ||
        typeof row.roomTypeName !== "string" ||
        !roomTypeName(row.roomTypeName)
      )
        throw invalid();
      if (row.propertyID !== undefined && row.propertyID !== propertyId)
        throw invalid();
      if (
        row.isPrivate !== undefined &&
        row.isPrivate !== null &&
        typeof row.isPrivate !== "boolean"
      )
        throw invalid();
      if (
        row.roomTypeUnitDormBeds !== undefined &&
        row.roomTypeUnitDormBeds !== null &&
        (typeof row.roomTypeUnitDormBeds !== "number" ||
          !Number.isSafeInteger(row.roomTypeUnitDormBeds) ||
          row.roomTypeUnitDormBeds < 0)
      )
        throw invalid();
      const id = row.roomTypeID.trim();
      if (seen.has(id)) throw invalid();
      seen.add(id);
      const aliases = [id, row.roomTypeName];
      for (const key of ["roomTypeNameShort", "roomTypeNamePrev"]) {
        const alias = row[key];
        if (alias === undefined || alias === null || alias === "") continue;
        if (typeof alias !== "string") throw invalid();
        if (roomTypeName(alias)) aliases.push(alias);
      }
      const normalized = Array.from(new Set(aliases.map(roomTypeName)));
      const beds = row.roomTypeUnitDormBeds;
      result.push({
        id,
        aliases: normalized,
        shared:
          row.isPrivate !== true &&
          (beds === undefined || beds === null || beds === 3) &&
          (normalized.some(isSharedRoom42) ||
            (row.isPrivate === false && beds === 3)),
      });
    }
    if (total !== undefined) {
      if (result.length > total) throw invalid();
      if (result.length === total) return result;
      if (!payload.data.length) throw invalid();
    } else if (payload.data.length < 100) return result;
  }
  throw invalid();
}

async function catalogSharedRoomFilterIndexes(
  apiKey: string,
  propertyId: string,
  names: string[]
): Promise<number[]> {
  const catalog = await officialRoomTypeCatalog(apiKey, propertyId);
  const candidates = catalog.filter(type => type.shared);
  if (candidates.length !== 1) return [];
  const target = candidates[0];
  const owners = new Map<string, Set<string>>();
  for (const type of catalog)
    for (const alias of type.aliases) {
      const ids = owners.get(alias) ?? new Set<string>();
      ids.add(type.id);
      owners.set(alias, ids);
    }
  const indexes: number[] = [];
  for (let index = 0; index < names.length; index++) {
    const ids = owners.get(names[index]);
    if (!ids?.has(target.id)) continue;
    if (ids.size !== 1)
      throw new Error(
        "El nombre o abreviatura de la compartida coincide con otro tipo de habitación."
      );
    indexes.push(index);
  }
  return indexes;
}

async function includedRoomTypes(
  apiKey: string,
  propertyId: string
): Promise<string[]> {
  const message = "No se puede excluir la habitación compartida 42";
  let payload: unknown;
  try {
    payload = await request(
      apiKey,
      propertyId,
      "/classic_reports/production_reports/rooms_sold/filter_values/room_type"
    );
  } catch (error) {
    throw new Error(
      `${message}: ${error instanceof Error ? error.message : "no se pudieron consultar los tipos oficiales."}`
    );
  }
  const values = object(payload)?.filter_values;
  if (
    !Array.isArray(values) ||
    values.length === 0 ||
    !values.every(value => typeof value === "string" && roomTypeName(value))
  )
    throw new Error(`${message}: la lista oficial de tipos no es válida.`);
  const names = (values as string[]).map(roomTypeName);
  if (new Set(names).size !== names.length)
    throw new Error(
      `${message}: la lista oficial contiene tipos duplicados o ambiguos.`
    );
  const matches = names.flatMap((name, index) =>
    isSharedRoom42(name) ? [index] : []
  );
  let excluded = matches;
  if (matches.length !== 1) {
    const received = (values as string[])
      .slice(0, 20)
      .map(value =>
        JSON.stringify(value.replace(/[\r\n\t]/g, " ").slice(0, 100))
      )
      .join(", ");
    const detail = `Tipos recibidos del informe: ${received}${values.length > 20 ? ", …" : ""}.`;
    try {
      excluded = await catalogSharedRoomFilterIndexes(
        apiKey,
        propertyId,
        names
      );
    } catch (error) {
      throw new Error(
        `${message}: ${error instanceof Error ? error.message : "no se pudo leer el catálogo oficial."} ${detail}`
      );
    }
    // Never retain another directly identified dorm under the excluded-room label.
    if (!excluded.length || matches.some(index => !excluded.includes(index)))
      throw new Error(
        `${message}: no se identifica de forma inequívoca un único tipo compartido de tres camas o compartida 42. ${detail}`
      );
  }
  const included = (values as string[]).filter(
    (_, index) => !excluded.includes(index)
  );
  if (included.length === 0)
    throw new Error(
      `${message}: no quedan otros tipos para consultar un informe filtrado.`
    );
  return included;
}

const OFFICIAL_FIELDS = [
  "Stay Date",
  "Room ID",
  "Room Number",
  "Room Type ID",
  "Room Type",
  "Rooms Sold",
  "Rooms Available",
  "Total Room Revenue",
  "Assumed Assignment Flag",
  "Accommodation Kind",
];
async function discover(apiKey: string, propertyId: string): Promise<Metadata> {
  const datasets = await request(apiKey, propertyId, "/datasets");
  if (!Array.isArray(datasets))
    throw new Error("La lista de datasets de Cloudbeds no es válida.");
  const occupancy = datasets
    .map(object)
    .filter(
      (row): row is ObjectValue => row !== null && row.name === "Occupancy"
    );
  if (occupancy.length !== 1)
    throw new Error(
      "El dataset oficial Occupancy no está disponible de forma inequívoca."
    );
  const id = idNumber(occupancy[0].id);
  const payload = object(await request(apiKey, propertyId, `/datasets/${id}`));
  if (!payload || idNumber(payload.id) !== id || !Array.isArray(payload.cdfs))
    throw new Error("La metadata de Occupancy no es válida.");
  const fields = new Map<string, Cdf>();
  const columns = new Set<string>();
  for (const categoryValue of payload.cdfs) {
    const category = object(categoryValue);
    if (!category || !Array.isArray(category.cdfs))
      throw new Error("Las categorías CDF de Occupancy no son válidas.");
    for (const value of category.cdfs) {
      const field = object(value);
      if (!field || typeof field.name !== "string")
        throw new Error("La metadata CDF de Occupancy no es válida.");
      const official = OFFICIAL_FIELDS.find(
        name => normalize(name) === normalize(field.name as string)
      );
      if (!official) continue;
      if (
        typeof field.column !== "string" ||
        !field.column.trim() ||
        typeof field.kind !== "string" ||
        field.type !== "default" ||
        fields.has(official) ||
        columns.has(field.column)
      )
        throw new Error("Los CDF oficiales son ambiguos o no válidos.");
      fields.set(official, field as Cdf);
      columns.add(field.column);
    }
  }
  return { id, fields };
}
function required(metadata: Metadata, name: string): Cdf {
  const field = metadata.fields.get(name);
  if (!field) throw new Error(`No está disponible el CDF oficial ${name}.`);
  return field;
}
const reference = (field: Cdf) => ({
  column: field.column,
  type: "default" as const,
});

/** Match only a returned CDF identifier/name, optionally with an explicit sum decoration. */
function matches(value: unknown, field: Cdf, metric = false): boolean {
  if (typeof value === "string") {
    const candidates = [field.column, field.name];
    if (metric)
      candidates.push(
        ...[field.column, field.name].flatMap(name => [
          `${name} (sum)`,
          `sum(${name})`,
          `Sum of ${name}`,
        ])
      );
    return candidates.some(name => normalize(name) === normalize(value));
  }
  const header = object(value);
  if (!header) return false;
  if (own(header, "metric") && header.metric !== "sum") return false;
  if (
    own(header, "metrics") &&
    (!Array.isArray(header.metrics) ||
      header.metrics.length !== 1 ||
      header.metrics[0] !== "sum")
  )
    return false;
  const cdf = object(header.cdf);
  if (cdf)
    return (
      cdf.column === field.column &&
      (!own(cdf, "type") || cdf.type === "default") &&
      (!own(header, "metrics") ||
        (Array.isArray(header.metrics) &&
          header.metrics.length === 1 &&
          header.metrics[0] === "sum"))
    );
  return (
    header.column === field.column &&
    (!own(header, "metric") || header.metric === "sum")
  );
}
function metricValues(value: unknown, metrics: Cdf[]): number[] | null {
  if (Array.isArray(value)) {
    if (value.length !== metrics.length) return null;
    return value.map((entry, i) =>
      i === 0 ? money(entry) : nights(entry, metrics[i].name)
    );
  }
  const row = object(value);
  if (!row) return null;
  const keys = Object.keys(row);
  const values: unknown[] = [];
  const used = new Set<string>();
  for (const field of metrics) {
    const found = keys.filter(key => matches(key, field, true));
    if (found.length !== 1) return null;
    const key = found[0];
    used.add(key);
    const nested = object(row[key]);
    values.push(
      nested && Object.keys(nested).length === 1 && own(nested, "sum")
        ? nested.sum
        : row[key]
    );
  }
  if (used.size !== keys.length) return null;
  return values.map((entry, i) =>
    i === 0 ? money(entry) : nights(entry, metrics[i].name)
  );
}
function paginationCheck(root: ObjectValue) {
  // Run has a documented 12,000-record ceiling. aggregated_count confirms the source-row coverage,
  // not the number of returned groups. At the ceiling, completeness cannot be established.
  if (
    !Number.isSafeInteger(root.aggregated_count) ||
    (root.aggregated_count as number) < 0 ||
    (root.aggregated_count as number) >= RUN_LIMIT
  )
    throw new Error(
      "Cobertura o truncación del desglose no confirmada (límite de 12000 registros)."
    );
  for (const key of [
    "truncated",
    "is_truncated",
    "has_more",
    "hasMore",
    "next",
    "next_page",
    "nextPage",
    "next_cursor",
    "pagination",
  ]) {
    if (
      own(root, key) &&
      root[key] !== false &&
      root[key] !== null &&
      root[key] !== undefined
    ) {
      throw new Error(
        "Cloudbeds devolvió un desglose parcial o paginado; no se muestran agregados incompletos."
      );
    }
  }
}
function assignment(value: string): boolean | undefined {
  if (value === "Yes" || value === "true" || value === "1") return true;
  if (value === "No" || value === "false" || value === "0") return false;
  return undefined;
}
function parseBreakdown(
  payload: unknown,
  metrics: Cdf[],
  groups: Cdf[],
  kind: BreakdownKind,
  hasFlag: boolean
): RevenueBreakdownRow[] {
  const root = object(payload);
  if (!root) throw new Error("La respuesta de desglose no es válida.");
  paginationCheck(root);
  if (
    root.type !== "Summary" ||
    !Array.isArray(root.headers) ||
    root.headers.length !== metrics.length ||
    !root.headers.every((header, i) => matches(header, metrics[i], true)) ||
    !Array.isArray(root.group_rows) ||
    root.group_rows.length !== groups.length ||
    !root.group_rows.every((group, i) => matches(group, groups[i])) ||
    !Array.isArray(root.group_columns) ||
    root.group_columns.length !== 0 ||
    !Array.isArray(root.index) ||
    !object(root.records)
  ) {
    throw new Error(
      "La representación del desglose es ambigua; no se pueden identificar CDF e índices."
    );
  }
  const index = root.index;
  if (
    !index.every(
      item =>
        Array.isArray(item) && item.every(value => typeof value === "string")
    )
  ) {
    throw new Error("Los índices del desglose no son válidos.");
  }
  const records = root.records as ObjectValue;
  const leaves: Array<{ labels: string[]; values: number[] }> = [];
  const combinations = new Set<string>();
  const push = (labels: string[], value: unknown) => {
    const values = metricValues(value, metrics);
    if (
      !values ||
      labels.length !== groups.length ||
      labels.some(label => !label.trim())
    )
      throw new Error("Las métricas o agrupaciones del desglose son ambiguas.");
    const key = JSON.stringify(labels);
    if (combinations.has(key))
      throw new Error("Cloudbeds devolvió agrupaciones duplicadas.");
    combinations.add(key);
    leaves.push({ labels, values });
    if (leaves.length >= RUN_LIMIT)
      throw new Error("El desglose puede estar truncado (12000 registros).");
  };
  if (index.length === groups.length) {
    // Official dimension index: each entry contains distinct names for one group dimension.
    const dimensions = index as string[][];
    if (dimensions.some(list => new Set(list).size !== list.length))
      throw new Error("Cloudbeds devolvió índices duplicados.");
    const walk = (value: unknown, labels: string[]) => {
      if (labels.length === groups.length) {
        push(labels, value);
        return;
      }
      const branch = object(value);
      if (!branch)
        throw new Error(
          "Las agrupaciones anidadas del desglose no son válidas."
        );
      if (labels.length > 0 && Object.keys(branch).length === 0)
        throw new Error(
          "El desglose contiene una agrupación sin métricas; su cobertura no está confirmada."
        );
      for (const [label, child] of Object.entries(branch)) {
        if (!dimensions[labels.length].includes(label))
          throw new Error("Una agrupación no corresponde al índice oficial.");
        walk(child, [...labels, label]);
      }
    };
    // JSON tuple keys are unambiguous too; never guess separators such as commas or pipes.
    const keys = Object.keys(records);
    const tupleKeys = keys.length > 0 && keys.every(key => key.startsWith("["));
    if (tupleKeys) {
      for (const [key, value] of Object.entries(records)) {
        let tuple: unknown;
        try {
          tuple = JSON.parse(key);
        } catch {
          throw new Error(
            "La combinación de índices del desglose es inválida."
          );
        }
        if (
          !Array.isArray(tuple) ||
          tuple.length !== groups.length ||
          !tuple.every(
            (label, i) =>
              typeof label === "string" && dimensions[i].includes(label)
          )
        )
          throw new Error("La combinación de índices del desglose es ambigua.");
        push(tuple, value);
      }
    } else walk(records, []);
    if (
      dimensions.some((dimension, i) =>
        dimension.some(label => !leaves.some(leaf => leaf.labels[i] === label))
      )
    )
      throw new Error(
        "Faltan registros para algunos índices del desglose; no se muestran datos parciales."
      );
  } else {
    // Some explicit flat representations provide a tuple per row and numeric record keys.
    if (
      !(index as string[][]).every(tuple => tuple.length === groups.length) ||
      Object.keys(records).length !== index.length ||
      Object.keys(records).some(key => !/^(0|[1-9]\d*)$/.test(key))
    ) {
      throw new Error(
        "No se puede resolver de forma inequívoca la representación de los índices."
      );
    }
    (index as string[][]).forEach((labels, i) => {
      if (!own(records, String(i)))
        throw new Error("Faltan registros del desglose.");
      push(labels, records[String(i)]);
    });
  }
  if (
    (root.aggregated_count as number) < leaves.length ||
    ((root.aggregated_count as number) > 0 && leaves.length === 0)
  ) {
    throw new Error(
      "La cobertura del desglose no corresponde a sus registros."
    );
  }
  safeSums(
    leaves.map(({ values }) => ({
      roomRevenue: values[0],
      roomsSold: values[1],
      roomsAvailable: values[2],
    }))
  );
  const rows = new Map<string, RevenueBreakdownRow>();
  for (const { labels, values } of leaves) {
    const id = labels[0],
      name = labels[1];
    const roomTypeName = kind === "room" ? labels[2] : undefined;
    const assumed = hasFlag ? assignment(labels[labels.length - 1]) : undefined;
    const previous = rows.get(id);
    if (
      previous &&
      (previous.name !== name || previous.roomTypeName !== roomTypeName)
    )
      throw new Error(
        "Una habitación o tipo tiene identificadores contradictorios."
      );
    const aggregate = revenueMetrics(
      (Math.round((previous?.roomRevenue ?? 0) * 100) +
        Math.round(values[0] * 100)) /
        100,
      (previous?.roomsSold ?? 0) + values[1],
      (previous?.roomsAvailable ?? 0) + values[2]
    );
    // Unknown is not false. For mixed groups, a single confirmed Yes is sufficient to warn.
    const status = previous
      ? previous.assumedAssignment === true || assumed === true
        ? true
        : previous.assumedAssignment === false && assumed === false
          ? false
          : undefined
      : assumed;
    rows.set(id, {
      id,
      name,
      ...(kind === "room" ? { roomTypeName } : {}),
      ...aggregate,
      ...(status === undefined ? {} : { assumedAssignment: status }),
    });
  }
  const result = Array.from(rows.values());
  safeSums(result);
  return result.sort(
    (a, b) => a.name.localeCompare(b.name, "es") || a.id.localeCompare(b.id)
  );
}
async function breakdown(
  apiKey: string,
  propertyId: string,
  input: RevenueInput,
  metadata: Metadata,
  kind: BreakdownKind,
  roomTypes?: string[]
) {
  const metrics = ["Total Room Revenue", "Rooms Sold", "Rooms Available"].map(
    name => required(metadata, name)
  );
  const groups = (
    kind === "room"
      ? ["Room ID", "Room Number", "Room Type"]
      : ["Room Type ID", "Room Type"]
  ).map(name => required(metadata, name));
  const flag = metadata.fields.get("Assumed Assignment Flag");
  if (flag) groups.push(flag);
  const stay = required(metadata, "Stay Date");
  const physical = metadata.fields.get("Accommodation Kind");
  type Rule = {
    cdf: ReturnType<typeof reference>;
    operator: string;
    value: string;
  };
  const filters: Array<Rule | { or: Rule[] }> = [
    {
      cdf: reference(stay),
      operator: "greater_than_or_equal",
      value: input.fromDate,
    },
    {
      cdf: reference(stay),
      operator: "less_than_or_equal",
      value: input.toDate,
    },
  ];
  if (physical)
    filters.push({
      cdf: reference(physical),
      operator: "equals",
      value: "Physical",
    });
  if (roomTypes) {
    const roomType = required(metadata, "Room Type");
    filters.push({
      or: roomTypes.map(value => ({
        cdf: reference(roomType),
        operator: "equals",
        value,
      })),
    });
  }
  const payload = await request(
    apiKey,
    propertyId,
    "/reports/query/data?format=raw&mode=Run",
    {
      property_ids: [idNumber(propertyId)],
      dataset_id: metadata.id,
      columns: metrics.map(field => ({
        cdf: reference(field),
        metrics: ["sum"],
      })),
      group_rows: groups.map(field => ({ cdf: reference(field) })),
      filters: { and: filters },
      settings: { details: false, totals: false, transpose: false },
    }
  );
  const rows = parseBreakdown(payload, metrics, groups, kind, Boolean(flag));
  const warnings: string[] = [];
  if (!physical)
    warnings.push(
      "Cloudbeds no facilitó Accommodation Kind para aplicar el filtro físico explícito; se usan sus métricas oficiales de inventario físico."
    );
  if (!flag || rows.some(row => row.assumedAssignment === undefined))
    warnings.push(
      "Cloudbeds no permitió confirmar las asignaciones estimadas; su ausencia no significa que no existan."
    );
  if (rows.some(row => row.assumedAssignment === true))
    warnings.push(
      "Incluye asignaciones estimadas por Cloudbeds (Assumed Assignment Flag = Yes), no necesariamente habitaciones asignadas definitivamente."
    );
  return { rows, warnings };
}
async function load(
  apiKey: string,
  propertyId: string,
  input: RevenueInput,
  includeBreakdowns: boolean,
  now: Date
): Promise<RevenueReport> {
  const roomTypes =
    input.excludeSharedRoom42 === true
      ? await includedRoomTypes(apiKey, propertyId)
      : undefined;
  const daily = (
    await Promise.all(
      yearRanges(input).map(async range =>
        parseDaily(
          await request(
            apiKey,
            propertyId,
            "/classic_reports/production_reports/rooms_sold",
            {
              report_year: range.year,
              period_start: range.fromDate.slice(5),
              period_end: range.toDate.slice(5),
              grouping: "day",
              ...(roomTypes ? { room_types: roomTypes } : {}),
            }
          ),
          range
        )
      )
    )
  ).flat();
  safeSums(daily);
  const warnings: string[] = [];
  if (input.toDate > madridDateParts(now).date)
    warnings.push(
      "Las fechas futuras muestran reservas existentes (on-the-books), no ingresos garantizados ni cobros."
    );
  let byRoomType: RevenueBreakdownRow[] = [],
    byRoom: RevenueBreakdownRow[] = [];
  if (includeBreakdowns) {
    let metadata: Metadata | undefined;
    try {
      metadata = await discover(apiKey, propertyId);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "No se pudo consultar Occupancy.";
      warnings.push(
        `Tipos de habitación: desglose no disponible. ${message}`,
        `Habitaciones: desglose no disponible. ${message}`
      );
    }
    if (metadata) {
      const discovered = metadata;
      await Promise.all(
        (["roomType", "room"] as const).map(async kind => {
          const label =
            kind === "roomType" ? "Tipos de habitación" : "Habitaciones";
          try {
            const result = await breakdown(
              apiKey,
              propertyId,
              input,
              discovered,
              kind,
              roomTypes
            );
            if (kind === "roomType") byRoomType = result.rows;
            else byRoom = result.rows;
            warnings.push(
              ...result.warnings.map(message => `${label}: ${message}`)
            );
          } catch (error) {
            warnings.push(
              `${label}: desglose no disponible. ${error instanceof Error ? error.message : "Respuesta no válida."}`
            );
          }
        })
      );
    }
  }
  return buildRevenueReport(input, daily, {
    byRoomType,
    byRoom,
    warnings,
    now,
  });
}

function copyReport(
  report: RevenueReport,
  excludeSharedRoom42: boolean | undefined
) {
  const copy = structuredClone(report);
  // false and omission share a cache entry, but preserve the caller's optional shape.
  if (excludeSharedRoom42 === undefined) delete copy.excludeSharedRoom42;
  else copy.excludeSharedRoom42 = excludeSharedRoom42;
  return copy;
}

export async function fetchCloudbedsRevenueReport(
  apiKey: string,
  propertyId: string,
  input: RevenueInput,
  {
    includeBreakdowns = true,
    now = new Date(),
  }: { includeBreakdowns?: boolean; now?: Date } = {}
): Promise<RevenueReport> {
  validateCloudbedsRevenueInput(input);
  if (!apiKey.trim() || !propertyId.trim())
    throw new Error("Faltan las credenciales de Cloudbeds.");
  idNumber(propertyId);
  if (!Number.isFinite(now.getTime()))
    throw new Error("La fecha de lectura no es válida.");
  const digest = createHash("sha256").update(apiKey).digest("hex");
  const excludeSharedRoom42 = input.excludeSharedRoom42;
  const key = JSON.stringify([
    digest,
    propertyId,
    input.fromDate,
    input.toDate,
    input.groupBy,
    includeBreakdowns,
    Boolean(excludeSharedRoom42),
  ]);
  const timestamp = Date.now();
  const cached = cache.get(key);
  if (cached && timestamp - cached.at < TTL)
    return copyReport(cached.report, excludeSharedRoom42);
  if (cached) cache.delete(key);
  const existing = pending.get(key);
  if (existing) return copyReport(await existing, excludeSharedRoom42);
  if (pending.size >= MAX_PENDING)
    throw new Error("Demasiadas consultas de Revenue Management en curso.");
  const promise = load(
    apiKey,
    propertyId,
    { ...input },
    includeBreakdowns,
    new Date(now)
  )
    .then(report => {
      for (const [entryKey, value] of Array.from(cache))
        if (Date.now() - value.at >= TTL) cache.delete(entryKey);
      while (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value!);
      cache.set(key, { at: Date.now(), report });
      return report;
    })
    .finally(() => pending.delete(key));
  pending.set(key, promise);
  return copyReport(await promise, excludeSharedRoom42);
}
