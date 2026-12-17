export type MonthlyCashClosing = {
  date: string;
  businessType: string;
  zReading: string | number;
  status: string;
};

export type HistoricalMonthlyCash = {
  id: number;
  year: number;
  month: number;
  businessType: string;
  totalZ: string | number;
};

export type MonthlyCashComparisonYear = {
  year: number;
  monthTotal: number | null;
  throughDayTotal: number | null;
  monthChangePercent: number | null;
  throughDayChangePercent: number | null;
  source: "historical" | "daily" | "missing";
  cutoffDate: string;
  /** Distinct closed daily dates from the first of the month through cutoffDate. */
  recordedDays: number;
};

export type MonthlyCashBusinessComparison = {
  currentTotal: number | null;
  currentDays: number;
  latestClosingDate: string | null;
  years: MonthlyCashComparisonYear[];
};

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function parseDate(value: string): {
  year: number;
  month: number;
  day: number;
} {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new RangeError(`Invalid cash comparison date: ${value}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (
    year < 1 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month)
  ) {
    throw new RangeError(`Invalid cash comparison date: ${value}`);
  }
  return { year, month, day };
}

function formatDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Shift the decimal before rounding, avoiding errors such as 1.005 * 100. */
function toCents(amount: string | number): number {
  const value = Number(amount);
  if (
    (typeof amount === "string" && amount.trim() === "") ||
    !Number.isFinite(value)
  ) {
    throw new RangeError(`Invalid cash amount: ${amount}`);
  }
  const [coefficient, exponent = "0"] = Math.abs(value).toString().split("e");
  const cents = Math.round(Number(`${coefficient}e${Number(exponent) + 2}`));
  if (!Number.isSafeInteger(cents))
    throw new RangeError(`Cash amount is out of range: ${amount}`);
  return value < 0 ? -cents : cents;
}

function totalCents(rows: MonthlyCashClosing[]): number | null {
  if (rows.length === 0) return null;
  return rows.reduce((total, row) => total + toCents(row.zReading), 0);
}

function amountFromCents(cents: number | null): number | null {
  return cents === null ? null : cents / 100;
}

function changePercent(
  current: number | null,
  base: number | null
): number | null {
  if (current === null || base === null || base === 0) return null;
  const percent = ((current - base) / Math.abs(base)) * 100;
  return toCents(percent) / 100;
}

/** Today's calendar date in Madrid, independent of the host machine's timezone. */
export function madridCashComparisonDate(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Madrid",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find(item => item.type === type)!.value;
  return `${part("year").padStart(4, "0")}-${part("month")}-${part("day")}`;
}

/** Compare the current month-to-date with exactly five prior calendar years. */
export function buildMonthlyCashComparison(
  asOfDate: string,
  closings: MonthlyCashClosing[],
  historical: HistoricalMonthlyCash[]
): {
  asOfDate: string;
  month: number;
  year: number;
  hostel: MonthlyCashBusinessComparison;
  tienda: MonthlyCashBusinessComparison;
} {
  const { year, month, day } = parseDate(asOfDate);
  const eligible = closings.filter(row => {
    if (
      row.status !== "closed" ||
      (row.businessType !== "hostel" && row.businessType !== "tienda")
    ) {
      return false;
    }
    const date = parseDate(row.date);
    return (
      date.month === month &&
      date.year >= year - 5 &&
      date.year <= year &&
      row.date <= asOfDate
    );
  });

  const buildBusiness = (
    businessType: "hostel" | "tienda"
  ): MonthlyCashBusinessComparison => {
    const businessRows = eligible.filter(
      row => row.businessType === businessType
    );
    const currentRows = businessRows.filter(row =>
      row.date.startsWith(`${String(year).padStart(4, "0")}-`)
    );
    const currentCents = totalCents(currentRows);
    const latestClosingDate = currentRows.reduce<string | null>(
      (latest, row) =>
        latest === null || row.date > latest ? row.date : latest,
      null
    );
    const years: MonthlyCashComparisonYear[] = [];

    for (let previousYear = year - 5; previousYear < year; previousYear += 1) {
      const lastDay = daysInMonth(previousYear, month);
      const cutoffDate = formatDate(
        previousYear,
        month,
        Math.min(day, lastDay)
      );
      const daily = businessRows.filter(row =>
        row.date.startsWith(`${String(previousYear).padStart(4, "0")}-`)
      );
      const throughDay = daily.filter(row => row.date <= cutoffDate);
      const imported = historical.reduce<HistoricalMonthlyCash | null>(
        (latest, row) => {
          if (
            row.businessType !== businessType ||
            row.year !== previousYear ||
            row.month !== month
          )
            return latest;
          return latest === null || row.id > latest.id ? row : latest;
        },
        null
      );
      // Monthly imports replace daily month totals; they are never added together.
      const monthCents =
        imported === null ? totalCents(daily) : toCents(imported.totalZ);
      let throughDayCents = totalCents(throughDay);
      // A clipped cutoff may be month-end in a non-leap year even on February 28/29.
      // With monthly-only data, a complete month is the only valid same-period comparison.
      const completeMonth =
        day === daysInMonth(year, month) || Math.min(day, lastDay) === lastDay;
      if (imported !== null && daily.length === 0 && completeMonth) {
        throughDayCents = monthCents;
      }
      years.push({
        year: previousYear,
        monthTotal: amountFromCents(monthCents),
        throughDayTotal: amountFromCents(throughDayCents),
        monthChangePercent: changePercent(currentCents, monthCents),
        throughDayChangePercent: changePercent(currentCents, throughDayCents),
        source:
          imported !== null
            ? "historical"
            : daily.length > 0
              ? "daily"
              : "missing",
        cutoffDate,
        recordedDays: new Set(throughDay.map(row => row.date)).size,
      });
    }

    return {
      currentTotal: amountFromCents(currentCents),
      currentDays: new Set(currentRows.map(row => row.date)).size,
      latestClosingDate,
      years,
    };
  };

  return {
    asOfDate,
    month,
    year,
    hostel: buildBusiness("hostel"),
    tienda: buildBusiness("tienda"),
  };
}
