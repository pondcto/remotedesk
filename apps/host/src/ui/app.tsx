import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { formatDeviceId, PERMISSION_LABELS, type Permissions } from "@remotemorrow/protocol";
import type { SessionView } from "../sessions.ts";
import type { UiAction, UiResult, UiState } from "./state.ts";

declare const host: { act(action: UiAction): Promise<UiResult>; onState(handler: (state: UiState) => void): void };
const act = (action: UiAction) => host.act(action);

function useNow(every = 500): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [every]);
  return now;
}
const left = (until: number, now: number) => Math.max(0, Math.ceil((until - now) / 1000));
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

function Toggle({ label, hint, on, onChange }: { label: string; hint?: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="toggle">
      <input type="checkbox" role="switch" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span className="track" />
      <span><b>{label}</b>{hint && <small>{hint}</small>}</span>
    </label>
  );
}

function Form({ children, submit, action }: { children: ReactNode; submit: string; action: (data: FormData) => Promise<UiResult> }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    const result = await action(data);
    setBusy(false);
    if (!result.ok) setError(result.error);
  }
  return (
    <form onSubmit={onSubmit}>
      {children}
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" disabled={busy}>{busy ? "Please wait..." : submit}</button>
    </form>
  );
}

function Pair({ server }: { server: string }) {
  return (
    <section className="card">
      <h2>Pair this computer</h2>
      <p>Sign in at <button className="link" onClick={() => act({ type: "open", what: "website" })}>{new URL(server).host}</button>, choose <b>Add Device</b>, and enter the code shown there.</p>
      <Form submit="Pair computer" action={(d) => act({ type: "pair", code: String(d.get("code")) })}>
        <label className="field">Provisioning code<input name="code" className="code" inputMode="numeric" autoComplete="off" placeholder="000-000-000" maxLength={17} autoFocus required /></label>
      </Form>
    </section>
  );
}

function PinForm({ onDone, skip }: { onDone: () => void; skip: string }) {
  return (
    <section className="card">
      <h2>Unattended access PIN</h2>
      <p>With a PIN you can connect when nobody is here to press Allow. The PIN is checked on this computer and is never stored on the website.</p>
      <Form submit="Save PIN" action={async (d) => {
        if (d.get("pin") !== d.get("again")) return { ok: false, error: "The two PINs don't match." };
        const result = await act({ type: "pin.set", pin: String(d.get("pin")) });
        if (result.ok) onDone();
        return result;
      }}>
        <label className="field">PIN (6 to 12 digits)<input name="pin" type="password" inputMode="numeric" pattern="\d{6,12}" title="6 to 12 digits" autoFocus required /></label>
        <label className="field">Repeat PIN<input name="again" type="password" inputMode="numeric" required /></label>
        <button type="button" onClick={onDone}>{skip}</button>
      </Form>
    </section>
  );
}

function AccessCode({ state }: { state: UiState }) {
  const now = useNow();
  const { accessCode } = state;
  const seconds = accessCode ? left(Date.parse(accessCode.expiresAt), now) : 0;
  return (
    <section className="card">
      <h2>Quick connect</h2>
      {accessCode && seconds > 0 ? (
        <>
          <div className="big-code">{accessCode.code.slice(0, 3)} {accessCode.code.slice(3)}</div>
          <p>Works once, for {clock(seconds)}. You still have to press Allow when they connect. Only give it to someone you trust.</p>
          <button onClick={() => act({ type: "code.revoke" })}>Cancel code</button>
        </>
      ) : (
        <>
          <p>Let someone without an account connect once, for example to help you.</p>
          <button disabled={!state.online} onClick={() => act({ type: "code.create" })}>Create access code</button>
        </>
      )}
    </section>
  );
}

function SessionCard({ session }: { session: SessionView }) {
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [session.chat.length]);
  const can = (Object.keys(session.permissions) as (keyof Permissions)[]).filter((k) => session.permissions[k]);
  return (
    <section className="card live">
      <div className="row"><h2><i className="dot on" />{session.by}</h2><button className="danger" onClick={() => act({ type: "end", sessionId: session.id })}>Disconnect</button></div>
      <small>{session.username ?? "Connected with an access code"}{session.recording && " - recording the screen"}</small>
      <p className="caps">{can.length ? can.map((k) => PERMISSION_LABELS[k]).join(", ") : "View only"}</p>
      <div className="chat" ref={log}>{session.chat.map((c, i) => <div key={i} className={c.mine ? "mine" : ""}>{c.text}</div>)}</div>
      <form className="row" onSubmit={(e) => {
        e.preventDefault();
        const input = e.currentTarget.elements.namedItem("text") as HTMLInputElement;
        if (input.value.trim()) void act({ type: "chat", sessionId: session.id, text: input.value });
        input.value = "";
      }}><input name="text" placeholder={`Message ${session.by}`} aria-label="Message" maxLength={2000} autoComplete="off" /><button>Send</button></form>
    </section>
  );
}

