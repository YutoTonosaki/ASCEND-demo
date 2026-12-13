# Phase XP-2F-C — Production SQLite Foundation

日付: 2026-12-12 (America/Vancouver)。判定: CONDITIONAL GO。
XP-3、Provider、startup/foreground、Workout、PLAYERには接続していない。

## Audit / scope

AGENTS.md、指定SDK57資料と実際のSDK58 SQLite資料、package/lock、SessionRepository、
shared queue、XP v1/v2/v3、root Providers、SQLite Labを確認した。開始時のGit treeはclean。
既存production sourceにはXPRepository/XPV3Repositoryの呼出元がなく、定義とtestだけだった。
これは実機内のデータ不在の証明ではない。実データは読まず、runtime detectionで保護する。

## Architecture / files

`src/xp/sqlite/`へLabのdatabase/evidence/schema/repository/Expo adapterを昇格し、Lab側は
同じコードを再exportする。実験は残り、default name guardは実験名のみ許す。
`production.ts`は本番境界、`native.ts`は明示factory。importだけではDBを開かない。
`tests/xp-production.test.cjs`と`tests/browser-xp-production.cjs`を追加。Node SQLite test adapterは明示name policyを受け取る。
既存XP-1、AsyncStorage XP、COW v3、SessionRepositoryおよびgameplay sourceは変更しない。

本番名は `ascend-experience.db`。実験名 `ascend-xp-sqlite-lab-native.db` と共有しない。
SQLite user_version/schema_version/rules_versionは1。既存7 tables・indexes・FK・CHECKを再利用。
追加の`xp_authority(identity TEXT PRIMARY KEY NOT NULL)`はmarkerとDBの一致を確認する。
receiptにはconfirmed actual evidence（不適格setも含む）を保持し、0 XP receiptも保存する。
XP-1がeligibilityとLevelの唯一の計算元。15/set、60/day、5 reps/20 secondsは不変。
Levelはdaily award SUMから導出し、独立保存しない。

## Authority / fresh preparation / migration policy

AsyncStorageの既存key `ascend.experience.v1` に、**legacy dataがないときだけ**次を置く。

```
{version:3,backend:"sqlite",database:"ascend-experience.db",
 identity:"unique preparation identity",state:"preparing"|"ready"}
```

このversion 3は以前のisolated COW v3形式ではない。既存v1/v2 parserは拒否し、old writerを
fail closedにする。古いアプリへのdowngradeは非対応。markerの削除・reset UIはない。

`load/inspect`はmissingをuninitializedとし、DBを開かず書かない。`prepare`は明示操作のみ。
既存DBにtableがあってmarkerがなければ初期化を拒否する。空DB確認後preparingを保存/readbackし、
SQL schemaとidentityを検証、read-only full audit後、readyを保存/readbackする。
readyの永続化がauthority publicationの論理commit点。AsyncStorageとSQLiteのatomic transactionを
仮定しない。preparingの中断は同じidentityで再試行する。ready保存後ack消失はloadで復旧する。
未公開DBにactivation/awardがあれば再初期化せずblocked。旧revision/backupの削除はしない。

valid legacy v1/v2はraw SHA-256 fingerprint付き**migration-required**。旧timestamp、exclusions、
receipt、0 XP、awards、Levelを含め元bytesを一切変更せず、DBも開かない。import/parity verification/
legacy migrationのauthority切替は未実装。ユーザー仕様の許可に従う意図的なsafe blockingであり、
移行成功とは報告しない。source変更は別fingerprintとして検知できるがmigrationを実行しない。
corrupt/newer/unreadable marker、SQL schema/identity不一致も保存済み内容を維持する。
ready DBがmissingの場合、Expo APIが空fileを作り得るがschemaの自動初期化・0 XP publicationは行わない。
古いbackupやAsyncStorage ledgerへfallbackしない。

## Production API / activation

