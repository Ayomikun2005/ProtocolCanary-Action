# CAP-87 conformance in ProtocolCanary-Action

The Action repository runs a dedicated **local conformance** workflow for
Protocol 30 CAP-87 ML-DSA signature verification:

- Workflow: [CAP-87 Local Conformance](../.github/workflows/cap87-conformance.yml)
- Engine source: `StellarCanary/Protocol-Canary`, merge commit
  `a25a2338dc417ea4c90c405d6bfe796ec2d6af0b`.
- Fixtures source: `StellarCanary/ProtocolCanary-Fixtures`, merge commit
  `734eb11a279e204c327b6e1094e0fcf6bf9ddc76`.
- Rust toolchain: 1.91.0, required by the isolated Soroban SDK 30 test harness.
  The Engine workspace MSRV remains Rust 1.88.0.

## Evidence collected

The workflow:

1. Counts the Engine's standalone Soroban `Env` test harness from
   `cargo test -- --list` and verifies those counts against this document.
   The harness defines **27 Engine scenarios** (9 each for ML-DSA-44,
   ML-DSA-65, and ML-DSA-87), which invoke the Protocol 30 host functions
   `ml_dsa_44_verify`, `ml_dsa_65_verify`, and `ml_dsa_87_verify`.
2. Runs the seed-free Fixtures verifier tests.
3. Independently verifies the public JSON vector corpus: **24 vectors**
   (8 vectors for each of ML-DSA-44, ML-DSA-65, and ML-DSA-87). Engine
   scenarios and public vectors are separate forms of evidence and are
   reported as distinct counts.
4. Runs formatting and Clippy checks for both Rust test tools.
5. Publishes a GitHub Actions job summary with the result of each check,
   including the derived 27-scenario Engine count and its per-parameter-set
   breakdown of 9/9/9 scenarios. The count step fails if the harness
   enumeration drifts from the counts documented here.

The public vector verification does not require or read the disposable
generation seed. The test harness uses deterministic test-only signing
seeds; it does not use wallet keys or production credentials.

## Conformance boundary

A passing workflow establishes local Soroban host-function conformance for
the pinned Engine test harness and cryptographic agreement with the pinned
public vector corpus.

It does **not** establish live Stellar network compatibility. The workflow
does not contact RPC, deploy a contract, create accounts, sign transactions
for submission, or broadcast transactions. Live RPC simulation remains
separate and requires a verified deployed Protocol 30 test contract exposing
the three ML-DSA verification methods.

## Updating pinned sources

When either upstream repository changes its CAP-87 harness or corpus, review
the change and update the corresponding full commit SHA in
`.github/workflows/cap87-conformance.yml`. Do not replace the pins with a
moving branch name. Confirm the new source revision contains the expected
test harness or verifier before updating the pin.
