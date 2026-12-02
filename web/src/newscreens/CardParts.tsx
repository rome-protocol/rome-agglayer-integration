import { ImageIcon } from "./icons";
import { shortAddress } from "./model";

/** A wallet's chip: its name (when it has one) and its short address, with the connected dot. */
export function WalletChip({ address, name }: { address: string; name?: string | null | undefined }) {
  return <span className="sg-chip static">{name ? <span className="w">{name} · </span> : ""}{shortAddress(address)}<i /></span>;
}

export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
export const MAX_BYTES = 256 * 1024;
/** The refusal for an image the logo cannot take, or null when it can be taken. */
export function imageProblem(f: { type: string; size: number }, max: number = MAX_BYTES): string | null {
  if (!IMAGE_TYPES.includes(f.type)) return "Use a PNG, JPEG, WebP or GIF image.";
  if (f.size > max) return `The image is larger than ${Math.floor(max / 1024)} KB.`;
  return null;
}

export interface PickedFile { name: string; size: number }
const PICK_THEN_ADD = "Pick the image, then press Add logo.";

/** The logo's slot in a row: Optional and Add image, or the picked file and Change. One image for the token. Picking only keeps the image: on the setup card it is signed and sent as the run's own logo step, once the setup is begun; elsewhere when the person presses Add logo. */
export function LogoSlot({ file, onChoose, disabled = false, hint = PICK_THEN_ADD }: { file: PickedFile | null; onChoose: (f: File | null) => void; disabled?: boolean; /** The line under the slot: what happens to the image. The card says it is its own step of the run; the places with an Add logo button say to press it. */ hint?: string }) {
  // Out of sight with the screen-reader class, not `hidden`: a hidden input cannot take the focus, so the logo could not be picked from the keyboard. The label shows the focus (screens.css).
  const input = <input type="file" className="sg-sr" accept={IMAGE_TYPES.join(",")} disabled={disabled} onChange={(e) => { onChoose(e.target.files?.[0] ?? null); e.target.value = ""; }} />;
  return (
    <>
      {file ? (
        <span className="sg-slot"><span className="sg-opt">{file.name} · {Math.max(1, Math.ceil(file.size / 1024))} KB</span><label className="sg-linkbtn">Change{input}</label></span>
      ) : (
        <span className="sg-slot"><span className="sg-opt">Optional</span><label className="sg-ghost sg-small"><ImageIcon size={14} />&nbsp;Add image{input}</label></span>
      )}
      <small className="sg-slot-hint">{hint}</small>
    </>
  );
}
