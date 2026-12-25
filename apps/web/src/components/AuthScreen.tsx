import { useEffect, useState } from "react";
import { api, type User } from "../api";
import { inIosApp, switchServer } from "../iosApp";

type Mode = "setup" | "login" | "invite" | "reset" | "forgot";

// On a phone, focusing a field on load would pop the keyboard up over the form before you've read it.
const autoFocus = !matchMedia("(pointer: coarse)").matches;

export function AuthScreen(props: {
  mode: Mode;
  inviteToken?: string;
  resetToken?: string;
  workspaceName: string;
  onAuthed: (user: User) => void;
  /** The server's auth state changed under us (e.g. someone else finished setup). */
  onStale: () => void;
}) {
  const [mode, setMode] = useState<Mode>(props.mode);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [inviteValid, setInviteValid] = useState<boolean | null>(null);
  const [confirmPw, setConfirmPw] = useState("");
  /** Who the reset link is for; `false` once it's known not to work. */
  const [resetFor, setResetFor] = useState<{ email: string; name: string } | false | null>(null);

  useEffect(() => {
    if (props.mode === "reset" && props.resetToken)
      void api
        .get<{ valid: boolean; email?: string; name?: string }>(`/api/auth/reset/${props.resetToken}`)
        .then((r) => setResetFor(r.valid ? { email: r.email ?? "", name: r.name ?? "" } : false))
        .catch(() => setResetFor(false));
  }, [props.mode, props.resetToken]);

  useEffect(() => {
    if (props.mode === "invite" && props.inviteToken)
      void api
        .get<{ valid: boolean }>(`/api/auth/invite/${props.inviteToken}`)
        .then((r) => setInviteValid(r.valid))
        .catch(() => setInviteValid(false));
  }, [props.mode, props.inviteToken]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (mode === "reset" && password !== confirmPw) {
      setError("The two passwords don't match.");
      return;
    }
    setBusy(true);
    try {
      if (mode === "reset") {
        const res = await api.post<{ user: User }>("/api/auth/reset", { token: props.resetToken, password });
        props.onAuthed(res.user);
        return;
      }
      const url = mode === "setup" ? "/api/auth/setup" : mode === "invite" ? "/api/auth/signup" : "/api/auth/login";
      const res = await api.post<{ user: User }>(url, {
        name,
        email,
        password,
        workspaceName,
        invite: props.inviteToken,
      });
      props.onAuthed(res.user);
    } catch (err) {
      if (mode === "setup" && (err as Error).message.includes("already set up")) {
        // Another window or person created the owner first: switch to log in.
        setMode("login");
        setError("This workspace already has an owner. Log in instead.");
        props.onStale();
        return;
      }
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const title =
    mode === "setup"
      ? "Set up your workspace"
      : mode === "invite"
        ? `Join ${props.workspaceName}`
        : mode === "reset"
          ? "Set a new password"
          : mode === "forgot"
            ? "Forgot your password?"
            : `Log in to ${props.workspaceName}`;

  if (mode === "forgot")
    return (
      <div className="auth">
        <div className="auth-card">
          <img src="/favicon.svg" alt="" className="auth-logo" />
          <h1>{title}</h1>
          <p className="auth-sub">
            Ask the owner of {props.workspaceName} for a password reset link. They make one in{" "}
            <strong>Settings → Members</strong>, next to your name. It works once, for 24 hours.
          </p>
          <p className="auth-sub">
            Are you the owner? On the server, run <code>./kv reset-password you@example.com</code> in the folder you
            installed KestraVault in, then open the link it prints.
          </p>
          <button type="button" className="auth-link" onClick={() => setMode("login")}>
            Back to log in
          </button>
        </div>
      </div>
    );

  if (mode === "reset" && resetFor === false)
    return (
      <div className="auth">
        <div className="auth-card">
          <img src="/favicon.svg" alt="" className="auth-logo" />
          <h1>{title}</h1>
          <div className="auth-error">
            This reset link is invalid, already used, or expired. Ask the workspace owner for a new one.
          </div>
          <a className="auth-link" href="/">
            Go to log in
          </a>
        </div>
      </div>
    );

  return (
    <div className="auth">
      <form className="auth-card" onSubmit={submit}>
        <img src="/favicon.svg" alt="" className="auth-logo" />
        <h1>{title}</h1>
        {mode === "setup" && (
          <p className="auth-sub">You're the first one here, so you'll be the owner. Invite your team after.</p>
        )}
        {mode === "reset" && resetFor && (
          <p className="auth-sub">
            For <strong>{resetFor.email}</strong>. Your other devices will be signed out.
          </p>
        )}
        {mode === "invite" && inviteValid === false && (
          <div className="auth-error">This invite link is invalid or has already been used.</div>
        )}
        {mode === "setup" && (
          <label>
            Workspace name
            <input value={workspaceName} onChange={(e) => setWorkspaceName(e.target.value)} placeholder="Acme Inc." />
          </label>
        )}
        {(mode === "setup" || mode === "invite") && (
          <label>
            Your name
            <input value={name} onChange={(e) => setName(e.target.value)} required autoFocus={autoFocus} />
          </label>
        )}
        {mode !== "reset" && (
          <label>
            Email
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus={autoFocus && mode === "login"} />
          </label>
        )}
        {mode === "reset" && resetFor && (
          // Lets a password manager save the new password under the right account.
          <input type="email" value={resetFor.email} autoComplete="username" readOnly hidden />
        )}
        <label>
          {mode === "reset" ? "New password" : "Password"}
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={mode === "login" ? 1 : 8}
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            autoFocus={autoFocus && mode === "reset"}
          />
        </label>
        {mode === "reset" && (
          <label>
            Confirm new password
            <input
              type="password"
              value={confirmPw}
              onChange={(e) => setConfirmPw(e.target.value)}
              required
              minLength={8}
              autoComplete="new-password"
            />
          </label>
        )}
        {error && <div className="auth-error">{error}</div>}
        <button
          className="btn btn-primary auth-submit"
          disabled={busy || (mode === "invite" && inviteValid === false) || (mode === "reset" && !resetFor)}
        >
          {busy ? "…" : mode === "login" ? "Continue" : mode === "reset" ? "Set password and log in" : "Create account"}
        </button>
        {mode === "login" && (
          <button type="button" className="auth-link" onClick={() => setMode("forgot")}>
            Forgot password?
          </button>
        )}
        {mode === "invite" && (
          <button type="button" className="auth-link" onClick={() => setMode("login")}>
            Already have an account? Log in
          </button>
        )}
        {inIosApp() && (
          <button type="button" className="auth-link" onClick={switchServer}>
            Use a different server
          </button>
        )}
      </form>
    </div>
  );
}
