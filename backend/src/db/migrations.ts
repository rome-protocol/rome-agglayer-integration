// Migrations as TypeScript strings, so `tsc` ships them with the build (no.sql files to copy).
// Append only: never edit a migration that has run anywhere.
export interface Migration {
  id: number;
  name: string;
  up: string;
  down: string;
}

export const migrations: Migration[] = [
  {
    id: 1,
    name: "transfers",
    up: `
      -- Stages in order; the order is what "only moves forward" compares. An outbound transfer skips in_rome_account.
      CREATE TYPE transfer_status AS ENUM ('sent', 'settled', 'ready_to_claim', 'in_rome_account', 'received');
      CREATE TABLE transfers (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        direction text NOT NULL CHECK (direction IN ('out', 'in')),
        origin_network bigint NOT NULL,
        destination_network bigint NOT NULL,
        deposit_count bigint NOT NULL,
        -- The wallet that acts next on the transfer: the sender for out, the receiving wallet for in. A Solana wallet is
        -- always its Rome address, keccak256(pubkey)[12..32], lowercased. The history index serves it.
        user_address text NOT NULL,
        recipient_address text NOT NULL,
        token_origin_network bigint NOT NULL,
        token_address text NOT NULL,
        amount numeric(78, 0) NOT NULL CHECK (amount >= 0),
        source_tx_hash text NOT NULL,
        claim_tx_hash text,
        status transfer_status NOT NULL DEFAULT 'sent',
        needs_attention boolean NOT NULL DEFAULT false,
        attention_reason text,
        -- Milliseconds, so a timestamp survives a round trip through a JavaScript Date (cursor paging).
        created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now()),
        updated_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now()),
        CONSTRAINT transfers_deposit_key UNIQUE (origin_network, deposit_count)
      );
      -- History: one wallet's transfers, newest first, paged by (created_at, id).
      CREATE INDEX transfers_user_created_idx ON transfers (user_address, created_at DESC, id DESC);
      -- Worker queue, one status at a time: WHERE status = X ORDER BY updated_at, id. Only open transfers are in
      -- this index, so it stays small as received ones pile up, and it serves the ORDER BY with no sort.
      CREATE INDEX transfers_active_idx ON transfers (status, updated_at, id) WHERE status <> 'received';`,
    down: `DROP TABLE transfers; DROP TYPE transfer_status;`,
  },
  {
    id: 2,
    name: "worker stages",
    // The worker's stages sit between the first migration's: certified after sent, claimed after
    // ready_to_claim. stages keeps the transaction hash and time of each one; to_solana_wallet marks a receiver whose last step is
    // "Move to my wallet". The partial index is unchanged: only "received" is closed.
    up: `
      ALTER TYPE transfer_status ADD VALUE 'certified' BEFORE 'settled';
      ALTER TYPE transfer_status ADD VALUE 'claimed' AFTER 'ready_to_claim';
      ALTER TABLE transfers ADD COLUMN stages jsonb NOT NULL DEFAULT '{}'::jsonb, ADD COLUMN to_solana_wallet boolean NOT NULL DEFAULT false;`,
    down: `
      DROP INDEX transfers_active_idx;
      ALTER TABLE transfers ALTER COLUMN status DROP DEFAULT;
      UPDATE transfers SET status = 'sent' WHERE status = 'certified';
      UPDATE transfers SET status = 'ready_to_claim' WHERE status = 'claimed';
      ALTER TYPE transfer_status RENAME TO transfer_status_v2;
      CREATE TYPE transfer_status AS ENUM ('sent', 'settled', 'ready_to_claim', 'in_rome_account', 'received');
      ALTER TABLE transfers ALTER COLUMN status TYPE transfer_status USING status::text::transfer_status;
      ALTER TABLE transfers ALTER COLUMN status SET DEFAULT 'sent';
      DROP TYPE transfer_status_v2;
      ALTER TABLE transfers DROP COLUMN stages, DROP COLUMN to_solana_wallet;
      CREATE INDEX transfers_active_idx ON transfers (status, updated_at, id) WHERE status <> 'received';`,
  },
  {
    id: 3,
    name: "claimable index",
    // GET /v1/transfers?status=claimable: one wallet's rows that need the person, newest first. Only those rows are in the index, and
    // the predicate is the query's own filter (CLAIMABLE_SQL), so the planner reads a wallet's few rows in order with no sort.
    up: `CREATE INDEX transfers_claimable_idx ON transfers (user_address, created_at DESC, id DESC)
      WHERE status = 'ready_to_claim' OR (status = 'claimed' AND to_solana_wallet);`,
    down: `DROP INDEX transfers_claimable_idx;`,
  },
  {
    id: 4,
    name: "added tokens",
    // Tokens added through the page: one row per mint, written only after the factory's token_by_mint showed a wrapper for it.
    // The list reads the newest ones (capped), oldest first.
    up: `
      CREATE TABLE added_tokens (
        mint text PRIMARY KEY,
        wrapper text NOT NULL,
        name text NOT NULL,
        symbol text NOT NULL,
        decimals smallint NOT NULL CHECK (decimals BETWEEN 0 AND 255),
        created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now())
      );
      CREATE INDEX added_tokens_created_idx ON added_tokens (created_at, mint);`,
    down: `DROP TABLE added_tokens;`,
  },
  {
    id: 5,
    name: "from solana wallet",
    // An outbound transfer sent from a Solana wallet (its Rome address is the receipt's sender): the page reopens it on the Solana tab.
    // Rows written before this stay false.
    up: `ALTER TABLE transfers ADD COLUMN from_solana_wallet boolean NOT NULL DEFAULT false;`,
    down: `ALTER TABLE transfers DROP COLUMN from_solana_wallet;`,
  },
  {
    id: 6,
    name: "bridge kind",
    // The bridge a transfer went over, named by its registry record kind (apps/<kind>/<chain>.json), written when the deposit is recorded, so a
    // past transfer keeps its bridge after another bridge is added. Every row written before this went over AggLayer, so that is the default.
    up: `ALTER TABLE transfers ADD COLUMN bridge_kind text NOT NULL DEFAULT 'agglayer';`,
    down: `ALTER TABLE transfers DROP COLUMN bridge_kind;`,
  },
  {
    id: 7,
    name: "mint logos",
    // The logo a mint declares for itself, stored once per mint and only for a mint that was added or is listed. The checks are the ones the code makes: the four
    // image types (never SVG) and at most 256 KB.
    up: `
      CREATE TABLE mint_logos (
        mint text PRIMARY KEY,
        content_type text NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
        image bytea NOT NULL CHECK (octet_length(image) BETWEEN 1 AND 262144),
        created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now())
      );`,
    down: `DROP TABLE mint_logos;`,
  },
  {
    id: 8,
    name: "requester logos",
    // The logo a requester gives a token it began setting up, one per adapter (a setup that is cancelled and begun again is a new adapter) with the token's origin it was given for (a removal by origin reads it), and the nonces its signatures used up.
    // The checks are the ones the code makes: the four image types (never SVG) and at most 256 KB. A nonce is kept per signer until its signature expires.
    up: `
      CREATE TABLE requester_logos (
        adapter text PRIMARY KEY CHECK (adapter ~ '^0x[0-9a-f]{40}$'),
        signer text NOT NULL,
        origin_network bigint NOT NULL,
        origin_token text NOT NULL CHECK (origin_token ~ '^0x[0-9a-f]{40}$'),
        content_type text NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
        image bytea NOT NULL CHECK (octet_length(image) BETWEEN 1 AND 262144),
        created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now())
      );
      CREATE TABLE logo_nonces (
        signer text NOT NULL,
        nonce text NOT NULL,
        expires_at timestamptz NOT NULL,
        PRIMARY KEY (signer, nonce)
      );
      CREATE INDEX logo_nonces_expires_idx ON logo_nonces (expires_at);`,
    down: `DROP TABLE logo_nonces; DROP TABLE requester_logos;`,
  },
  {
    id: 9,
    name: "receive fallbacks",
    // How often Receive needed two approvals (the page reports it, api/fallbacks.ts): a count per UTC day and kind, and nothing else. No wallet, no address, no client.
    up: `
      CREATE TABLE receive_fallbacks (
        day date NOT NULL,
        kind text NOT NULL CHECK (kind IN ('two-approvals', 'two-signature')),
        count bigint NOT NULL DEFAULT 0 CHECK (count >= 0),
        PRIMARY KEY (day, kind)
      );`,
    down: `DROP TABLE receive_fallbacks;`,
  },
  {
    id: 10,
    name: "rome tokens",
    // The index of tokens on a Rome chain that are a bridge copy of a foreign token (the "token on Rome" tab of Add a token): one row per default ERC-20 the chain's bridge deployed, found by its NewWrappedToken event and then
    // confirmed against the bridge's mapping and the factory's setup state. `network_id` is the Rome chain's AggLayer network id, so two Rome chains' rows are kept apart and a further chain needs no new table; `scope` is the bridge and the factory it was read
    // for (lower case, "<bridge>:<factory>"), so a new bridge or factory on the same chain starts clean.
    // `state` is unchecked until the first confirmation (never listed), then eligible, pending (a setup is under way), set_up, remapped, or unmapped (the bridge maps nothing for it now: hidden, and checked again each rotation). `block` and `log_index` are the event's place, which orders the list and its cursor.
    // rome_scan holds how far each chain's bridge events have been read (only ever up to the chain's finalized block, so nothing read is replaced later), saved in the same transaction as the rows they gave, when a run last reached the finalized block with every token confirmed, and
    // the error of the last run whose node refused the finalized tag (null when the tag is served).
    up: `
      CREATE TABLE rome_tokens (
        network_id bigint NOT NULL CHECK (network_id BETWEEN 0 AND 4294967295),
        scope text NOT NULL,
        wrapped text NOT NULL CHECK (wrapped ~ '^0x[0-9a-f]{40}$'),
        origin_network bigint NOT NULL CHECK (origin_network BETWEEN 0 AND 4294967295),
        origin_token text NOT NULL CHECK (origin_token ~ '^0x[0-9a-f]{40}$'),
        name text NOT NULL,
        symbol text NOT NULL,
        decimals smallint NOT NULL CHECK (decimals BETWEEN 0 AND 255),
        state text NOT NULL DEFAULT 'unchecked' CHECK (state IN ('unchecked', 'eligible', 'pending', 'set_up', 'remapped', 'unmapped')),
        block bigint NOT NULL CHECK (block >= 0),
        log_index integer NOT NULL CHECK (log_index >= 0),
        checked_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now()),
        PRIMARY KEY (network_id, scope, wrapped)
      );
      CREATE INDEX rome_tokens_list_idx ON rome_tokens (network_id, scope, state, block DESC, log_index DESC, wrapped DESC);
      CREATE INDEX rome_tokens_due_idx ON rome_tokens (network_id, scope, checked_at NULLS FIRST, block, wrapped);
      CREATE TABLE rome_scan (
        network_id bigint NOT NULL CHECK (network_id BETWEEN 0 AND 4294967295),
        scope text NOT NULL,
        next_block bigint NOT NULL CHECK (next_block >= 0),
        caught_up_at timestamptz,
        finalized_error text,
        updated_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now()),
        PRIMARY KEY (network_id, scope)
      );`,
    down: `DROP TABLE rome_scan; DROP TABLE rome_tokens;`,
  },
  {
    id: 11,
    name: "rome tokens by origin",
    // Where a token born at an address on a network has its copy on a Rome chain (GET /v1/rome/copy): one indexed read, whatever the size of the list.
    up: `CREATE INDEX rome_tokens_origin_idx ON rome_tokens (network_id, scope, origin_network, origin_token);`,
    down: `DROP INDEX rome_tokens_origin_idx;`,
  },
  {
    id: 12,
    name: "message leaves",
    // AggLayer messages (AGGLAYER_MESSAGES, off by default): a row is one leaf, a token (0, every row before this) or a message (1). A message keeps the hash of its data (the leaf holds only the hash), and a message sent in the
    // same transaction as a token keeps that token's deposit count, which is claimed first. source_tx_hash is looked up by the transaction (GET /v1/transfers?tx=), so it has an index.
    up: `
      ALTER TABLE transfers
        ADD COLUMN leaf_type smallint NOT NULL DEFAULT 0 CHECK (leaf_type IN (0, 1)),
        ADD COLUMN data_hash text CHECK (data_hash IS NULL OR data_hash ~ '^0x[0-9a-f]{64}$'),
        ADD COLUMN claim_after bigint CHECK (claim_after IS NULL OR claim_after >= 0);
      CREATE INDEX transfers_source_tx_idx ON transfers (source_tx_hash);`,
    down: `
      DROP INDEX transfers_source_tx_idx;
      ALTER TABLE transfers DROP COLUMN claim_after, DROP COLUMN data_hash, DROP COLUMN leaf_type;`,
  },
  {
    id: 13,
    name: "recipient listing and scan positions",
    // A transfer is also listed under the wallet it is addressed to (recipient_address: a send out of Rome to that wallet on another chain), by the same two reads as the sender's, so each has its own index of the same shape.
    // scan_positions: where the deposit recorder (worker/recorder.ts) stopped reading a chain's bridge, so a restart goes on from there instead of from the chain's start. One row per chain and bridge contract.
    up: `
      CREATE INDEX transfers_recipient_created_idx ON transfers (recipient_address, created_at DESC, id DESC);
      CREATE INDEX transfers_recipient_claimable_idx ON transfers (recipient_address, created_at DESC, id DESC)
        WHERE status = 'ready_to_claim' OR (status = 'claimed' AND to_solana_wallet);
      CREATE TABLE scan_positions (
        key text PRIMARY KEY,
        next_block bigint NOT NULL CHECK (next_block >= 0),
        updated_at timestamptz NOT NULL DEFAULT now()
      );`,
    down: `DROP TABLE scan_positions; DROP INDEX transfers_recipient_claimable_idx; DROP INDEX transfers_recipient_created_idx;`,
  },
  {
    id: 14,
    name: "message work queue",
    // The worker reads the open message rows in a batch of their own (worker/index.ts), so many idle messages never push a token out of its batch: the same shape as transfers_active_idx, for messages only.
    up: `CREATE INDEX transfers_active_message_idx ON transfers (status, updated_at, id) WHERE status <> 'received' AND leaf_type = 1;`,
    down: `DROP INDEX transfers_active_message_idx;`,
  },
  {
    id: 15,
    name: "reports",
    // The reports the Report button sent: the checked fields and whether the team was told. No address, user agent or wallet address.
    up: `
      CREATE TABLE reports (
        id text PRIMARY KEY,
        created_at timestamptz NOT NULL DEFAULT now(),
        chain text NOT NULL,
        code text NOT NULL,
        cause text,
        page text NOT NULL,
        tx text,
        note text NOT NULL,
        posted boolean NOT NULL
      );
      CREATE INDEX reports_created_idx ON reports (created_at DESC);`,
    down: `DROP TABLE reports;`,
  },
  {
    id: 16,
    name: "message lists and feed",
    // The messages API (GET /v1/messages, AGGLAYER_MESSAGES): message rows only, so each index holds only them and stays small however many tokens pass. A message row keeps the caller of bridgeMessage in token_address (the sender),
    // the receiver in recipient_address, and the account that sent it (out) or the receiver (in) in user_address. The first three serve the lists newest first, by (created_at, id) like the history; the last serves the feed, which a relayer polls
    // in the order rows were updated, oldest first. The queries repeat each predicate (store.ts), and the performance test runs EXPLAIN on them.
    up: `
      CREATE INDEX transfers_msg_sender_idx ON transfers (token_address, created_at DESC, id DESC) WHERE leaf_type = 1;
      CREATE INDEX transfers_msg_receiver_idx ON transfers (recipient_address, created_at DESC, id DESC) WHERE leaf_type = 1;
      CREATE INDEX transfers_msg_user_idx ON transfers (user_address, created_at DESC, id DESC) WHERE leaf_type = 1;
      CREATE INDEX transfers_msg_feed_idx ON transfers (updated_at, id) WHERE leaf_type = 1;`,
    down: `DROP INDEX transfers_msg_feed_idx; DROP INDEX transfers_msg_user_idx; DROP INDEX transfers_msg_receiver_idx; DROP INDEX transfers_msg_sender_idx;`,
  },
  {
    id: 17,
    name: "posted deposits",
    // A row the page or the API posted (POST /v1/transfers) is marked; a row only the worker's recorder made is not (the recorder cannot know the wallet kind). The auto-claim of deposits takes only a posted row. Every earlier row is unposted: an open row from before is left to its person.
    up: `ALTER TABLE transfers ADD COLUMN posted boolean NOT NULL DEFAULT false;`,
    down: `ALTER TABLE transfers DROP COLUMN posted;`,
  },
];
