import { api } from "../api";
import { getDirectory } from "../directory";
import { ASK_IN_CHAT } from "../routines";
import { fillText, isServerStep, stepProblem, usesVars, type RunContext, type Step, type StepOf } from "../../shared/actions.ts";
import { clock } from "../../shared/dbdate.ts";
import { parseRichTitle, plainTitle } from "../../shared/mention.ts";
import { openLink } from "../openLink";
import { mentionWords } from "../editor/mentionWords";
import { pageTitle } from "../store";

// ── Clicking a button ────────────────────────────────────────────────────────
// Its steps, in order. What changes the workspace is the server's
// (server/actions.ts), asked for in one go where nothing here comes between;
// inserting blocks, asking first, opening something and asking Kestra AI
// happen here, so a button that only inserts blocks works offline too.

/** What steps did: pages made, changed and archived, people told, webhooks sent. */
export interface Done {
  added: number;
  edited: number;
  archived: number;
  notified: number;
  sent: number;
}

interface ServerRun {
  added: string | null;
  vars: RunContext["vars"];
  props: Record<string, string>;
  done: Done;
}

export interface RunHost {
  pageId: string;
  /** Put Markdown in the page. */
  insert: (markdown: string, where: StepOf<"insert_blocks">["where"]) => void;
  /** Ask; false stops there. */
  confirm: (ask: { message: string; yes: string; no: string }) => Promise<boolean>;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Run a button's steps. Returns what it did where that doesn't show, or null; throws with what went wrong. */
export async function runSteps(steps: Step[], host: RunHost): Promise<string | null> {
  const { ws, user, pages, navigate } = getDirectory();
  const problem = steps.map(stepProblem).find(Boolean);
  if (problem) throw new Error(problem);
  const ctx: RunContext = { now: clock(), me: user?.id ?? "", page: host.pageId, creator: pages.get(host.pageId)?.createdBy ?? null, added: null, vars: {} };
  const words = (text: string) => plainTitle(parseRichTitle(fillText(text, ctx)), (m) => (ws ? mentionWords(ws, m) : ""));
  const total: Done = { added: 0, edited: 0, archived: 0, notified: 0, sent: 0 };
  let addedTo = "";
  let opened = false;

  let waiting: Step[] = [];
  const send = async (always = false) => {
    if (!waiting.length && !always) return;
    const batch = waiting;
    waiting = [];
    const run = await api.post<ServerRun>("/api/actions/run", { pageId: host.pageId, steps: batch, now: ctx.now, vars: ctx.vars, added: ctx.added });
    ctx.added = run.added;
    ctx.vars = run.vars;
    ctx.props = run.props;
    for (const k of Object.keys(total) as (keyof Done)[]) total[k] += run.done[k] ?? 0;
    for (const s of batch) if (s.do === "add_page") addedTo = pageTitle(pages.get(s.database));
  };

  for (const step of steps) {
    if (isServerStep(step)) {
      waiting.push(step);
      continue;
    }
    // Blocks go in at once, unless what they say comes from a step before.
    const own = step.do === "insert_blocks" && !step.markdown.includes("](/p/new)");
    if (!own) await send();
    if (usesVars(step) && !(ctx.props && !waiting.length)) await send(true);
    if (step.do === "insert_blocks") host.insert(fillText(step.markdown, ctx), step.where);
    else if (step.do === "confirm") {
      if (!(await host.confirm({ message: words(step.message), yes: step.yes, no: step.no }))) return null;
    } else if (step.do === "ask_ai") dispatchEvent(new CustomEvent<string>(ASK_IN_CHAT, { detail: words(step.message) }));
    else if (step.do === "open") {
      opened = true;
      if (step.url) openLink(step.url);
      else {
        const id = step.page === "new" ? ctx.added : step.page === "this" ? host.pageId : step.page;
        if (!id) throw new Error("There's no page to open: no step before this one adds one.");
        if (!getDirectory().pages.has(id)) await ws?.refresh().catch(() => {});
        if (!getDirectory().pages.has(id)) throw new Error("The page this button opens was deleted, or you don't have access to it.");
        navigate(`/p/${id}`);
      }
    }
  }
  await send();

  const said = [
    total.added && !opened ? (total.added === 1 ? `Added a page to ${addedTo}` : `Added ${total.added} pages`) : "",
    total.edited || steps.some((s) => s.do === "edit_pages") ? `${total.added && !opened ? "edited" : "Edited"} ${count(total.edited, "page")}` : "",
    total.archived || steps.some((s) => s.do === "archive_pages") ? `archived ${count(total.archived, "page")}` : "",
    total.notified ? `notified ${count(total.notified, "person", "people")}` : "",
    total.sent ? "sent the webhook" : "",
  ].filter(Boolean);
  return sentence(said);
}

/** "Added a page, edited 2 pages and sent the webhook" */
function sentence(said: string[]): string | null {
  if (!said.length) return null;
  const line = said.length > 1 ? `${said.slice(0, -1).join(", ")} and ${said.at(-1)}` : said[0]!;
  return `${line[0]!.toUpperCase()}${line.slice(1)}`;
}

/** What an automation did, in a line. */
export const doneText = (did: Done): string =>
  sentence(
    [
      did.added ? `added ${count(did.added, "page")}` : "",
      did.edited ? `edited ${count(did.edited, "page")}` : "",
      did.archived ? `archived ${count(did.archived, "page")}` : "",
      did.notified ? `notified ${count(did.notified, "person", "people")}` : "",
      did.sent ? `sent ${did.sent === 1 ? "the webhook" : `${did.sent} webhooks`}` : "",
    ].filter(Boolean),
  ) ?? "Nothing to change";
