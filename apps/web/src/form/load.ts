import type { Answers, AskedForm } from "../../shared/dbform.ts";

// A form, from the server and back to it (server/forms.ts). Used by the app and
// by the page a form on the web gets, so it leans on nothing else of the app's.

export type FormState = { state: "loading" } | { state: "failed" } | { state: "missing" } | { state: "closed" } | { state: "signin" } | { state: "open"; form: AskedForm };
/** `page`: the row it made, when this person can open it. */
export type SubmitResult = { ok: true; page: string | null } | { ok: false; error: string; problems: Record<string, string> };

/** `preview`: in the builder, where a closed form still shows. */
export async function loadForm(id: string, preview = false): Promise<FormState> {
  try {
    const res = await fetch(`/form/${encodeURIComponent(id)}/data${preview ? "?preview=1" : ""}`, { cache: "no-store" });
    return res.ok ? ((await res.json()) as FormState) : { state: res.status === 404 ? "missing" : "failed" };
  } catch {
    return { state: "failed" };
  }
}

export async function submitForm(id: string, answers: Answers, files: Record<string, File[]>): Promise<SubmitResult> {
  const data = new FormData();
  data.set("answers", JSON.stringify(answers));
  for (const [question, list] of Object.entries(files)) for (const f of list) data.append(`file:${question}`, f, f.name);
  try {
    const res = await fetch(`/form/${encodeURIComponent(id)}/responses`, { method: "POST", body: data });
    const body = (await res.json().catch(() => ({}))) as { page?: string | null; error?: string; problems?: Record<string, string> };
    if (res.ok) return { ok: true, page: body.page ?? null };
    return { ok: false, error: body.error ?? "That didn't go through. Try again in a moment.", problems: body.problems ?? {} };
  } catch {
    return { ok: false, error: "There's no connection right now. Your answers are still here: try again in a moment.", problems: {} };
  }
}
