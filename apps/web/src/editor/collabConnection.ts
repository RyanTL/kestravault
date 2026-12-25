import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import type * as Y from "yjs";
import { docToken } from "../../shared/docversion.ts";

export interface CollabConnection {
  provider: HocuspocusProvider;
  wsProvider: HocuspocusProviderWebsocket;
  destroy: () => void;
}

/**
 * Connect a Y.Doc to the server over a socket of its own, with an explicit
 * timeout and capped backoff so a hung Tailscale/sleep socket can't stall it.
 *
 * Hocuspocus only attaches a provider by itself when it makes the socket. Given
 * one, it must be attached here: without that the socket opens but nothing is
 * ever sent, and edits stay on this device.
 */
export function openCollab(opts: { url: string; name: string; doc: Y.Doc; maxDelay: number; connect?: boolean }): CollabConnection {
  const wsProvider = new HocuspocusProviderWebsocket({
    url: opts.url,
    autoConnect: opts.connect ?? true,
    timeout: 10_000,
    maxDelay: opts.maxDelay,
  });
  const provider = new HocuspocusProvider({
    websocketProvider: wsProvider,
    name: opts.name,
    document: opts.doc,
    token: docToken(), // auth is the httpOnly session cookie; the token says which blocks this app knows
  });
  provider.attach();
  return {
    provider,
    wsProvider,
    destroy: () => {
      provider.destroy();
      wsProvider.destroy();
    },
  };
}
