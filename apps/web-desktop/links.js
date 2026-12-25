// kestravault-pages:// links. Settings → Desktop app on a server links to
// kestravault-pages://connect?server=<that server's address>, which opens the
// app already pointed at it.

export const LINK_SCHEME = "kestravault-pages";

/**
 * The server address in a kestravault-pages://connect link, or null for any
 * other link (or a server that isn't plain http/https).
 * @param {string} link
 */
export function linkedServer(link) {
  try {
    const u = new URL(link);
    if (u.protocol !== `${LINK_SCHEME}:` || u.hostname !== "connect") return null;
    const server = new URL(u.searchParams.get("server") ?? "");
    return /^https?:$/.test(server.protocol) ? server.origin : null;
  } catch {
    return null;
  }
}

/**
 * Whether the link is kestravault-pages://switch, which the web app's Settings
 * uses to bring up the "Open a workspace" screen from inside the app.
 * @param {string} link
 */
export const isSwitchLink = (link) => link === `${LINK_SCHEME}://switch`;

/**
 * Windows and Linux pass the link as a command-line argument.
 * @param {string[]} argv
 */
export const linkInArgs = (argv) => argv.find((a) => a.startsWith(`${LINK_SCHEME}:`)) ?? null;
