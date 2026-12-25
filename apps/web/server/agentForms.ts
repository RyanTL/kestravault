import type { Property } from "./databases.ts";
import { personNamed, userName } from "./actions.ts";
import { MAX_QUESTIONS, TITLE_QUESTION, canBranch, isAskable, isManyPick, newQuestion, type FormQuestion, type FormSettings } from "../shared/dbform.ts";

// ── Forms, the way agents write them ─────────────────────────────────────────
// Questions by property name, and conditional logic from the side of the
// question that appears ("show_if"), which is how a person says it. Agents
// don't put a form on the web: that's for a person to decide.

type Json = Record<string, unknown>;
interface Title {
  id: string;
  name: string;
}

export const FORM_SETTING = {
  type: "object",
  description:
    'Form views only. A form asks one question per property and each response becomes a row. questions replaces the whole list, in order; left out on a new form, it asks for every property a person can fill in. Example: {"title": "Party RSVP", "questions": [{"property": "Name", "required": true}, {"property": "Coming?", "label": "Can you make it?", "required": true}, {"property": "Diet", "show_if": {"property": "Coming?", "is": ["Yes"]}}]}. show_if makes a question appear only after that answer to a select, multi_select or status question. Created/edited time and people, IDs, buttons, rollups and formulas can\'t be asked. who_can_answer is workspace (people here with the link) or closed; only a person can open a form to anyone on the web, with Share form in the app.',
  properties: {
    title: { type: "string" },
    description: { type: "string", description: "A line or two under the title." },
    questions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          property: { type: "string", description: "The property it fills in, by name. The title column is each row's name." },
          label: { type: ["string", "null"], description: "The question in your own words. Left out: the property's name." },
          required: { type: "boolean" },
          description: { type: ["string", "null"], description: "Help under the question." },
          long_answer: { type: "boolean", description: "Text: room for several lines." },
          dropdown: { type: "boolean", description: "Options in a dropdown instead of a list." },
          max_selections: { type: ["integer", "null"], description: "multi_select, person, relation: how many can be picked. null: any number." },
          show_if: {
            type: ["object", "null"],
            properties: { property: { type: "string" }, is: { type: "array", items: { type: "string" }, description: "Option names: any of them." } },
          },
        },
        required: ["property"],
      },
    },
    who_can_answer: { type: "string", enum: ["workspace", "closed"] },
    anonymous: { type: "boolean", description: "Don't record who responded." },
    notify: { type: "array", items: { type: "string" }, description: "Members told about each response in their Inbox (names, emails, or \"me\" for the person you work for)." },
    submit_text: { type: "string" },
    confirmation_title: { type: "string", description: "Shown once it's sent." },
    confirmation_body: { type: "string" },
  },
};

/** Every property a person can fill in, as questions. */
export const askAll = (props: Property[]): FormQuestion[] =>
  [newQuestion(TITLE_QUESTION), ...props.filter((p) => isAskable(p.type)).map((p) => newQuestion(p.id))].slice(0, MAX_QUESTIONS);

export function formFromArgs(raw: unknown, props: Property[], title: Title, current: FormSettings, me: string): FormSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error('"form" must be an object');
  const f = raw as Json;
  const known = Object.keys(FORM_SETTING.properties);
  const unknown = Object.keys(f).filter((k) => !known.includes(k));
  if (unknown.length) throw new Error(`unknown form settings: ${unknown.join(", ")}. Use: ${known.join(", ")}`);
  const next: FormSettings = { ...current };
  const texts = [["title", "title"], ["description", "description"], ["submit_text", "submitText"], ["confirmation_title", "doneTitle"], ["confirmation_body", "doneBody"]] as const;
  for (const [arg, key] of texts) {
    if (f[arg] === undefined) continue;
    if (typeof f[arg] !== "string" && f[arg] !== null) throw new Error(`form.${arg} must be text`);
    next[key] = (f[arg] as string | null) ?? "";
  }
  if (f.anonymous !== undefined) {
    if (typeof f.anonymous !== "boolean") throw new Error("form.anonymous must be true or false");
    next.anonymous = f.anonymous;
  }
  if (f.who_can_answer !== undefined) {
    if (f.who_can_answer === "web") throw new Error("Only a person can put a form on the web: Share form, in the form itself.");
    if (f.who_can_answer !== "workspace" && f.who_can_answer !== "closed") throw new Error("form.who_can_answer must be workspace or closed");
    next.access = f.who_can_answer;
  }
  if (f.notify !== undefined) {
    if (!Array.isArray(f.notify)) throw new Error("form.notify must be a list of members");
    next.notify = f.notify.map((who) => (who === "me" ? me : personNamed(String(who))));
  }
  if (f.questions !== undefined) next.questions = questionsFrom(f.questions, props, title, current.questions);
  return next;
}

