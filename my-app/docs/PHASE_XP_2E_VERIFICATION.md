# Phase XP-2E — Isolated scalable XP v3 storage foundation

## Scope and isolation

Inspected AGENTS.md and its SDK reference, XP-1 domain/Level, XP-2A calendar,
XP-2B ledger/repository, Session types/validation, StorageAdapter and shared queue.
All production changes for this phase are new files under `src/xp/v3/`.
Existing uncommitted XP-2B work is preserved. No package, configuration, Session,
gameplay, UI, Provider or existing v1/v2 repository file is changed by XP-2E.

`XPV3Repository` requires an explicitly supplied adapter and namespace matching
`ascend.xp3.lab.<name>`. There is no default adapter, implicit activation, app import,
startup effect, Session history scan, migration or write to `ascend.experience.v1`.
Tests exclusively use memory adapters. No real data was read or modified.

## Files

- `src/xp/v3/codec.ts`: deterministic JSON, portable SHA-256, byte bounds and guards.
- `src/xp/v3/types.ts`: minimal evidence, page/index, day, activation, root and intent.
- `src/xp/v3/pages.ts`: immutable object store and persistent paged search indexes.
- `src/xp/v3/model.ts`: Session-to-minimal-evidence conversion and validators.
- `src/xp/v3/repository.ts`: explicit initialization, bounded day reads, apply,
  root load, full audit and pending-intent recovery.
- `tests/xp-v3.test.cjs` and this report.

## Schema and keys

Each isolated namespace contains:

- `/root`: version 3, monotonic revision, activation object reference, day index
  descriptor and Session index descriptor. Root is capped at 4 KiB.
- `/origin`: immutable version-1 activation reference. Detects a missing root after
  initialization instead of treating it as a new empty ledger.
- `/pending`: version-1 `{base,next}` root intent, or literal JSON `null` when settled.
- `/objects/<SHA-256>`: immutable canonical JSON revisions, each at most 64 KiB.

Indexes are persistent B+ trees with at most 32 entries/children per page. Descriptors
retain min/max keys, count, sum and height. Selected paths validate hashes, shape,
ordering, disjoint ranges and summary consistency. Inserts split pages and copy only
the affected path. There is no all-history reference array in root or day headers.

The activation object stores the original UTC boundary and a paged exact exclusion
index. This isolated API accepts an explicit activation context; it does not obtain
or migrate an activation from production. Repeated initialization retains the saved
activation. Exclusions are exact lookups, not probabilistic filters.

A minimal receipt contains version/rulesVersion 1, Session ID, startedAt, captured
completionContext and a paged set-evidence index. Every confirmed set, including
ineligible/zero results, retains set ID, confirmedAt and existing ActualResult.
Receipt identity is its SHA-256 of canonical XP-relevant evidence; set pages are
included transitively. No exercise name, planned target, Player/Growth/PR snapshot
or display metadata is copied. Canonical set-ID ordering prevents irrelevant input
ordering or name changes from changing XP evidence.

Set pages summarize eligible counts through the existing XP-1 `eligibleXPActual`.
Day receipt indexes summarize these counts; each day document retains localDay,
receipt index, award and bounded issue strings. Award uses XP-1's 15/60 constants.
Root day-index sum is the derived total XP; no Level or second Session XP balance is
persisted. The existing Level function consumes that sum.

All index and object sizes are bounded. Large days use receipt pages and even a
maximum supported 600-set Session uses set pages. An empty quarantine day may have
no receipts and award 0; it does not fabricate evidence.

## Commit and deterministic recovery

1. Under the existing exact-adapter queue, recover any pending operation first.
2. Read root and origin, then selected index paths and complete affected-day evidence.
3. Build immutable revisions in operation-local memory. Flush only reachable staged
   objects, descendants first; compare existing bytes and read back every write.
4. Save/read back `{base,next}` pending intent.
5. Establish/read back immutable origin during first initialization.
6. Write/read back the new root. This is the logical commit point.
7. Set pending to JSON `null` and verify it. No revision or backup is removed.

A failure before pending exists leaves the old root authoritative and may leave
unreferenced objects. `recover()` retains that old state; explicit input resubmission
can reuse the saved objects. No pre-intent outbox or invented completion exists.

With a durable intent, recovery verifies the entire candidate graph and prior graph,
including receipt actual evidence, day awards and both index directions. It checks
that old days, awards, confirmed receipts and quarantines are retained. Current root
must match base or next exactly. Then it completes the root switch or recognizes it
already succeeded, and clears pending. Unexpected roots, missing/corrupt revisions,
invalid intent or readback failures block without repair/reset.

Lost root acknowledgment or failure clearing pending may make a call reject even
though the award committed. Retry recovers the same root. `newlyRecoveredXP` is the
net increase in the subsequent successful apply, so it may correctly be zero.

Normal settled updates validate only touched paths and days, not all history.
`audit()` is a separate full graph check. `load()` checks root/origin, activation and
selected top-index paths; it does not certify all cold objects. Cold missing evidence
is detected on access or full audit. Pending recovery deliberately performs a full
audit; this expensive path is reserved for interrupted operations.

## Quarantine and source contract

