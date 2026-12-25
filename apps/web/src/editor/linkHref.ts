// A link typed as "example.com" is kept as typed, and the browser reads it as a
// path on this server: clicked, it opened a page inside the app (a new window on
// the desktop, the page's own web view on iOS) instead of the site.

/** The address a link's href means: "example.com" → "https://example.com". */
export function withScheme(href: string): string {
  const v = href.trim();
  if (/^[a-z][a-z\d+.-]*:/i.test(v) || /^[/?#.]/.test(v)) return v; // has a scheme, or a path here
  if (/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(v)) return `mailto:${v}`;
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?([/?#].*)?$/i.test(v)) return `https://${v}`;
  return v;
}
