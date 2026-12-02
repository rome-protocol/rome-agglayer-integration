import type { Look } from "./lookalike";

/** The tag on a token that is not on the verified list. */
export const UnverifiedTag = ({ look }: { look: Look }) => (look.unverified ? <span className="sg-tag unv">Unverified</span> : null);

/** The line under a symbol that is a verified token's after folding. */
export const LookalikeLine = ({ look, as: Tag = "small" }: { look: Look; as?: "small" | "span" }) => (look.lookalike !== null ? <Tag className={Tag === "span" ? "sg-sub sg-lookalike" : "sg-lookalike"}>Not the verified {look.lookalike}.</Tag> : null);
