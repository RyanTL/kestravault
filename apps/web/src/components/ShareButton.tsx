import { useEffect, useRef, useState } from "react";
import { Check, Link2, Lock, Users } from "lucide-react";
import { api, type Page, type User } from "../api";
import type { Workspace } from "../store";

export function inviteUrl(token: string): string {
  return `${location.origin}/invite/${token}`;
}

export function ShareButton({ page, user, ws }: { page: Page; user: User; ws: Workspace }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    addEventListener("mousedown", onDown, true);
    return () => removeEventListener("mousedown", onDown, true);
  }, [open]);

  const copy = async (what: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(what);
    setTimeout(() => setCopied(null), 1600);
  };

  return (
    <div className="share" ref={ref}>
      <button className="btn btn-ghost" onClick={() => setOpen((v) => !v)}>
        Share
      </button>
      {open && (
        <div className="popover share-pop">
          <div className="share-access">
            {page.private ? <Lock size={16} /> : <Users size={16} />}
            <div>
              <div>{page.private ? "Private to you" : "Everyone in the workspace"}</div>
              <div className="dim">
                {page.private
                  ? "Move it to Workspace from the ••• menu to collaborate."
                  : "Members can view, edit and comment in real time."}
              </div>
            </div>
          </div>
          {!page.private && (
            <div className="share-members">
              {ws.members.map((m) => (
                <div key={m.id} className="share-member">
                  <span className="avatar" style={{ background: m.color }}>
                    {m.name[0]?.toUpperCase()}
                  </span>
                  <span className="grow">
                    {m.name}
                    {m.id === user.id && <span className="dim"> (you)</span>}
                  </span>
                  <span className="dim">{m.role === "owner" ? "Owner" : "Can edit"}</span>
                </div>
              ))}
            </div>
          )}
          <div className="share-actions">
            <button className="btn btn-ghost" onClick={() => void copy("link", location.href)}>
              {copied === "link" ? <Check size={14} /> : <Link2 size={14} />} Copy page link
            </button>
            {user.role === "owner" && (
              <button
                className="btn btn-primary"
                onClick={async () => {
                  const { token } = await api.post<{ token: string }>("/api/invites");
                  await copy("invite", inviteUrl(token));
                }}
              >
                {copied === "invite" ? "Invite link copied" : "Copy invite link"}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