function questionsFrom(raw: unknown, props: Property[], title: Title, current: FormQuestion[]): FormQuestion[] {
  if (!Array.isArray(raw)) throw new Error("form.questions must be a list");
  const find = (name: unknown): Property | null => {
    const key = String(name ?? "").trim().toLowerCase();
    const prop = props.find((p) => p.name.toLowerCase() === key || p.id === name);
    if (prop) return prop;
    if (key === title.name.toLowerCase() || key === "name" || key === "title") return null;
    throw new Error(`no property "${String(name)}" to ask about. Properties: ${[title.name, ...props.filter((p) => isAskable(p.type)).map((p) => p.name)].join(", ")}`);
  };
  const conditions: { id: string; by: Property; options: string[] }[] = [];
  const questions = raw.map((item: unknown): FormQuestion => {
    const q = (item && typeof item === "object" ? item : { property: item }) as Json;
    const prop = find(q.property);
    if (prop && !isAskable(prop.type)) throw new Error(`"${prop.name}" is a ${prop.type} property, which fills itself in, so a form can't ask for it`);
    const id = prop?.id ?? TITLE_QUESTION;
    const max = q.max_selections;
    if (max !== undefined && max !== null && (!Number.isInteger(max) || (max as number) < 1 || !isManyPick(prop?.type ?? "title")))
      throw new Error(`max_selections is a whole number from 1, for multi_select, person and relation questions`);
    if (q.show_if) {
      const c = q.show_if as Json;
      const by = find(c.property);
      if (!by || !canBranch(by.type)) throw new Error(`show_if needs a select, multi_select or status question, not "${String(c.property)}"`);
      const names = Array.isArray(c.is) ? c.is : [c.is];
      const options = names.map((n) => {
        const o = by.options.find((x) => x.name.toLowerCase() === String(n).trim().toLowerCase());
        if (!o) throw new Error(`"${by.name}" has no option "${String(n)}". Options: ${by.options.map((x) => x.name).join(", ")}`);
        return o.id;
      });
      conditions.push({ id, by, options });
    }
    return newQuestion(id, {
      label: typeof q.label === "string" && q.label.trim() ? q.label.trim() : null,
      required: q.required === true,
      description: typeof q.description === "string" && q.description.trim() ? q.description : null,
      long: q.long_answer === true,
      dropdown: q.dropdown === true,
      max: (max as number | null | undefined) ?? (max === undefined ? (current.find((x) => x.id === id)?.max ?? null) : null),
    });
  });
  if (new Set(questions.map((q) => q.id)).size < questions.length) throw new Error("a form asks about each property once");
  for (const { id, by, options } of conditions) {
    const source = questions.find((q) => q.id === by.id);
    if (!source) throw new Error(`show_if names "${by.name}", which this form doesn't ask`);
    const same = source.rules.find((r) => r.options.length === options.length && options.every((o) => r.options.includes(o)));
    if (same) same.show.push(id);
    else source.rules.push({ options, show: [id] });
  }
  return questions;
}

export function describeForm(form: FormSettings, props: Property[], title: Title, link: string): Json {
  const nameOf = (id: string) => (id === TITLE_QUESTION ? title.name : props.find((p) => p.id === id)?.name);
  return {
    link,
    title: form.title,
    ...(form.description ? { description: form.description } : {}),
    who_can_answer: form.access,
    ...(form.anonymous && form.access === "workspace" ? { anonymous: true } : {}),
    ...(form.notify.length ? { notify: form.notify.map((id) => userName(id) ?? id) } : {}),
    ...(form.submitText ? { submit_text: form.submitText } : {}),
    ...(form.doneTitle ? { confirmation_title: form.doneTitle } : {}),
    ...(form.doneBody ? { confirmation_body: form.doneBody } : {}),
    questions: form.questions.flatMap((q) => {
      const property = nameOf(q.id);
      if (!property) return [];
      const shownBy = form.questions.flatMap((s) => s.rules.filter((r) => r.show.includes(q.id) && r.options.length).map((r) => ({ s, r })));
      const [first] = shownBy;
      const options = props.find((p) => p.id === first?.s.id)?.options ?? [];
      return [
        {
          property,
          ...(q.label ? { label: q.label } : {}),
          ...(q.required ? { required: true } : {}),
          ...(q.description ? { description: q.description } : {}),
          ...(q.long ? { long_answer: true } : {}),
          ...(q.dropdown ? { dropdown: true } : {}),
          ...(q.max !== null ? { max_selections: q.max } : {}),
          ...(first
            ? {
                show_if: {
                  property: nameOf(first.s.id),
                  is: shownBy.filter(({ s }) => s.id === first.s.id).flatMap(({ r }) => r.options.flatMap((id) => options.find((o) => o.id === id)?.name ?? [])),
                },
              }
            : {}),
        },
      ];
    }),
  };
}
