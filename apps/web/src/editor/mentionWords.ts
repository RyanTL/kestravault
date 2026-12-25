import { pageTitle, type Workspace } from "../store";
import { AI_USER_ID, dateText, laterWords, type MentionAttrs } from "../../shared/mention.ts";

/** The words a mention shows now, without the "@" (a page's title, a person's name, a date). */
export function mentionWords(ws: Pick<Workspace, "tree" | "members">, m: MentionAttrs): string {
  const later = laterWords(m);
  if (later !== undefined) return later;
  if (m.kind === "page") return ws.tree.byId.get(m.id) ? pageTitle(ws.tree.byId.get(m.id)) : "Page not found";
  if (m.kind === "user" && m.id === AI_USER_ID) return "Kestra AI";
  if (m.kind === "user") return ws.members.find((u) => u.id === m.id)?.name ?? "Unknown person";
  return dateText(m.date);
}
