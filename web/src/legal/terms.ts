// The Terms of Use (route /terms). Plain words: the entity, the governing law and the forum are for counsel to settle and are not named here. One text for every network: the section
// "Test networks and mainnet" says what changes between them.
import type { LegalDoc } from "./LegalPage";

export const TERMS: LegalDoc = {
  title: "Terms of Use",
  version: "Version of 16 November 2026",
  intro: [
    "These terms apply to your use of Solgate, the web app at this address. By connecting a wallet or sending a transfer you accept them. If you do not accept them, do not use Solgate.",
  ],
  other: { href: "/risk", label: "Risk Notice" },
  sections: [
    {
      title: "What Solgate is",
      paragraphs: [
        "Solgate is software that moves tokens between Solana and chains connected through the AggLayer, in either direction, and that makes a token from another chain bridgeable to Solana. It shows quotes, builds the transactions you sign, sends them to the networks, and shows where a transfer stands. It is enabled by Rome, a protocol on Solana. In these terms, Rome and we mean the people who run Solgate.",
        "A transfer is carried out by smart contracts, programs and bridge services on public networks: Solana, Rome chains and the AggLayer chains. Rome runs some parts of Solgate and does not control the networks or the other services a transfer uses.",
      ],
    },
    {
      title: "No custody",
      paragraphs: [
        "Solgate does not ask for or store your private keys, and it cannot move your tokens without your signature. You sign each transaction in your own wallet.",
        "Depending on the route, bridge contracts lock, burn, mint or release tokens, and relay or claim services act after your wallet has authorised a transfer. Tokens in transit are held by those contracts, not by Rome. We cannot cancel, reverse or return a transfer for you.",
      ],
    },
    {
      title: "Your wallet and your choices",
      paragraphs: [
        "You are responsible for your wallets, your keys, and every address, chain, token and amount you approve. Check them in your wallet before you sign. Anyone who has your keys or recovery phrase controls your tokens. We never ask for them.",
      ],
    },
    {
      title: "Fees",
      paragraphs: [
        "A transfer costs network fees on each chain it touches, and can carry a bridge fee, approvals, a setup, or a claim. The quote shows what Solgate can tell you before you sign, as an estimate: the actual cost can differ. Network fees go to the networks, are set by market conditions, and the network may keep them even when a transaction fails. The bridge fee, when there is one, is set by Rome and can change.",
        "Some transfers need a second transaction, a claim, on the destination chain. You pay its network fee, unless the chain claims for you.",
      ],
    },
    {
      title: "Transfers are final",
      paragraphs: [
        "A transaction can stay pending, be dropped, be replaced or be reorganised until the network's own finality is reached. Once it is final, we generally cannot cancel or reverse it. A transfer to the wrong address, chain or token, or an amount you did not mean, may not be recoverable, and we do not promise that it is.",
      ],
    },
    {
      title: "Third-party chains, tokens and services",
      paragraphs: [
        "Chains, tokens, wallets, node providers, explorers and bridge services are run by others, under their own rules. Availability through Solgate is not an endorsement of an underlying token. A bridge can lock or burn a token and create or release a representation of it on another chain, and Rome does not back any token. Making a token bridgeable to Solana does not mean it is genuine, liquid or worth anything. A token's name, symbol and logo come from its own data and can be misleading.",
        "A third party can change, pause or stop its service, or change a token, at any time. We are not responsible for what they do.",
      ],
    },
    {
      title: "Test networks and mainnet",
      paragraphs: [
        "Where Solgate runs against test networks, the tokens are for testing. They are not meant to have monetary value, nothing is promised about redeeming them, and they can be reset, lost, limited or removed at any time without notice. Do not send anything of value to a test network.",
        "Where Solgate runs on mainnet, the tokens can have real value, or little or none, and everything in these terms and in the Risk Notice applies in full. A feature can be switched on or off at any time, and a feature that is live on one network may not be on another.",
      ],
    },
    {
      title: "Availability and changes",
      paragraphs: [
        "Solgate is offered as is, and it can be slow, wrong, unavailable, limited or stopped, in part or whole, without notice. A transfer can take minutes or longer, and can stop before it ends. Check a transfer on the explorer of each chain when it matters.",
      ],
    },
    {
      title: "No investment advice",
      paragraphs: [
        "Nothing in Solgate is investment, financial, legal or tax advice, or an offer or a request to buy, sell or hold any token. Quotes, balances and prices are information only. You decide for yourself, and you are responsible for your own taxes.",
      ],
    },
    {
      title: "Who may use Solgate",
      paragraphs: [
        "You may use Solgate only if all of these are true:",
      ],
      items: [
        "you are of legal age where you live and able to enter into a contract;",
        "you are not in, and do not ordinarily live in, a place where using Solgate is prohibited by law;",
        "you are not named on a sanctions list of the United Nations, the United States, the European Union or the United Kingdom, you are not owned or controlled by a person who is, and you do not act for one;",
        "your use does not cause you or us to break a sanctions, export-control or anti-money-laundering law that applies;",
        "you do not use Solgate for anything unlawful, including money laundering or financing terrorism, and you do not attack, overload or misuse Solgate or the networks it uses.",
      ],
    },
    {
      title: "Disclaimer",
      paragraphs: [
        "To the fullest extent the law allows, Solgate is provided as is and as available, without warranties of any kind, express or implied, including merchantability, fitness for a purpose, non-infringement, security, accuracy, and uninterrupted or error-free operation. We do not promise that a transfer will finish, or finish on time.",
      ],
    },
    {
      title: "Limit of liability",
      paragraphs: [
        "To the fullest extent the law allows, Rome and the people who build and run Solgate are not liable for any loss of tokens, profit, data or opportunity, or for any indirect, incidental, special or consequential loss, from your use of Solgate, from a bug or an attack on Solgate or on a network it uses, or from anything a third party does. Nothing in these terms excludes or limits liability that the law does not allow to be excluded or limited, including for fraud, or takes away a right you have by law as a consumer. Subject to that, our liability for a transfer is limited to the bridge fee you paid for it.",
      ],
    },
    {
      title: "Changes to these terms",
      paragraphs: [
        "We can change these terms. The version date above shows the current text. A change applies from its version date and not to a transfer you already sent. If you use Solgate after a change, you accept the new text.",
      ],
    },
    {
      title: "Contact",
      paragraphs: [
        "Write to rome@romeprotocol.com.",
      ],
    },
  ],
};
