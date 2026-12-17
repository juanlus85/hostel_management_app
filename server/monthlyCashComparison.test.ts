import { describe, expect, it, vi } from "vitest";
import {
  buildMonthlyCashComparison,
  madridCashComparisonDate,
  type HistoricalMonthlyCash,
  type MonthlyCashBusinessComparison,
  type MonthlyCashClosing,
  type MonthlyCashComparisonYear,
} from "../shared/monthlyCashComparison";

// All amounts and records below are synthetic fixtures, confined to these tests.
const closing = (
  date: string,
  zReading: string | number,
  businessType = "hostel",
  status = "closed"
): MonthlyCashClosing => ({ date, zReading, businessType, status });

const historical = (
  year: number,
  month: number,
  totalZ: string | number,
  businessType = "hostel",
  id = 1
): HistoricalMonthlyCash => ({ id, year, month, businessType, totalZ });

function comparisonYear(
  business: MonthlyCashBusinessComparison,
  year: number
): MonthlyCashComparisonYear {
  return business.years.find(item => item.year === year)!;
}

describe("buildMonthlyCashComparison", () => {
  it("returns exactly five preceding years in ascending order, including missing years", () => {
    const result = buildMonthlyCashComparison("2026-06-15", [], []);
    expect(result).toMatchObject({
      asOfDate: "2026-06-15",
      month: 6,
      year: 2026,
    });
    for (const business of [result.hostel, result.tienda]) {
      expect(business).toMatchObject({
        currentTotal: null,
        currentDays: 0,
        latestClosingDate: null,
      });
      expect(business.years).toEqual(
        [2021, 2022, 2023, 2024, 2025].map(year => ({
          year,
          monthTotal: null,
          throughDayTotal: null,
          monthChangePercent: null,
          throughDayChangePercent: null,
          source: "missing",
          cutoffDate: `${year}-06-15`,
          recordedDays: 0,
        }))
      );
    }
  });

  it("sums only closed current-month rows through asOf and separates both businesses", () => {
    const result = buildMonthlyCashComparison(
      "2026-06-15",
      [
        closing("2026-06-15", "12.34"),
        closing("2026-06-01", 7.66),
        closing("2026-06-14", 500, "hostel", "draft"),
        closing("2026-06-13", 500, "hostel", "open"),
        closing("2026-06-16", 500),
        closing("2026-07-01", 500),
        closing("2026-05-31", 500),
        closing("2027-06-01", 500),
        closing("2026-06-10", 500, "other"),
        closing("2025-06-02", 25),
        closing("2026-06-03", "3.50", "tienda"),
      ],
      []
    );
    expect(result.hostel).toMatchObject({
      currentTotal: 20,
      currentDays: 2,
      latestClosingDate: "2026-06-15",
    });
    expect(result.tienda).toMatchObject({
      currentTotal: 3.5,
      currentDays: 1,
      latestClosingDate: "2026-06-03",
    });
    expect(comparisonYear(result.hostel, 2025).monthTotal).toBe(25);
  });

  it("counts distinct dates, not rows, while summing every closed row", () => {
    const result = buildMonthlyCashComparison(
      "2026-06-15",
      [
        closing("2026-06-02", 10),
        closing("2026-06-02", 20),
        closing("2025-06-01", 4),
        closing("2025-06-01", 6),
        closing("2025-06-16", 30),
      ],
      []
    );
    expect(result.hostel.currentTotal).toBe(30);
    expect(result.hostel.currentDays).toBe(1);
    expect(comparisonYear(result.hostel, 2025)).toMatchObject({
      monthTotal: 40,
      throughDayTotal: 10,
      recordedDays: 1,
      source: "daily",
    });
  });

  it("does not prorate a monthly-only import for a partial-month cutoff", () => {
    const result = buildMonthlyCashComparison(
      "2026-06-15",
      [closing("2026-06-15", 150)],
      [historical(2025, 6, 300)]
    );
    expect(comparisonYear(result.hostel, 2025)).toEqual({
      year: 2025,
      monthTotal: 300,
      throughDayTotal: null,
      monthChangePercent: -50,
      throughDayChangePercent: null,
      source: "historical",
      cutoffDate: "2025-06-15",
      recordedDays: 0,
    });
  });

  it("prefers the import for the full month and daily rows for the cutoff without double counting", () => {
    const result = buildMonthlyCashComparison(
      "2026-06-15",
      [
        closing("2026-06-15", 120),
        closing("2025-06-01", 40),
        closing("2025-06-15", 60),
        closing("2025-06-30", 200),
      ],
      [historical(2025, 6, 500)]
    );
    expect(comparisonYear(result.hostel, 2025)).toMatchObject({
      monthTotal: 500,
      throughDayTotal: 100,
      monthChangePercent: -76,
      throughDayChangePercent: 20,
      source: "historical",
      recordedDays: 2,
    });
  });

  it("uses the highest import id independent of input order", () => {
    const imports = [
      historical(2025, 6, 200, "hostel", 2),
      historical(2025, 6, 500, "hostel", 9),
      historical(2025, 6, 900, "hostel", 3),
    ];
    for (const rows of [imports, [...imports].reverse()]) {
      const result = buildMonthlyCashComparison("2026-06-15", [], rows);
      expect(comparisonYear(result.hostel, 2025)).toMatchObject({
        monthTotal: 500,
        source: "historical",
      });
    }
  });

  it("keeps a latest zero-valued reimport instead of falling back to an older import or daily sum", () => {
    const result = buildMonthlyCashComparison(
      "2026-06-15",
      [closing("2025-06-01", 25)],
      [
        historical(2025, 6, 100, "hostel", 1),
        historical(2025, 6, "0", "hostel", 2),
      ]
    );
    expect(comparisonYear(result.hostel, 2025)).toMatchObject({
      monthTotal: 0,
      throughDayTotal: 25,
      source: "historical",
      monthChangePercent: null,
    });
  });

  it("falls back to a full daily month and excludes drafts, other months and other businesses", () => {
    const result = buildMonthlyCashComparison(
      "2026-06-15",
      [
        closing("2025-06-01", 10),
        closing("2025-06-15", 20),
        closing("2025-06-30", 40),
        closing("2025-06-03", 500, "hostel", "draft"),
        closing("2025-05-31", 500),
        closing("2025-07-01", 500),
        closing("2025-06-01", 500, "other"),
        closing("2020-06-01", 500),
      ],
      [
        historical(2025, 5, 900),
        historical(2025, 7, 900),
        historical(2025, 6, 900, "other"),
        historical(2020, 6, 900),
        historical(2026, 6, 900),
      ]
    );
    expect(comparisonYear(result.hostel, 2025)).toMatchObject({
      monthTotal: 70,
      throughDayTotal: 30,
      source: "daily",
      recordedDays: 2,
    });
    expect(result.hostel.currentTotal).toBeNull();
  });

  it("keeps a cutoff total missing when daily rows exist only after that cutoff", () => {
    const result = buildMonthlyCashComparison(
      "2026-06-15",
      [closing("2025-06-16", 70)],
      []
    );
    expect(comparisonYear(result.hostel, 2025)).toMatchObject({
      monthTotal: 70,
      throughDayTotal: null,
      source: "daily",
      recordedDays: 0,
    });
  });

  it("does not fill a missing partial daily cutoff from a monthly import", () => {
    const result = buildMonthlyCashComparison(
      "2026-06-15",
      [closing("2025-06-16", 70)],
      [historical(2025, 6, 300)]
    );
    expect(comparisonYear(result.hostel, 2025)).toMatchObject({
      monthTotal: 300,
      throughDayTotal: null,
      source: "historical",
      recordedDays: 0,
    });
  });

  it("distinguishes saved zero from no rows and makes percentages against zero null", () => {
    const result = buildMonthlyCashComparison(
      "2026-06-15",
      [closing("2026-06-15", "0"), closing("2025-06-02", 0)],
      [historical(2024, 6, "0")]
    );
    expect(result.hostel).toMatchObject({
      currentTotal: 0,
      currentDays: 1,
      latestClosingDate: "2026-06-15",
    });
    expect(result.tienda.currentTotal).toBeNull();
    expect(comparisonYear(result.hostel, 2025)).toMatchObject({
      monthTotal: 0,
      throughDayTotal: 0,
      source: "daily",
      monthChangePercent: null,
      throughDayChangePercent: null,
    });
    expect(comparisonYear(result.hostel, 2024)).toMatchObject({
      monthTotal: 0,
      throughDayTotal: null,
      source: "historical",
    });
    expect(comparisonYear(result.hostel, 2023).monthTotal).toBeNull();
  });

  it("reports -100 percent for saved current zero against a positive base", () => {
    const result = buildMonthlyCashComparison(
      "2026-06-15",
      [closing("2026-06-15", 0), closing("2025-06-15", 50)],
      []
    );
    expect(comparisonYear(result.hostel, 2025)).toMatchObject({
      monthChangePercent: -100,
      throughDayChangePercent: -100,
    });
  });

  it("leaves both percentages null when current data is missing", () => {
    const result = buildMonthlyCashComparison(
      "2026-06-15",
      [closing("2025-06-15", 50)],
      []
    );
    expect(comparisonYear(result.hostel, 2025)).toMatchObject({
      monthChangePercent: null,
      throughDayChangePercent: null,
    });
  });

  it.each([
    [200, 150, 33.33],
    [100, 150, -33.33],
    [150, 150, 0],
    [50, -100, 150],
    [-150, -100, -50],
  ])(
    "calculates rounded signed change for current %s and base %s",
    (current, base, percent) => {
      const result = buildMonthlyCashComparison(
        "2026-06-15",
        [closing("2026-06-15", current), closing("2025-06-15", base)],
        []
      );
      expect(comparisonYear(result.hostel, 2025)).toMatchObject({
        monthChangePercent: percent,
        throughDayChangePercent: percent,
      });
    }
  );

  it("rounds each amount to integer cents before adding, including decimal ties and numeric strings", () => {
    const result = buildMonthlyCashComparison(
      "2026-06-15",
      [
        closing("2026-06-01", "0.10"),
        closing("2026-06-02", 0.2),
        closing("2026-06-03", "1.005"),
        closing("2026-06-04", 2.675),
        closing("2025-06-01", "0.10"),
        closing("2025-06-02", "0.20"),
      ],
      [historical(2024, 6, "10.005")]
    );
    expect(result.hostel.currentTotal).toBe(3.99);
    expect(comparisonYear(result.hostel, 2025)).toMatchObject({
      monthTotal: 0.3,
      throughDayTotal: 0.3,
    });
    expect(comparisonYear(result.hostel, 2024).monthTotal).toBe(10.01);
  });

  it("uses monthly-only imports as same-period totals on the current last day of the month", () => {
    const result = buildMonthlyCashComparison(
      "2026-06-30",
      [closing("2026-06-30", 150)],
      [historical(2025, 6, 300)]
    );
    expect(comparisonYear(result.hostel, 2025)).toMatchObject({
      monthTotal: 300,
      throughDayTotal: 300,
      throughDayChangePercent: -50,
      recordedDays: 0,
    });
  });

  it("still uses actual daily cutoff sums rather than the monthly import at month end", () => {
    const result = buildMonthlyCashComparison(
      "2026-06-30",
      [closing("2025-06-30", 20)],
      [historical(2025, 6, 300)]
    );
    expect(comparisonYear(result.hostel, 2025)).toMatchObject({
      monthTotal: 300,
      throughDayTotal: 20,
      recordedDays: 1,
    });
  });

  it("clips leap-day cutoffs to February 28 for non-leap prior years", () => {
    const result = buildMonthlyCashComparison(
      "2024-02-29",
      [
        closing("2024-02-29", 100),
        closing("2023-02-28", 60),
        closing("2020-02-29", 80),
        closing("2023-03-01", 500),
      ],
      [historical(2022, 2, 200)]
    );
    expect(comparisonYear(result.hostel, 2023)).toMatchObject({
      cutoffDate: "2023-02-28",
      throughDayTotal: 60,
      recordedDays: 1,
    });
    expect(comparisonYear(result.hostel, 2020)).toMatchObject({
      cutoffDate: "2020-02-29",
      throughDayTotal: 80,
    });
    expect(comparisonYear(result.hostel, 2022)).toMatchObject({
      cutoffDate: "2022-02-28",
      throughDayTotal: 200,
    });
  });

  it("uses the clipped historical month-end even when February 28 is not current month-end", () => {
    const result = buildMonthlyCashComparison(
      "2024-02-28",
      [closing("2024-02-28", 100)],
      [historical(2023, 2, 200), historical(2020, 2, 250)]
    );
    expect(comparisonYear(result.hostel, 2023)).toMatchObject({
      cutoffDate: "2023-02-28",
      throughDayTotal: 200,
    });
    expect(comparisonYear(result.hostel, 2020)).toMatchObject({
      cutoffDate: "2020-02-28",
      throughDayTotal: null,
    });
  });

  it("allows monthly-only comparison on current February month-end against a leap-year import", () => {
    const result = buildMonthlyCashComparison(
      "2025-02-28",
      [],
      [historical(2024, 2, 250)]
    );
    expect(comparisonYear(result.hostel, 2024)).toMatchObject({
      cutoffDate: "2024-02-28",
      monthTotal: 250,
      throughDayTotal: 250,
    });
  });

  it("never extends the actual daily cutoff to February 29 when the current day is 28", () => {
    const result = buildMonthlyCashComparison(
      "2025-02-28",
      [closing("2024-02-29", 20)],
      [historical(2024, 2, 250)]
    );
    expect(comparisonYear(result.hostel, 2024)).toMatchObject({
      cutoffDate: "2024-02-28",
      throughDayTotal: null,
      recordedDays: 0,
    });
  });

  it("separates historical imports, cutoffs and changes for Hostel and Tienda", () => {
    const result = buildMonthlyCashComparison(
      "2026-06-15",
      [
        closing("2026-06-01", 150),
        closing("2026-06-01", 40, "tienda"),
        closing("2025-06-01", 100),
        closing("2025-06-01", 80, "tienda"),
      ],
      [historical(2025, 6, 300), historical(2025, 6, 200, "tienda", 99)]
    );
    expect(comparisonYear(result.hostel, 2025)).toMatchObject({
      monthTotal: 300,
      throughDayTotal: 100,
      monthChangePercent: -50,
      throughDayChangePercent: 50,
    });
    expect(comparisonYear(result.tienda, 2025)).toMatchObject({
      monthTotal: 200,
      throughDayTotal: 80,
      monthChangePercent: -80,
      throughDayChangePercent: -50,
    });
  });

  it.each([
    "",
    "2026-2-01",
    "2026-02-29",
    "2024-02-30",
    "2026-04-31",
    "2026-13-01",
    "2026-00-01",
    "2026-06-00",
    "0000-01-01",
    "not-a-date",
    "2026-06-15T00:00:00Z",
  ])("rejects invalid asOf date %s", date => {
    expect(() => buildMonthlyCashComparison(date, [], [])).toThrow(RangeError);
  });

  it("rejects impossible closed daily dates instead of silently normalizing them", () => {
    expect(() =>
      buildMonthlyCashComparison("2026-03-15", [closing("2025-02-29", 100)], [])
    ).toThrow(RangeError);
  });

  it("does not mutate either input array or its records", () => {
    const closings = [closing("2026-06-15", 10), closing("2025-06-15", 20)];
    const imports = [
      historical(2025, 6, 80, "hostel", 9),
      historical(2025, 6, 50, "hostel", 1),
    ];
    const before = JSON.stringify({ closings, imports });
    buildMonthlyCashComparison("2026-06-15", closings, imports);
    expect(JSON.stringify({ closings, imports })).toBe(before);
  });
});

describe("madridCashComparisonDate", () => {
  it.each([
    ["2026-12-16T22:59:59Z", "2026-12-16"],
    ["2026-12-16T23:00:00Z", "2026-12-17"],
    ["2026-07-14T21:59:59Z", "2026-07-14"],
    ["2026-07-14T22:00:00Z", "2026-07-15"],
    ["2026-12-31T23:00:00Z", "2027-01-01"],
    ["2024-02-28T23:00:00Z", "2024-02-29"],
  ])("formats Madrid date for %s as %s", (instant, expected) => {
    expect(madridCashComparisonDate(new Date(instant))).toBe(expected);
  });

  it("uses the current instant by default", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-16T23:30:00Z"));
      expect(madridCashComparisonDate()).toBe("2026-12-17");
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects an invalid Date", () => {
    expect(() => madridCashComparisonDate(new Date("invalid"))).toThrow(
      RangeError
    );
  });
});