`ProductionXPRepository`:
`prepare`, `load/inspect`, `activate`, `apply(sessionIds)`, `reconcile`, `audit`, `close`。
stateはuninitialized / inactive / active / migration-required / migration-interrupted /
temporarily-unavailable / evidence-conflict / corrupt-or-unsupportedを区別する。
missing SQL table等のdriver errorはtemporarily-unavailableの場合がある。どちらもsummaryを返さず、
0 XPに置き換えない。操作APIはfailureをrejectし、load/prepareはstateで返す。

activationはSessionRepositoryと同じexact StorageAdapter queue内でraw validated durable Sessionsを
読み、completed IDsを除外、clockを採取しSQL transactionで保存する。active Sessionは除外しない。
同じinstantではqueueの順番で先のcompleted commitは除外、後のcompletionはinclusive boundaryで対象。
readbackでtimestampと全exclusionsを確認してから返す。repeatは元activationを読み、clock/historyを
再採取しない。nested repository lockはない。

`apply`はSession IDsのみ受け取る。呼出元のactual evidenceは信用せず、shared lock内のdurable
Session documentから取り直す。`reconcile`はcompleted Sessionsと保存済receiptの欠損を突合する。
Session keyへの書込はない。activation/contextがない履歴を現在timezoneから補完しない。

## Transactions / quarantine / recovery

private Expo connectionはuseNewConnection、foreign_keys ON確認、WAL、synchronous FULL、
busy_timeout 250ms。writeはBEGIN IMMEDIATE、readはBEGIN。receipt/set/day/issuesを一transactionに
まとめ、COMMITがXP保存のcommit点。errorはrollback、rollback不明なら接続を閉じる。
XP resultは別transactionでreadbackしてsummary一致を確認する。ack/readback failureでもcommit済XPは
残り、明示retryは同じreceiptで増額しない。busyはbounded errorであり無限retryしない。

known missing receipt sourceはその日をquarantine、changed evidenceは判明した旧/新日を隔離。
metadata-only変更は競合にしない。不明calendar scopeはglobalIssuesでunsafe batchを止める。
既存awardsは下げず、独立性が証明できるhealthy dayだけ継続。quarantineは自動解除しない。
Session document自体のcorrupt/newer/read failureは全体をblockし、XPを保持する。
read-only full auditは全receipt/award/FK/evidenceを再検証する。通常readはsummary/version/metadata確認であり、
全disk内容の完全監査を毎回保証するものではない。

同一process/exact-adapter shared queueとDB-name queueは既存Session commitとの順序を作る。
SQLiteは別connection writerも制御するが、cross-processのAsyncStorage authority遷移や異なるadapter
wrapperまでatomicと主張しない。XP-3は単一shared factory/adapterを使う必要がある。
Session履歴自体は既存whole-document readのままで、reconcile全体がconstant timeとは主張しない。

## Dependency / platform

公式`npx expo install expo-sqlite --npm`でSDK58互換58.0.19を追加。Expo/RN/Reactの版は維持。
CLIがapp.jsonへexpo-sqlite pluginを追加。Metroは既存Three resolverを残しwasm assetとdev serverの
COOP same-origin / COEP credentiallessを追加した。static web hostingにも同headersが必要。
SQLite worker/WASM、SharedArrayBuffer、browser storage supportがない環境はunavailableとし、
AsyncStorageへfallbackしない。production entryに未接続なので通常app exportにSQLite moduleが
含まれるとは限らない。共有implementationのLab web export/browserも別に確認する。
export/Hermes compilationはnative実行の証明ではない。

## Dependency audit findings

`npm audit --json --fetch-retries=0 --fetch-timeout=15000`はexit 1:
**19 affected dependency reports (Critical 1 / High 4 / Moderate 14)**。独立した脆弱性の件数と
同義ではない。前phaseのmoderate3件という記録を今回の結果へ転記していない。
lock比較で既存package recordの変更は0、追加はexpo-sqlite/await-lockのみ。
今回列挙されたpackage/versionはすべて開始時lockにもあり、SQLite追加による新規対象はない。

