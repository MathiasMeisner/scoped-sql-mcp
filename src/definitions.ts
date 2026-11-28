// Fixed meanings for words employees use in questions, so two people asking the same thing
// get the same figures. Found in a manual test: "last month" was read as the last 30 days by
// one run and as October by another, and both were reasonable.
//
// Periods are spelled out as concrete dates. The model then copies dates instead of
// working out calendar arithmetic itself.

const DAY = 86_400_000;

function iso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDays(d: Date, n: number): Date {
  return new Date(d.getTime() + n * DAY);
}

/** today: YYYY-MM-DD in Danish time. */
export function describeDefinitions(today: string): string {
  const t = new Date(`${today}T00:00:00Z`);
  if (Number.isNaN(t.getTime())) throw new Error(`Invalid date: ${today}`);
  const y = t.getUTCFullYear();
  const m = t.getUTCMonth();
  const monday = addDays(t, -((t.getUTCDay() + 6) % 7));
  const monthStart = new Date(Date.UTC(y, m, 1));
  const lastMonthStart = new Date(Date.UTC(y, m - 1, 1));
  const weekday = t.toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
  const range = (from: Date, to: Date) => `${iso(from)} to ${iso(to)}`;

  return [
    "## Definitions",
    `Today is ${today} (${weekday}). Use these dates as literals in queries, not now() or ` +
      "current_date. Dates and times are Danish time; a period includes both end dates.",
    `- "last week / month / quarter / year": the latest complete calendar period before today. ` +
      `Weeks run Monday to Sunday. Last week = ${range(addDays(monday, -7), addDays(monday, -1))}; ` +
      `last month = ${range(lastMonthStart, addDays(monthStart, -1))}; last year = ${y - 1}.`,
    `- "this week / month / year": from the start of the period up to and including today. ` +
      `This week = ${range(monday, t)}; this month = ${range(monthStart, t)}; ` +
      `this year = ${range(new Date(Date.UTC(y, 0, 1)), t)}.`,
    `- "the last N days": N days ending today. The last 30 days = ${range(addDays(t, -29), t)}.`,
    "- revenue: the invoiced amount (sum of invoices.amount), paid or not, by the month in " +
      "period_start.",
    "- open cases: status = 'open'. Unresolved cases: status 'open' or 'waiting'.",
    "- \"which customers ...\": list them sorted by the amount in question, largest first.",
    "- Next to every figure, say the period and which rows it covers.",
  ].join("\n");
}
