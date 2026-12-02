# Pinned runtimes

`RomeGasPlaceholder.runtime.hex` is the runtime code of the Rome Gas Placeholder on Ethereum mainnet (`0x05df1E76d6b302B38aD70214133fe01061E81ae8`), read with `cast code`. The deploy tooling (`deploy/src/placeholder.ts`) compares the chain with this file, never with a build, because the default profile builds a different runtime.

`FOUNDRY_PROFILE=rgp forge build --contracts src/RomeGasPlaceholder.sol` (optimizer and via-IR off, output in `out-rgp/`) rebuilds this runtime byte for byte. `RomeGasPlaceholder.sol` must not change: any edit, comments included, changes the metadata hash at the end of the runtime.
