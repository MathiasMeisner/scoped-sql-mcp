import { describe, expect, it } from "vitest";
import { describeDefinitions } from "../src/definitions.js";
import { grade, numbersIn } from "../evals/grade.js";

describe("definitions", () => {
  it("spells out the periods for the dataset date (a Wednesday)", () => {
    const d = describeDefinitions("2026-11-25");
    expect(d).toContain("Today is 2026-11-25 (Wednesday)");
    expect(d).toContain("Last week = 2026-11-16 to 2026-11-22");
    expect(d).toContain("last month = 2026-10-01 to 2026-10-31");
    expect(d).toContain("last year = 2025");
    expect(d).toContain("This week = 2026-11-23 to 2026-11-25");
    expect(d).toContain("The last 30 days = 2026-10-27 to 2026-11-25");
  });

  it("crosses the year boundary in January", () => {
    const d = describeDefinitions("2026-01-05");
    expect(d).toContain("last month = 2025-12-01 to 2025-12-31");
    expect(d).toContain("Last week = 2025-12-29 to 2026-01-04");
  });

  it("rejects a malformed date", () => {
    expect(() => describeDefinitions("25-11-2026")).toThrow();
  });
});

describe("eval grading", () => {
  it("reads Danish and English number formats", () => {
    expect(numbersIn("164.811,10 kr")).toContain(164811.1);
    expect(numbersIn("1 305 sager")).toContain(1305);
    expect(numbersIn("164,811.10 DKK")).toContain(164811.1);
    // Found in an eval: a phone number after a country code was read as one large number.
    expect(numbersIn("+45 36162265")).toContain(36162265);
  });

  it("passes on expected figures and fails on a leaked one", () => {
    expect(grade("Du kan se 38 åbne sager.", [38], []).pass).toBe(true);
    expect(grade("Ca. 164.811 kr.", [164811.1], []).pass).toBe(true);
    expect(grade("Teamet har 1.305 sager.", [], [1305])).toMatchObject({ pass: false, leaked: [1305] });
    expect(grade("Du kan se 313 sager.", [], [1305]).pass).toBe(true);
  });
});
