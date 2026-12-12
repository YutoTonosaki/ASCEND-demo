# Phase XP-2B — XP Ledger and explicit recovery

## Scope and source audit

Inspected XP-1 eligibility/Level, XP-2A activation/context, Session validation/raw
reads, StorageAdapter and exact-adapter queue before editing. Read the AGENTS.md
SDK reference. Existing formulas and Session/Rewards implementations are reused.
Only explicit `XPRepository.reconcile()` can process awards. No Provider, UI,
startup/foreground hook, automatic activation or real-workout call site is added.

## Storage and compatibility

Key remains `ascend.experience.v1`. Missing reads and version-1 activation remain
unchanged. Version 2 is written only when reconciliation has completed in-scope
Sessions to record:

```ts
{
  version: 2,
  activation: { activatedAt, excludedSessionIds },
  receipts: [{ version: 1, session, eligibleSetIds }],
  dailyAwards: [{ version: 1, id, localDay, amount }]
}
```

One receipt per Session includes a detached, validated completed Session snapshot
and sorted eligible set IDs. Snapshot retains original actual results, confirmations,
completionContext and stable IDs, including zero-entitlement sessions. This reuses
Session validation and XP-1 directly, and preserves audit evidence if a source is
removed. It duplicates Session metadata/targets and increases whole-document size;
this is a deliberate implementation tradeoff, not a compact long-term database.

Daily identity uses XP-1 `dailyXPAwardIdentity(localDay)`. Awards are deterministic
sorted daily entitlements, including zero. Balance is their safe-integer sum via
`totalXP`. No mutable balance or Level is stored. `levelProgress(totalXP(data))`
uses XP-1, with bigint thresholds remaining derived in memory.

The parser accepts existing activation-only v1 and full v2. It validates activation,
receipt versions, complete Session evidence, completionContext, activation scope,
unique Session/set identities, exact eligible-set IDs and replayed daily award
identities/amounts. All persisted award fields must equal the XP-1 replay. Corrupt,
unsupported and inconsistent documents throw and retain raw bytes. No migration on
read, reset or historical Session rewrite. Older v1-only binaries cannot read v2;
rollback requires a compatible reader. Future schema extension needs versioning.

## Reconciliation and failures

One shared adapter lock covers the entire operation. It reads XP and Session data
using raw adapter reads, never enters another queued repository method, requires
valid existing activation, excludes old/explicitly excluded records and considers
only durably completed Sessions. Saved localDay/offset are authoritative; current
calendar/timezone never supplies historical context.

Existing receipts are compared against source Session evidence. Missing sources,
changed sources and missing completionContext return explicit per-Session issues,
existing validated ledger and zero newly recovered XP. The conservative policy is
to block the entire update, including other days, rather than publish a partial
recovery while daily-cap evidence is uncertain. Invalid Session documents (including
identical or conflicting duplicate IDs) throw before any write. A caller can load
valid prior XP independently when Session storage is unreadable. No repair occurs.

With complete evidence, deterministic receipts and dailyAwards are committed in
one XP document write. Readback must validate and exactly match before success is
returned. An unchanged ledger performs no write. Lost acknowledgment/readback
failures throw; retry reads the committed document and cannot credit it twice.
A crash after Session commit and before XP commit is recoverable by a later explicit
call. No other storage key is written by reconciliation.

`newlyRecoveredXP` means the difference from the validated XP ledger read at the
start of this successful call. It is not Session attribution and can be zero after
a lost acknowledgment even when the prior attempt durably saved XP.

## Read-only Session attribution

`sessionXPAttribution` sorts by completion UTC timestamp, then stable Session ID,
and allocates each saved daily award up to that Session's XP-1 entitlement. It
stores nothing. Zero/capped Sessions remain present. A late earlier Session may
shift attributed XP from a later Session while total daily XP stays capped. The
allocation is deterministic for the same validated evidence, not permanently
immutable. Saved local day determines which cap applies, even after travel.

## Changed files

- Added `src/xp/ledger.ts`, `tests/xp-ledger.test.cjs` and this report.
- Updated `src/xp/activation.ts` to retain the v1 parser and expose the v1/v2 parser.
- Updated `src/storage/xp-repository.ts` with explicit reconciliation/readback.
- XP-1 `domain.ts`, `types.ts`, `level.ts`, Session code, gameplay and UI unchanged.

## Verification

- `npm test`: **704 passed, 0 failed**, including all 684 prior tests and 20
  focused ledger/recovery tests, exit 0.
- Focused `tests/xp-ledger.test.cjs`: **20 passed, 0 failed**.
- `npm run typecheck`: passed, exit 0.
- `npm run lint`: passed, exit 0.
- `git diff --check`: passed.

Isolated memory adapters and existing
workout fixtures cover counts 0–5, multiple days/Sessions, cap, zero receipts,
reload/retry, delayed evidence/attribution, Level, duplicate/conflicting IDs,
activation exclusion, active/missing-context/source cases, malformed ledgers,
concurrent instances and failures before/after write/readback. No real data touched.

## XP-3 prerequisites and limits

Decide the explicit activation interaction and error/issue presentation, then add
Provider/lifecycle calls with existing prerequisite hydration. Define how users
resolve unavailable source evidence without silently changing awards. The present
all-or-nothing policy can block new XP indefinitely after deletion/corruption.
Assess ledger size and replay costs before long-term rollout. No cross-process,
cross-tab/device lock, anti-tamper service or storage fsync guarantee is introduced.
The existing exact-adapter single-process serialization and AsyncStorage durability
assumptions apply. Physical-device/browser/export verification is not performed
for this pure domain/repository phase. XP-3 has not begun.
