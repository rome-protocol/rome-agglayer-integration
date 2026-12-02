// A logo for a token that is already set up: the same picker, the same signature and the same upload as the setup's own Add logo, offered on the token's card while the token has no logo and the connected wallet is the one that began the setup.
import { useEffect, useState } from "react";
import { config } from "../app/config";
import { LogoSlot, imageProblem, type PickedFile } from "../newscreens/CardParts";
import { explain } from "../wallet/errors";
import { ErrorNote } from "../newscreens/ErrorNote";
import type { ErrorView } from "../errors/view";
import { sayRow } from "../errors/classes";
import { uploadLogoWhenKnown, type SetupAnswer } from "./api";
import type { SetupCtx } from "./run";

type Open = Extract<SetupAnswer, { open: true }>;

/** Said when the wallet's prompt is closed or refused (the table's A1): the image stays picked, and the button asks again. */
export const WALLET_DID_NOT_SIGN = sayRow("A1") ?? "";

/** Whether the adapter has a stored logo: true or false from the API's own answer (404 is none), null when it cannot be told. */
export async function readHasLogo(adapter: string, f: typeof fetch = fetch): Promise<boolean | null> {
  try {
    const res = await f(`${config.apiBase}/v1/logos/requester/${adapter}`, { cache: "no-store" });
    if (res.ok) return true;
    return res.status === 404 ? false : null;
  } catch { return null; }
}

export interface AddLogoProps {
  /** The token the setup made, and the steps' answer for the wallet that began it (its kind decides the signature). */
  adapter: string; answer: Open; wallet: string; rome: SetupCtx["rome"];
  /** For a test: the read of the stored logo. */
  read?: typeof readHasLogo;
}

/** The logo row for a finished setup. It shows nothing while the logo is being checked, when one exists, or when the API takes none; else the picker and the Add logo button. */
export function AddLogo({ adapter, answer, wallet, rome, read = readHasLogo }: AddLogoProps) {
  const [has, setHas] = useState<boolean | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [state, setState] = useState<"idle" | "sending" | "added">("idle");
  const [error, setError] = useState<string | null>(null);
  const [errorView, setErrorView] = useState<ErrorView | null>(null);
  useEffect(() => {
    let live = true;
    setHas(null); setFile(null); setState("idle"); setError(null); setErrorView(null);
    void read(adapter).then((h) => { if (live) setHas(h); });
    return () => { live = false; };
  }, [adapter]);
  if (answer.logoUpload !== true || has !== false) return null;
  const picked: PickedFile | null = file && { name: file.name, size: file.size };
  const choose = (f: File | null) => {
    const why = f ? imageProblem(f, answer.logoMaxBytes) : null;
    if (why) { setError(why); setErrorView(null); return; }
    setError(null); setErrorView(null);
    setFile(f);
  };
  const send = async () => {
    if (!file) return;
    setState("sending"); setError(null); setErrorView(null);
    try {
      const { signLogo } = await import("./run");
      const body = await signLogo({ answer, wallet, rome }, adapter, new Uint8Array(await file.arrayBuffer()));
      await uploadLogoWhenKnown(adapter, body);
      setState("added");
    } catch (e) {
      setState("idle");
      console.error(e);
      const view = explain(e, { lane: answer.wallet, where: "logo" });
      setError(view.message); setErrorView(view);
    }
  };
  if (state === "added") return <div className="sg-su-addlogo"><img alt="" className="sg-su-addlogo-img" src={`${config.apiBase}/v1/logos/requester/${adapter}`} /><p className="sg-note" role="status">Logo added.</p></div>;
  return (
    <div className="sg-su-addlogo">
      <dl className="sg-su-logorow">
        <div><dt>Logo</dt><dd><LogoSlot file={picked} onChoose={choose} disabled={state === "sending"} /></dd></div>
        {file && <div><dd><button type="button" className="sg-ghost sg-small" disabled={state === "sending"} aria-busy={state === "sending" || undefined} onClick={() => void send()}>Add logo</button></dd></div>}
      </dl>
      {error && <ErrorNote view={errorView} fallback={error} className="sg-warn" onRetry={file ? () => void send() : undefined} />}
    </div>
  );
}
