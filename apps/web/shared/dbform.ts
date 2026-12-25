import type { PropertyType, SelectOption } from "./dbschema.ts";
import { isChoice } from "./dbschema.ts";
import { isDateText } from "./dbdate.ts";

// ── Form views ───────────────────────────────────────────────────────────────
// forms: a view of a database that asks questions, one per property,
// and makes a row of each response. The settings live in the view's config
// (`form`); this file is what the server, the app and the page people fill out
// on the web all share: which questions show, and whether an answer will do.

/** The row's name, as a question. */
export const TITLE_QUESTION = "title";

export const FORM_ACCESS = ["workspace", "web", "closed"] as const;
/** Who can fill it out: people in the workspace, anyone with the link, or nobody. */
export type FormAccess = (typeof FORM_ACCESS)[number];

export const SUBMIT_COLORS = ["default", "gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"] as const;
export type SubmitColor = (typeof SUBMIT_COLORS)[number];

/** Conditional logic: when the answer has any of `options`, the questions in `show` appear. */
export interface FormRule {
  options: string[];
  show: string[];
}

export interface FormQuestion {
  /** The property it fills in, or "title" for the row's name. */
  id: string;
  /** The question's own words; null follows the property's name. */
  label: string | null;
  required: boolean;
  /** Help under the question; null for none, "" for one that's still to be written. */
  description: string | null;
  /** A text answer with room for several lines. */
  long: boolean;
  /** Options in a dropdown rather than listed. */
  dropdown: boolean;
  /** How many options, people or pages can be picked; null for any number. */
  max: number | null;
  rules: FormRule[];
}

export interface FormSettings {
  title: string;
  description: string;
  icon: string | null;
  cover: string | null;
  questions: FormQuestion[];
  access: FormAccess;
  /** Leave out who responded (always so for a form on the web). */
  anonymous: boolean;
  /** Members told about each response, in their Inbox. */
  notify: string[];
  submitText: string;
  submitColor: SubmitColor;
  doneTitle: string;
  doneBody: string;
}

export const DEFAULT_FORM: FormSettings = {
  title: "",
  description: "",
  icon: null,
  cover: null,
  questions: [],
  access: "workspace",
  anonymous: false,
  notify: [],
  submitText: "",
  submitColor: "default",
  doneTitle: "",
  doneBody: "",
};
export const SUBMIT_TEXT = "Submit";
export const DONE_TITLE = "Thank you!";
export const DONE_BODY = "Your response has been submitted successfully.";

export const newQuestion = (id: string, over: Partial<FormQuestion> = {}): FormQuestion => ({ id, label: null, required: false, description: null, long: false, dropdown: false, max: null, rules: [], ...over });

export const MAX_QUESTIONS = 100;
/** Files a question takes, and how big each can be. */
export const MAX_ANSWER_FILES = 10;
export const MAX_ANSWER_FILE_BYTES = 10 * 1024 * 1024;
/** Everything one response sends. */
export const MAX_RESPONSE_BYTES = 30 * 1024 * 1024;

const ASKABLE: PropertyType[] = ["text", "number", "select", "multi_select", "status", "date", "checkbox", "person", "files", "url", "email", "phone", "place", "relation"];
/** Property types a person can answer (the others are filled in by themselves). */
export const isAskable = (type: PropertyType): boolean => ASKABLE.includes(type);
/** Types whose answers would show the workspace's people or pages: left out of a form on the web. */
export const isInsideOnly = (type: PropertyType | "title"): boolean => type === "person" || type === "relation";
/** Types that take several picks. */
export const isManyPick = (type: PropertyType | "title"): boolean => type === "multi_select" || type === "person" || type === "relation";

/** Accept stored form settings of any shape and return well-formed ones. */
export function cleanForm(input: unknown): FormSettings {
  const f = (input && typeof input === "object" ? input : {}) as Partial<Record<keyof FormSettings, unknown>>;
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
  const ids = (v: unknown, max: number) => [...new Set((Array.isArray(v) ? v : []).filter((x): x is string => typeof x === "string" && !!x && x.length <= 64))].slice(0, max);
  const seen = new Set<string>();
  const questions = (Array.isArray(f.questions) ? f.questions : []).flatMap((raw: unknown): FormQuestion[] => {
    const q = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof FormQuestion, unknown>>;
    const id = text(q.id, 64);
    if (!id || seen.has(id) || seen.size >= MAX_QUESTIONS) return [];
    seen.add(id);
    const rules = (Array.isArray(q.rules) ? q.rules : []).slice(0, 20).map((r: unknown) => {
      const rule = (r && typeof r === "object" ? r : {}) as Partial<Record<keyof FormRule, unknown>>;
      return { options: ids(rule.options, 100), show: ids(rule.show, MAX_QUESTIONS).filter((s) => s !== id) };
    });
    return [
      {
        id,
        label: typeof q.label === "string" ? q.label.slice(0, 500) : null,
        required: q.required === true,
        description: typeof q.description === "string" ? q.description.slice(0, 2000) : null,
        long: q.long === true,
        dropdown: q.dropdown === true,
        max: typeof q.max === "number" && Number.isInteger(q.max) && q.max > 0 ? Math.min(q.max, 100) : null,
        rules,
      },
    ];
  });
  const image = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 2000) : null);
  return {
    title: text(f.title, 300),
    description: text(f.description, 5000),
    icon: image(f.icon),
    cover: image(f.cover),
    questions,
    access: FORM_ACCESS.includes(f.access as FormAccess) ? (f.access as FormAccess) : "workspace",
    anonymous: f.anonymous === true,
    notify: ids(f.notify, 50),
    submitText: text(f.submitText, 60),
    submitColor: SUBMIT_COLORS.includes(f.submitColor as SubmitColor) ? (f.submitColor as SubmitColor) : "default",
    doneTitle: text(f.doneTitle, 300),
    doneBody: text(f.doneBody, 5000),
  };
}

