# Phase 3B3E-A — guarded HTTP graph integration

Goal: exercise immutable workflow graphs through durable HTTP admission with deterministic stubs, while production HTTP execution remains disabled.

Architecture: retain the production processor with no HTTP capability. An internal factory accepts a trusted transport and exact operator target list; neither comes from environment, workflow input or queue payloads. It plans one segment, validates the raw HTTP configuration and target, and delegates exclusively to the existing fenced durable attempt. No real transport is bound.

Conditions may explicitly reference `nodeOutput: { nodeId, field }`, restricted to statusCode, ok, durationMs and bytesReceived from completed earlier HTTP nodes on the selected path. Missing/future/unselected output operands fail with a static error; they never fall back to tenant input. Legacy literal input keys remain unchanged. Legacy Delay progress cannot claim a completed metadata condition because it contains no HTTP outputs. Checkpoint replay verifies decisions using only outputs encountered earlier in that replay. Inputs and outputs remain separate. Successful non-2xx responses use ok=false; policy/transport failures terminate rather than entering downstream conditions.

Constraints: no outbound HTTP, retries/replay, migrations, deployments, user enablement or editor controls. Preserve tenant/ADMIN boundaries, execution identity, Delay recovery and immutable snapshots. Quotas, real transport binding, egress rules and enablement review remain future gates. Database fencing cannot retract a request from a paused process.

Implementation plan (existing TypeScript/Zod/Prisma/Vitest architecture):
- [x] Add failing graph tests for metadata conditions, selected-path references, strict raw configs and checkpoint decision tampering; add processor integration tests using stubs only.
- [x] Extend condition validation and pure traversal, preserving literal input behavior and bounded metadata envelopes.
- [x] Add the closed-by-default processor factory and exact target authorization before durable admission; preserve all existing fencing and UNKNOWN recovery.
- [x] Run focused/full tests, lint, typecheck, production build and three production auth checks; review security boundaries and diff.
Delivery: commit verified changes, push this branch, open an unmerged PR and verify fresh CI.

Review focus: raw fields lost by legacy schemas; output references to future/unselected nodes; duplicate jobs at admission; pending-marker recovery after crashes; tenant/snapshot identity changes. Existing durable-attempt tests plus new graph/processor tests must cover these boundaries.


Verification: Node 22.23.5; 704 tests (473 worker + 231 web), lint and typecheck pass. The security-review legacy checkpoint regression was observed failing before the fix and now passes. Production build passes with Next's temporary offline font-response fixture (no repository font change); all three production auth checks pass against that build. No migrations or production transport binding were added. Before any future v2 deployment, drain incompatible old workers/reconcilers as specified in 3B3D.