function Main({ state }: { state: UiState }) {
  const [editing, setEditing] = useState(false);
  const { paired } = state;
  const missing = state.permissions && (!state.permissions.screen || !state.permissions.accessibility);
  return (
    <main>
      <header><img src="static/icon.png" alt="" width={36} height={36} /><div><h1>RemoteMorrow Host</h1><small>
        {!paired ? "Not paired" : state.paused ? "Paused" : state.online ? <><i className="dot on" />Online</> : <><i className="dot" />Connecting to {new URL(state.server).host}...</>}
      </small></div></header>
      {!paired ? <Pair server={state.server} /> : state.offerPin || editing ? (
        <PinForm skip={state.offerPin ? "Skip for now" : "Cancel"} onDone={() => { setEditing(false); void act({ type: "pin.skip" }); }} />
      ) : (
        <>
          {state.sessions.map((s) => <SessionCard key={s.id} session={s} />)}
          {missing && (
            <section className="card warn">
              <h2>macOS needs your permission</h2>
              {!state.permissions!.screen && <button onClick={() => act({ type: "open", what: "screen-settings" })}>Allow screen recording</button>}
              {!state.permissions!.accessibility && <button onClick={() => act({ type: "open", what: "accessibility-settings" })}>Allow mouse and keyboard control</button>}
            </section>
          )}
          <section className="card">
            <h2>{paired.name}</h2>
            <small>ID {formatDeviceId(paired.publicId)} - owned by {paired.owner}</small>
            <Toggle label="Accept connections" on={!state.paused} onChange={(on) => act({ type: "pause", on: !on })} />
            <Toggle label="Unattended access" hint={!state.unattended ? "Every connection needs someone here to press Allow." : state.service ? "A PIN lets you in when nobody is here, also after a restart, before anyone signs in to Windows." : "A PIN lets you in when nobody is here."} on={state.unattended}
              onChange={(on) => (on ? setEditing(true) : void act({ type: "pin.clear" }))} />
            {state.unattended && <button className="link" onClick={() => setEditing(true)}>Change PIN</button>}
            {state.service ? <small>Starts with Windows, before anyone signs in.</small> : <Toggle label="Start when I sign in" on={state.launchAtLogin} onChange={(on) => act({ type: "login", on })} />}
          </section>
          <AccessCode state={state} />
          <footer><small>Version {state.version}</small><button className="link" onClick={() => { if (confirm("Unpair this computer? It will disappear from your dashboard.")) void act({ type: "unpair" }); }}>Unpair this computer</button></footer>
        </>
      )}
    </main>
  );
}

function Prompt({ state, id }: { state: UiState; id: string }) {
  const now = useNow(250);
  const prompt = state.prompts.find((p) => p.sessionId === id);
  const [allowed, setAllowed] = useState<Permissions | null>(null);
  const [opened] = useState(Date.now);
  if (!prompt) return null;
  const { requester } = prompt;
  const current = allowed ?? prompt.permissions;
  const offered = (Object.keys(prompt.permissions) as (keyof Permissions)[]).filter((k) => prompt.permissions[k]);
  const who = { owner: "Signed in to the account that owns this computer", shared: "Has shared access to this computer", guest: "Used an access code, without an account" }[requester.kind];
  // The window can appear under a click meant for something else, so it waits a moment before accepting one.
  const settled = now - opened > 800;
  const answer = (allow: boolean) => act({ type: "answer", sessionId: id, allow, permissions: current });
  return (
    <main className="prompt">
      <h1>{requester.name} wants to connect</h1>
      <p>{requester.username && <>Username: {requester.username}<br /></>}{who}<br />From {requester.ip}</p>
      <section className="card"><small>Security code. It must match the one on their screen.</small><div className="big-code">{prompt.code.slice(0, 3)} {prompt.code.slice(3)}</div></section>
      <fieldset><legend>They will be able to</legend>
        <label><input type="checkbox" checked disabled /> See this screen</label>
        {offered.map((k) => <label key={k}><input type="checkbox" checked={current[k]} onChange={(e) => setAllowed({ ...current, [k]: e.target.checked })} /> {PERMISSION_LABELS[k].replace(" (Optional)", "")}</label>)}
      </fieldset>
      <div className="row"><button onClick={() => answer(false)}>Decline ({left(prompt.deadline, now)}s)</button><button className="primary" disabled={!settled} onClick={() => answer(true)}>Allow</button></div>
    </main>
  );
}

function Banner({ state }: { state: UiState }) {
  const names = state.sessions.map((s) => s.by).join(", ");
  return (
    <div className="banner">
      <i className="dot on" /><span>Remote Session Active - Connected by {names}{state.sessions.some((s) => s.recording) && " (recording)"}</span>
      <button onClick={() => act({ type: "open", what: "main" })}>Open</button>
      <button className="danger" onClick={() => state.sessions.forEach((s) => void act({ type: "end", sessionId: s.id }))}>Disconnect</button>
    </div>
  );
}

function App() {
  const [state, setState] = useState<UiState | null>(null);
  useEffect(() => host.onState(setState), []);
  const [view, id] = location.hash.slice(1).split("/");
  if (!state) return null;
  if (view === "prompt") return <Prompt state={state} id={id ?? ""} />;
  if (view === "banner") return <Banner state={state} />;
  return <Main state={state} />;
}

document.body.className = location.hash.slice(1).split("/")[0] ?? "";
createRoot(document.getElementById("root")!).render(<App />);