// ── What a respondent gets ───────────────────────────────────────────────────

export interface AskedQuestion {
  id: string;
  type: PropertyType | "title";
  label: string;
  required: boolean;
  description: string;
  long: boolean;
  dropdown: boolean;
  max: number | null;
  rules: FormRule[];
  /** Options, people or pages to pick from. */
  choices: { id: string; name: string; color?: SelectOption["color"]; icon?: string | null }[];
}

export interface AskedForm {
  id: string;
  title: string;
  description: string;
  icon: string | null;
  cover: string | null;
  questions: AskedQuestion[];
  submitText: string;
  submitColor: SubmitColor;
  doneTitle: string;
  doneBody: string;
  /** Who the response will be from; null when nobody's name goes with it. */
  as: { id: string; name: string } | null;
}

/** An answer: text, a number as typed, a date value, true, or what was picked. Files travel beside the answers. */
export type Answer = string | number | boolean | string[] | null | undefined;
export type Answers = Record<string, Answer>;

export const isEmptyAnswer = (a: Answer): boolean => a === null || a === undefined || a === false || (typeof a === "string" && !a.trim()) || (Array.isArray(a) && !a.length);

/**
 * The questions to show for the answers so far. A question some rule shows is
 * hidden until one does, and a hidden question's own rules don't count.
 */
export function shownQuestions<Q extends { id: string; rules: FormRule[] }>(questions: Q[], answers: Answers): Q[] {
  const byId = new Map(questions.map((q) => [q.id, q]));
  const showing = new Map<string, { by: string; options: string[] }[]>();
  for (const q of questions) for (const r of q.rules) for (const id of r.show) if (r.options.length && byId.has(id)) showing.set(id, [...(showing.get(id) ?? []), { by: q.id, options: r.options }]);
  const known = new Map<string, boolean>();
  const shows = (id: string): boolean => {
    const had = known.get(id);
    if (had !== undefined) return had;
    known.set(id, false); // two that show each other: neither, unless something else shows one
    const rules = showing.get(id);
    const on =
      !rules ||
      rules.some(({ by, options }) => {
        const a = answers[by];
        const picked = Array.isArray(a) ? a : typeof a === "string" ? [a] : [];
        return options.some((o) => picked.includes(o)) && shows(by);
      });
    known.set(id, on);
    return on;
  };
  return questions.filter((q) => shows(q.id));
}

/** What's wrong with an answer, in words for the person answering, or null. `files`: how many files came with it. */
export function answerProblem(q: Pick<AskedQuestion, "type" | "required" | "max" | "choices">, answer: Answer, files = 0): string | null {
  if (q.type === "files") {
    if (files > MAX_ANSWER_FILES) return `Choose up to ${MAX_ANSWER_FILES} files`;
    return q.required && !files ? REQUIRED : null;
  }
  if (isEmptyAnswer(answer)) return q.required ? REQUIRED : null;
  const text = typeof answer === "string" ? answer.trim() : "";
  switch (q.type) {
    case "number":
      return typeof answer === "number" ? null : text && Number.isFinite(Number(text.replace(/,/g, ""))) ? null : "Enter a number";
    case "email":
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) ? null : "Enter an email address, like ana@example.com";
    case "url":
      return isWebAddress(text) ? null : "Enter a link, like example.com";
    case "phone":
      return /\d/.test(text) ? null : "Enter a phone number";
    case "date": {
      const [start = "", end] = text.split("/");
      return isDateText(start) && (end === undefined || isDateText(end)) ? null : "Choose a date";
    }
    case "checkbox":
      return typeof answer === "boolean" ? null : "Check the box or leave it";
    case "title":
    case "place":
    case "text":
      return typeof answer === "string" ? null : "Enter some text";
    default: {
      const picked = Array.isArray(answer) ? answer : [answer];
      if (picked.some((id) => !q.choices.some((c) => c.id === id))) return "Choose from the list";
      const max = isManyPick(q.type) ? q.max : 1;
      return max !== null && picked.length > max ? `Choose up to ${max}` : null;
    }
  }
}
export const REQUIRED = "This question is required";

/** "example.com" as the address it means. */
export const fullAddress = (text: string): string => (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text) ? text : `https://${text}`);

function isWebAddress(text: string): boolean {
  if (/\s/.test(text)) return false;
  try {
    const u = new URL(fullAddress(text));
    return (u.protocol === "https:" || u.protocol === "http:") && u.hostname.includes(".");
  } catch {
    return false;
  }
}

/** Whether a question of this type can have conditional logic: one with options to answer with. */
export const canBranch = (type: PropertyType | "title"): boolean => type !== "title" && isChoice(type);