- Critical: cross-spawn。@expo/spawn-async、debugger-shell、ESLint経由。主なadvisoryはWindows batch command injection ([GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m))。iPhone XP計算からの到達を示す証拠ではないが開発環境の問題として残る。
- High: @expo/cli → zod、node-forge（CLI/code-signing）、ws（Metro/dev middleware/devtools/RN依存）。[ws advisory](https://github.com/advisories/GHSA-37g9-w4hg-h9qr)。本調査でproduction bundleの全到達性を証明していない。
- Moderate: expo、fingerprint、TypeScript ESLint系、glob/minimatch、terser、react-native-svg/css-select/css-what。
  SVG selector経路はruntimeに関係し得るため「すべてdev-onlyで無害」とは扱わない。
  [css-what advisory](https://github.com/advisories/GHSA-4x64-245j-54h4)。不正SVG/selectorの実アプリ到達性は未検証。

Windows command injection、DoS、source-map disclosure等で条件が異なる。auditが提示するExpoやSVGの
major downgradeを採用せず、`audit fix --force`も行っていない。修正は互換性を検証する別taskが必要。
初回sandbox照会はDNS失敗、再照会は権限のあるnetworkで完了した。更新/依存変更はしていない。

## Verification

- 新規production tests: 23 passed / 0 failed。actual Node SQLiteを使い、v1/v2 safe blocking、120 XPと0 XP receipt保持、DB名分離、authority各失敗点、activation/completion競合、rollback、ack/readback消失、欠損DB/sourceを確認。
- SQLite重点suiteとの合同実行: 70 passed / 0 failed (新規23 + 既存47、subtests含む)。Node SQLはmockではない。fault injection部分は意図的例外であり実端末disk-fullの証明ではない。
- main TypeScript/lint、Lab TypeScript/lint、asset:verify: passed。GLB SHA unchanged。
- 共有コードのLab web export: passed、worker + 641KB WASM出力。Labのexpo-sqliteは58.0.18で、本番58.0.19との違いを残す。
- 隔離Chrome実WASM: open inactive、+15、duplicate+0、full audit、rollback、close/reopen、reload15保持: passed、page exceptionsなし。
- 初回browserはsandbox内launchで失敗。許可された一時browserで実行した際も、test側の存在しないrole=text selectorで失敗した。実際のJSON表示を待つselectorへ修正して再試験が通過。アプリロジック/SQLはこの再試験のために変更していない。
- 初期lost-ack testはread transactionのcommitにもfaultを入れていたため、未awardのケースを誤って期待した。receipt write後commitのみにfaultを限定して修正し、通過。product idempotencyを緩和していない。
- Full `npm test`: **889 passed / 0 failed** (866既存 + 23新規、subtests含む)、exit 0、約610秒。既存Growth/PR/OVR/Rewards/Career/Match/Season/Session/Coach/SHOP/PLAYER/AVSを含む。
- 最終production testを強化し、valid v2 fixtureに120 XPと0 XP receiptを同居させた再試験も23 passed / 0 failed。full suite実行後の変更はこのtest fixture強化とbrowser test/docsのみで、product codeは同じ。
- Main `env -u NO_COLOR CI=1 npx expo export --platform all --max-workers 1 --output-dir /tmp/ascend-xp2fc-export`: passed、exit 0。iOS/Android Hermes bundlesと13 static routes生成。cold buildは長時間を要したが、Metro event logとHermes processで進行を確認し、途中結果を成功扱いしなかった。
- `browser-xp-production.cjs` main scope: fresh startup、全5タブ、reload後もXP key未作成、page exceptionsなし: passed。
- 既存 `browser-rating-details`: EN/JA両方 passed。320px、拡大文字、aria-expanded、fractional/integer/Card維持、zero writes、reloadを確認。
- 既存 `browser-squat-pr-progression`: EN/JA両方 passed。実LiveWorkout確認、PR improved set 1、Core +0.02737288135593019 / Legs +0.10197740112994325、OVR46→46、Summary/History一致、history writes0。XPを接続せず既存Growthを維持。
- 既存 `browser-rewards`: passed、exit 0。daily10/same-day0/third-day40、新週、HOME/SHOP、再起動、failure/retry/corrupt、320px/拡大文字/reduced motionを保持。
- 既存 `browser-career`: passed、exit 0。未開始/Club inspect zero writes、explicit join/failure/retry/double tap、HOME/PLAYER一致、PR/Rating/Rewards/History維持、reload/corrupt、320pxを確認。
- 合計: 新規browser main/labの2 scopeと既存4 regression scriptsがpassed。既存assertionは変更していない。その他のlegacy browser全suite/開発Growth Debugは再実行していない。
- 最終 `git diff --check` passed。変更した既存gameplay sourceは0。git commit/pushはしていない。

## Product-owner physical results / manual retest

2026-12-12にproduct ownerがXP-2F-BをExpo Go/iPhoneで7項目確認したとの報告:
open/read、duplicate、read-only audit、rollback、close/reopen、kill/restart、10秒hold中kill。
最終totalXP15、Level1、receipt1、set1、quarantinedDays0、activatedAt `2026-09-21T00:00:00.000Z`。
duplicate newlyRecoveredXP0/globalIssues[]、rollback verified。Codexによる独立実行ではなく、
kill時の正確なnative transaction stateは計測していない。本phase本番APIの実機成功とは区別する。

本番smoke test（実データを保持、reset/時計変更不要）:

```
cd /Users/tonosaki/Desktop/PF/ASCEND/my-app
npx expo start --go --lan
```

SDK58対応Expo Goで開く。HOME → TRAIN Builder → 保存済History → PLAYER → CAREER → SHOPを確認。
OVR、PR、履歴、Club、Coins、Seasonが以前と一致し、startupでXP activation/migration/errorや合成XPが
出ないことを確認する。DB操作UIは追加していないので、本手順は通常app smokeであり本番SQL APIの
直接実機検証ではない。Android、native大規模性能、storage pressureは未検証。

## Reproduction of automated checks

```
cd /Users/tonosaki/Desktop/PF/ASCEND/my-app
npm test
node --require ./tests/register.cjs --test tests/xp-production.test.cjs tests/xp-sqlite.test.cjs
npm run typecheck
npm run lint
npm run asset:verify
git diff --check
```

Browser QAは外部`/tmp/ascend-xp2fc-qa`のPlaywright/Prettierのみ使用し、app依存に追加しない。
既存cached Chromium 1234を`ASCEND_QA_CHROME`で指定し、通常のユーザープロファイルを使わない。
`NODE_PATH=/tmp/ascend-xp2fc-qa/node_modules`、`ASCEND_QA_URL=http://127.0.0.1:8162`。
既存Rewards/Career scriptはbrowser path引数に未対応のため、外部`/tmp/xp2fc-chrome.cjs` preloadでlaunch executablePathのみ指定する。assertion/app codeは変更しない。初回は1259 browser未installでlaunch前に失敗した。
main exportはLabのheaders付き`tests/serve.cjs`で8162、Lab exportは8163に配信。
`ASCEND_XP_QA_SCOPE=main|lab`で新browser testを分離実行できる。

## XP-3 prerequisites

明示activationのproduct flow/Providerは別承認が必要。completed Session commit成功後にそのIDをapplyし、
失敗はWorkout成功と分離。起動/foregroundのreconcileは将来明示接続し、Session commit後・XP commit前の
terminationを回復する。saved completionContextを使用し、active/incompleteは対象外。
newlyRecoveredXPは今回commit差分、Session attributionは日内capのread-only配分であり同一ではない。
遅延evidenceで配分が変わり得る。legacyが存在すればmigration-requiredを解消する別の検証が必要。
本phaseはXP-3/XP-4、UI、Level報酬、Skill Treeを実装していない。
