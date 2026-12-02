# Source of vectors.json

`vectors.json` is the shared naming vector file of rome-solidity, copied byte for byte (no edit):

- repository: rome-protocol/rome-solidity
- pull request: #410 (the name reader's own-entry rule: a mint's own TokenMetadata entry behind a pointer that is not the mint, with no Metaplex name, reads ExternalPointer; seven new `mints` entries), merged
- commit: fef8cc6e94b0c443f1fe804ad47d7a0f9d8d5c21 (rome-solidity master after #410 merged). It follows #403 (the symbol is the origin's own, no "ro"; the name keeps " (Rome)"), merged at fbb946e285a64a44a28c021df03c7430f0b19faf, whose file had sha256 2b740dfcde3f5cfb525e8a0ca6ef8c6a541415fd7bc157aa9b996cfe2d56e727, and #401 (E1, the named wrapper factory), merged at fdf3d1b11602b58460e4f60ce76c98942543a740, whose file had sha256 9a333738798c73765ce23048ea6a17c8e75a243455f24a5a74b8465be35dc16e (the "ro" rule).
- path: `tests/fixtures/asset-naming/vectors.json`
- sha256: 9f41768e2ae6b826fa6eaa67063ac7ac398f418afee53500c1366c05e16555ac

`MplMetadataSharedVectors.t.sol` runs `MplMetadata.romeName` and `MplMetadata.romeSymbol` over every `text` entry and `MplMetadata.isControlOrFormat` over the `table`. `MintReaderSharedVectors.t.sol` runs the `mints` entries through `MintReader.inspect` and the name reader's own-entry rule, and the `authority` entries through that rule, and checks this file's sha256. A change to the file in rome-solidity is a change here: copy it again and update this note and the pinned sha256 in that test.
