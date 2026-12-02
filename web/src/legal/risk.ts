// The Risk Notice (route /risk). Plain words. It names the risks of moving tokens between Solana and the AggLayer; it is not a complete list.
import type { LegalDoc } from "./LegalPage";

export const RISK: LegalDoc = {
  title: "Risk Notice",
  version: "Version of 16 November 2026",
  intro: [
    "Moving tokens between blockchains carries risk, up to the loss of every token you use. This notice names the main risks. It is not a complete list, and it does not replace the Terms of Use.",
  ],
  other: { href: "/terms", label: "Terms of Use" },
  sections: [
    {
      title: "Smart contract risk",
      paragraphs: [
        "A transfer depends on smart contracts and programs on several chains. Code can contain bugs, and an audit does not remove that risk. A flaw or an attack can lock, delay or take the tokens held by the bridge, including yours.",
      ],
    },
    {
      title: "Bridge and settlement risk",
      paragraphs: [
        "A transfer is settled by the AggLayer's bridge and by services that relay and prove it. A chain can halt, reorganise, be upgraded or paused, and a service can fail or be late. A transfer can be delayed, can wait for a claim, can stop part way, and can end with the tokens in a state that needs a second step from you. Rome cannot speed it up or reverse it.",
        "A transfer can depend on validators, committees, sequencers, relayers, proof systems, data-availability services and oracles. They can give wrong or stale data, censor, collude or be compromised, and a transaction final on one chain is not yet complete on another.",
      ],
    },
    {
      title: "Admin keys and upgrades",
      paragraphs: [
        "Some contracts, programs and services have roles that can pause, upgrade or change them. Those powers can be used by mistake or with bad intent, or be taken over through a lost key or a failed vote, and can delay or put at risk a transfer in flight.",
      ],
    },
    {
      title: "Transfers are final",
      paragraphs: [
        "A transaction can stay pending, be dropped, be replaced or be reorganised until the network's own finality is reached. Once it is final, no one can generally cancel or reverse it. A wrong address, a wrong chain, a wrong token or a wrong amount is a loss. An address that cannot receive the token can leave it stuck for good.",
      ],
    },
    {
      title: "Third-party chains and tokens",
      paragraphs: [
        "Each chain and each token is run by someone else. The issuer of a token can often mint more, freeze or block an address, pause it, change it or shut it down. A token can lose its peg, be copied by a fake with the same name and logo, or have no buyers at all.",
        "A token made bridgeable to Solana is not vetted by Rome. A copy of a token on another chain is a representation, and it can be worth less than the original or not be redeemable for it. Solgate may label a token as unverified. That label is not a safety rating, and its absence is not one either. Check a token's address yourself.",
        "Token rules can take a fee on a transfer, change balances, block a transfer, run code on a transfer, round an amount or leave dust. An approval can expose more tokens than the transfer needs, and a representation can lose its backing or its way back.",
      ],
    },
    {
      title: "Price and liquidity risk",
      paragraphs: [
        "Prices move, and a quote can be out of date by the time you sign. A token can lose most of its value while a transfer is under way. A chain can have no market for the token you receive.",
      ],
    },
    {
      title: "Public transactions",
      paragraphs: [
        "A transaction is public before or after it runs. Others can copy it, run ahead of it, reorder it, delay it or keep it out, and can take value from it. Solgate cannot promise the order or the price of a transaction.",
      ],
    },
    {
      title: "Wallet, key and phishing risk",
      paragraphs: [
        "A fake site, a bad link, a hostile browser extension or a request to sign something you did not read can empty a wallet. Read what your wallet shows before you approve. Never share your recovery phrase. Rome never asks for it.",
      ],
    },
    {
      title: "Network and fee risk",
      paragraphs: [
        "Networks get congested, and fees move. A transaction can fail or be dropped and still cost its fee. A node provider can be down or give a wrong answer, and a screen can show an old balance or status. When it matters, check on the explorer of each chain.",
      ],
    },
    {
      title: "Software risk",
      paragraphs: [
        "Solgate is software and can have bugs. Features are switched on and off, and can change, pause or stop without notice. A quote, a balance or a status on screen can be wrong.",
      ],
    },
    {
      title: "Legal and tax risk",
      paragraphs: [
        "Laws about tokens and bridges differ by place and change over time. Access to Solgate can be limited where the law or a sanctions rule requires it. Screening can be wrong or incomplete, and a transfer can be blocked or held. You are responsible for following the law that applies to you and for your own taxes.",
      ],
    },
    {
      title: "Test networks",
      paragraphs: [
        "On a test network the tokens are for testing. They are not meant to have monetary value, nothing is promised about redeeming them, and they can be reset, lost or removed at any time.",
      ],
    },
    {
      title: "Mainnet",
      paragraphs: [
        "On mainnet the tokens can have real value, or little or none, and every risk above is a risk of real loss. A small first transfer limits what a mistake costs. Nothing here is investment, financial, legal or tax advice.",
      ],
    },
  ],
};
