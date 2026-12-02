// The proxy and the program of the Rome chain the visitor chose, read from the API's chain list (the one the page already loaded): what a Solana wallet's calls are signed for and where the Rome reads go.
// Nothing about one Rome chain is built into the page, so a second Rome chain on the list works the same way.
import { RowError } from "../errors/classes";
import { loadChains } from "./api";
import { chosenRomeId, romeChainOf, romeNodeOf, type RomeNode } from "./rome";

/** The node of the chosen Rome chain (the first on the list while none is chosen). Throws, with a line a person can read, when the list does not give one. */
export async function chosenRomeNode(load: typeof loadChains = loadChains): Promise<RomeNode> {
  const node = romeNodeOf(romeChainOf(await load(), chosenRomeId()));
  if (!node) throw new RowError("E13");
  return node;
}
