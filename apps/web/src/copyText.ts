/** Copy text, falling back to execCommand where the Clipboard API is missing (plain http). */
export function copyText(text: string) {
  if (navigator.clipboard && isSecureContext) return void navigator.clipboard.writeText(text);
  const el = document.createElement("textarea");
  el.value = text;
  el.style.position = "fixed";
  el.style.opacity = "0";
  document.body.appendChild(el);
  el.select();
  document.execCommand("copy");
  el.remove();
}
