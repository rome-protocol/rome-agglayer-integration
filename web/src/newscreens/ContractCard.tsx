import type { ChainView } from "../app/api";
import type { CodeFacts, MessageView } from "../messages/api";
import { codeLines, lastSeen, newestOf, readyCount, type SeenChain } from "../messages/contractModel";
import { countLabel } from "../history/counts";
import { OutIcon } from "./icons";
import { ChainMark } from "./Marks";
import { chainRefOf, explorerOf, shortAddress } from "./model";
import { CopyAddress } from "./OnRome";
import { Tip } from "./Tip";

/** The note on the handler line: a fact about the bytes, never a promise. */
const PROXY_NOTE = "A contract behind a proxy may not show it.";

/** One chain of the card: the chain's mark and name, what its own code says (when it was read), and the explorer link to the address. */
function ChainRow({ seen, chain, address, facts }: { seen: SeenChain; chain: ChainView | undefined; address: string; facts: CodeFacts | null }) {
  const { contract, handler } = codeLines(facts);
  const base = explorerOf(chain);
  const name = chain ? chainRefOf(chain).name : seen.name;
  return (
    <li className="sg-ccard-chain">
      <ChainMark chain={chain ? chainRefOf(chain) : { kind: "agglayer", name }} size={20} />
      <span className="name">{name}</span>
      {(contract || handler) && (
        <span className="says">
          {contract}{contract && handler && " · "}{handler && <Tip text={PROXY_NOTE} cue align="end" focusable><span>{handler}</span></Tip>}
        </span>
      )}
      {base && <a className="out" href={`${base}/address/${address}`} target="_blank" rel="noopener noreferrer" aria-label={`Open the address on ${name} in the explorer`}><OutIcon size={13} /></a>}
    </li>
  );
}

/**
 * The Look up card (messagesScreens): the address, each chain it is on with what that chain's code says, how many messages went from it and to it, the last one, and how many are ready to claim.
 * Facts only. `chains` are the rows' chains (where the address was seen) or, with none, the ones the form offers; `facts` is what the code answer said for a network (null: nothing to say).
 * `from` and `to`: the two lists the lookup reads; the card says nothing of a list that is not read.
 */
export function ContractCard({ address, chains, rows, from, to, more, facts, now }: {
  address: string; chains: ChainView[] | null; rows: SeenChain[]; from: MessageView[] | null; to: MessageView[] | null; more: { from: boolean; to: boolean }; facts: (networkId: number) => CodeFacts | null; now: number;
}) {
  const known = from !== null && to !== null;
  const sent = from === null ? null : countLabel(from.length, more.from) ?? "0";
  const got = to === null ? null : countLabel(to.length, more.to) ?? "0";
  const newest = known ? newestOf(from, to) : null;
  const when = newest ? lastSeen(newest, now) : "";
  const ready = to === null ? 0 : readyCount(to);
  const none = known && from.length === 0 && to.length === 0;
  const counts = [sent !== null && `${sent} sent from it`, got !== null && `${got} sent to it`, !none && when && `last message ${when}`].filter((s): s is string => typeof s === "string");
  return (
    <div className="sg-ccard" role="group" aria-label="This address">
      <p className="sg-ccard-addr">
        <Tip text={address} cue align="start" focusable><span className="mono">{shortAddress(address)}</span></Tip>
        <CopyAddress address={address} label="Copy the address" />
      </p>
      {rows.length > 0 && <ul className="sg-ccard-chains">{rows.map((r) => <ChainRow key={r.networkId} seen={r} chain={chains?.find((c) => c.networkId === r.networkId)} address={address} facts={facts(r.networkId)} />)}</ul>}
      {none ? <p className="sg-sub">No messages from or to this address yet.</p> : counts.length > 0 && <p className="sg-sub sg-ccard-counts">{counts.join(" · ")}</p>}
      {ready > 0 && <p className="sg-sub sg-ccard-ready">{ready} ready to claim</p>}
    </div>
  );
}