`apply()` accepts detached schema-valid Session observations and explicit missing
source observations. The library does not itself read production Session storage.
A future integration must supply observations from durably verified Session commits
or a recovery scan; arbitrary UI input is not a durable completion authority.

- Active, pre-activation and explicitly excluded Sessions produce no receipt.
- Identical evidence is idempotent. Metadata-only changes are irrelevant.
- Missing source with a saved locator quarantines that known day.
- Conflicting evidence quarantines both provable original and new days. Existing
  receipt and award remain; the changed Session is never inserted on a second day.
- New conflicting duplicates create zero-award quarantine markers, not invented sets.
- Existing quarantined days accept no additional receipts/awards. Unrelated days can
  continue in the same commit. Quarantine removal is intentionally not implemented.
- Unknown missing identity, invalid Session or absent completion calendar blocks the
  entire batch without writes. Current timezone never supplies missing context.
- Missing XP receipt/day/index objects are storage corruption, distinct from an
  explicitly reported deleted source. Touched-day corruption throws and preserves
  raw data. No silent regeneration occurs.

## Verification

- Final `npm test`: **819 passed, 0 failed**, exit 0 (704 existing tests plus
  115 new checks including failure-matrix subtests).
- Focused final affected-day/failure check: **75 passed, 0 failed**, exit 0.
- `npm run typecheck`: passed, exit 0.
- `npm run lint`: passed, exit 0.
- `git diff --check`: passed.
- Browser/export/native runs were not performed for this isolated storage phase.

An initial focused run passed 73 checks and failed one: deleting root could look
like an uninitialized namespace. Added immutable origin validation rather than
weakening that assertion. Final tests cover lost origin/root, repeated interrupted
initialization and every initialization I/O failure. Subsequent suites passed.

Representative final full-suite measurements (single runs, concurrent unit-suite
CPU load, no native disk I/O):

| Sessions | Persisted bytes | Keys | Largest entry bytes | Bulk apply ms | Repeat ms | Repeat reads / writes |
| --- | --- | --- | --- | --- | --- | --- |
| 100 | 300,224 | 315 | 3,419 | 538.3 | 17.2 | 12 / 0 |
| 500 | 1,498,484 | 1,552 | 6,087 | 4,497.5 | 15.5 | 12 / 0 |
| 1,000 | 2,997,147 | 3,102 | 5,892 | 6,059.2 | 9.2 | 13 / 0 |
| 5,000 | 14,986,167 | 15,502 | 4,722 | 38,082.2 | 17.8 | 14 / 0 |

A separate 100-Session sequential same-day fixture retained **1,021,344 bytes in
748 keys**, taking 9,917.2 ms including audit. It deliberately keeps old COW objects.
The bulk/dense fixtures have different day distributions; their sizes are not a
controlled ratio benchmark. These results establish bounded entry sizes and
indexed repeat costs, not native latency or a total-storage budget guarantee.

Tests cover independent SHA-256 vectors/Unicode, zero and capped awards, all ActualResult
kinds and ineligible sets, XP-1 parity/Level, paged exclusions, multiple days/dense days,
maximum 600 sets, source quarantine/cross-day duplicates, metadata stability,
concurrency, production-key isolation, missing/corrupt graph data and invalid intents.
Failure matrices inject rejection at every read/write in initialize, apply and
recovery, plus lost acknowledgment after each write, and post-write readback mismatch.
Root-before-commit/root-after-commit recovery and immutable original bytes are checked.

## Capacity and remaining limitations

Measurements use Node/macOS and in-memory adapters. They include portable hashing,
validation and JSON, not native AsyncStorage/bridge/disk or Hermes. Bulk fixtures are
4 exercises x 3 sets, two Sessions per captured UTC day. No timing pass/fail threshold
is asserted; structural byte/page/read bounds and XP outcomes are asserted.

Bulk measurements retain all persisted keys from initialization and one large apply;
they do not represent years of sequential writes. A separate 100-Session sequential
same-day test reports revision retention. With GC explicitly absent, prior roots'
objects and pre-intent orphans remain indefinitely. Total storage still grows and
can exceed Android's default total budget even while each entry is bounded.

Large explicit batches stage intermediate objects in memory; reachable-object flush
prevents persisting discarded intermediate plans, but does not provide a native
memory benchmark or production batching policy. Future migration must bound work
and measure peak memory. Recovery/audit of long history is intentionally linear.

Same-process, exact-adapter serialization is preserved. No multi-key database
transaction, cross-process/tab lock, fsync, anti-tamper or server-clock guarantee is
claimed. SHA-256 detects reference/content mismatch, not malicious rewriting of an
entire coherent graph. All-key deletion cannot be distinguished from a genuinely
new isolated namespace; origin protects individual root loss while origin survives.

## Before XP-2F

No migration reader/writer, backup creation, deletion, GC, production v3 namespace,
UI or XP-3 integration is implemented. XP-2F needs an explicit migration protocol,
legacy fingerprint/backup retention, cutover/rollback policy, space preflight,
handling of legacy documents already beyond platform read limits, source-of-truth
adapter contract and native failure/performance verification. Session attribution
and presentation integration remain separate derived consumers. Existing v1/v2
production authority stays unchanged.
