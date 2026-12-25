import { expect, it } from "vitest";
import { createUser } from "./auth.ts";
import { autofillIdle, fillAll, getAutofill, setAutofill, setAutofillDeps } from "./autofill.ts";
import { calendarFeed, feedToken, instantIn, stopFeed } from "./calendarFeed.ts";
import { addProperty, createDatabase, createRow, listProperties, listViews, rowValues, setRowValues, updateView } from "./databases.ts";
import { updatePage } from "./pages.ts";

const user = createUser({ email: `af${Date.now()}@t.local`, name: "Fill", password: "password1", role: "owner" });

it("fills a column from each page, by its options, and never from a locked one", async () => {
  const base = createDatabase({ userId: user.id, title: "Articles" });
  const kind = addProperty(base.id, user.id, { name: "Kind", type: "select", options: [{ name: "News" }, { name: "Recipe" }] });
  const soup = createRow(base.id, user.id, { title: "Soup" });
  const secret = createRow(base.id, user.id, { title: "Secret" });
  updatePage(secret.id, user.id, { aiLocked: true });
  const asked: string[] = [];
  setAutofillDeps({ write: async (req) => (asked.push(req.messages[0]!.content), "recipe.") });
  expect(() => fillAll(base.id, kind.id, user.id)).toThrow(/no autofill/);
  expect(() => setAutofill(base.id, kind.id, user.id, { instructions: " " })).toThrow(/say what/);
  setAutofill(base.id, kind.id, user.id, { instructions: "What it is" });
  expect(fillAll(base.id, kind.id, user.id)).toBe(2);
  await autofillIdle();
  expect(asked).toHaveLength(1);
  const recipe = listProperties(base.id).find((p) => p.id === kind.id)!.options[1]!;
  expect(rowValues(soup.id, user.id)[kind.id]).toBe(recipe.id);
  expect(rowValues(secret.id, user.id)[kind.id]).toBeUndefined();

  // Something that isn't an option isn't written, nor made one; a failure is kept to show.
  setAutofillDeps({ write: async () => "Poem" });
  fillAll(base.id, kind.id, user.id);
  await autofillIdle();
  expect(rowValues(soup.id, user.id)[kind.id]).toBe(recipe.id);
  expect(listProperties(base.id).find((p) => p.id === kind.id)!.options).toHaveLength(2);
  setAutofillDeps({ write: async () => Promise.reject(new Error("Not connected")) });
  fillAll(base.id, kind.id, user.id);
  await autofillIdle();
  expect(getAutofill(base.id, kind.id, user.id)).toMatchObject({ error: "Not connected", waiting: 0 });
  expect(setAutofill(base.id, kind.id, user.id, null)).toBeNull();
});

it("gives a calendar view's pages as events, at an address that can be stopped", () => {
  const base = createDatabase({ userId: user.id, title: "Plans" });
  const due = addProperty(base.id, user.id, { name: "When", type: "date" });
  const view = listViews(base.id)[0]!;
  expect(() => feedToken(base.id, view.id, user.id)).toThrow(/view/);
  updateView(base.id, view.id, user.id, { type: "calendar", config: { dateProperty: due.id } });
  const trip = createRow(base.id, user.id, { title: "Trip, far; away" });
  setRowValues(trip.id, user.id, { [due.id]: "2026-12-24/2026-12-26" });
  createRow(base.id, user.id, { title: "No date" });
  const token = feedToken(base.id, view.id, user.id);
  expect(feedToken(base.id, view.id, user.id)).toBe(token);
  const ics = calendarFeed(token, "https://kv.test")!;
  expect(ics).toContain("DTSTART;VALUE=DATE:20261224\r\nDTEND;VALUE=DATE:20261227\r\nSUMMARY:Trip\\, far\\; away\r\n");
  expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(1);
  expect(ics.split("\r\n").every((l) => Buffer.byteLength(l) <= 75)).toBe(true);
  expect(calendarFeed("x".repeat(32), "")).toBeNull();
  stopFeed(view.id, user.id);
  expect(calendarFeed(token, "")).toBeNull();
  expect(new Date(instantIn("America/New_York", "2026-07-01T09:00")).toISOString()).toBe("2026-07-01T13:00:00.000Z");
});
