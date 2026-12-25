import { expect, it } from "vitest";
import { createPage, getPage, toDto, updatePage } from "./pages.ts";
import { createUser } from "./auth.ts";

it("a locked page keeps what it says until it's unlocked", () => {
  const user = createUser({ email: `lock${Date.now()}@t.local`, name: "Lock", password: "password1", role: "owner" });
  const page = createPage({ userId: user.id, title: "Rent" });
  updatePage(page.id, user.id, { locked: true });
  expect(toDto(getPage(page.id)!).locked).toBe(true);
  expect(() => updatePage(page.id, user.id, { title: "Other" })).toThrow(/locked/);
  expect(() => updatePage(page.id, user.id, { icon: "🏠" })).toThrow(/locked/);
  updatePage(page.id, user.id, { position: 5, fullWidth: true }); // where it is and how it looks stay free
  updatePage(page.id, user.id, { locked: false });
  updatePage(page.id, user.id, { title: "Other" });
  expect(getPage(page.id)!.title).toBe("Other");
});
