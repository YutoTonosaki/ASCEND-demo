# Phase XP-2F-B — Isolated SQLite XP Storage Proof of Concept

## A. 環境・互換性監査

AGENTS.md指定のSDK 57資料、実際のSDK 58 SQLite資料、package/lock/config、
XP-1〜XP-2Eの契約とtestsを確認した。productionはExpo 58.0.19、React Native
0.88.0、React 19.3.0、AsyncStorage 2.2.0。実験は同じExpo/RN/Reactを固定した。
expo-sqlite 58.0.18をSDK対応の`expo install`で実験内だけに追加した。

SDK 58のSQLiteはExpo Goのnative moduleとして利用可能。ただし今回iPhone、Android、
simulator、native Hermesを実行していない。Node実行時SQLiteは3.49.1、installed
Expo SQLite vendor headerは3.53.3。この違いも含め、Node結果はnative互換性の証明ではない。

資料は https://docs.expo.dev/versions/v58.0.0/sdk/sqlite/ 。通常のasync transactionは
別queryを巻き込む可能性がある。exclusive APIも新connectionを作るため、本実験では
private connectionを明示的に作り、FK設定と確認後に明示的SQL transactionを使った。

## B. 追加・変更ファイル

追加先は`experiments/xp-sqlite-2fb/`。

- `src/schema.ts` — relational schema、CHECK、PK、FK、indexes。
- `src/database.ts` — SQL実行portと同一DBのqueue。
- `src/expo-database.ts` — private Expo SQLite接続、transaction、close。
- `src/evidence.ts` — 最小証拠へのprojectionと検証。
- `src/repository.ts` — initialize、activate、read、apply、audit、receipt、close。
- `src/synthetic.ts` — native/web用の固定合成Session。
- `App.tsx`、`index.ts` — 明示操作だけの独立検証harness。
- package/lock、app/Metro/TypeScript設定、`.gitignore`、README。
- `tests/` — Node実SQLite adapter、fixture、process終了worker、benchmark、web server。
- `my-app/tests/xp-sqlite.test.cjs` — 既存suiteに加える実SQLite integration tests。
- このreport。

参照箇所は `experiments/xp-sqlite-2fb/src/schema.ts:3`（制約）、
`src/expo-database.ts:5`（private接続）、同`:26`（transaction）、
`src/repository.ts:45`（保存state検証）、同`:74`（初期化）、同`:95`（activation）、
同`:140`（day検証）、同`:169`（full audit）、同`:191`（apply）。
XP-1は `my-app/src/xp/domain.ts:9` と `my-app/src/xp/level.ts:19` を参照する。

既存の未commit XP-2B/XP-2E作業を保持した。既存production source、package/lock、
configuration、SessionRepository、UI、avatarを本phaseでは変更していない。

## C. 依存関係と設定

実験自身のpackage/lockにExpo 58.0.19、React/RN、web runtimeとexpo-sqliteを保存。
`expo install expo-sqlite --npm`で~58.0.18が選択された。productionに依存追加なし。

実験内MetroにWASM asset、pure domain用watchFolder、COOP/COEP headersを設定。
web exportはworkerとWASMを含む。static配信にも同じheadersが必要。
AsyncStorageへのfallbackは存在しない。利用できない環境はエラーとなる。

インストール時auditではmoderate 3件を確認した。対象はexpo、@expo/fingerprint、
minimatchの依存経路。無関係なupgradeや`npm audit fix --force`は実行していない。
初回のsandbox内npmが応答しなかったため終了し、専用/tmp cacheで実験内installを完了した。

## D. Schemaと制約

SQLite user_version/schema_version/rules_versionはいずれも実験version 1。

- `xp_metadata` — schema/rules/DB名とactivation済みflag。
- `xp_activation` — 元のinclusive activatedAt。singleton。
- `xp_excluded_sessions` — 正確な除外Session ID。PK lookup。
- `xp_daily_awards` — localDay PK、既存deterministic award ID UNIQUE。
- `xp_session_receipts` — Session ID PK、startedAt、captured calendar、XP証拠hash。
- `xp_set_evidence` — Session-scoped set PK、confirmedAt、全actual、検証可能なeligible cache。
- `xp_quarantine_issues` — day/Session/reason PK、競合hash等のdetail。

receiptsとissuesはdayをFK参照し、setsはreceiptをFK参照する。amountは整数かつ
0/15/30/45/60のみ。全接続でforeign_keysを有効化し、transaction内でも確認する。
SQL制約に加え、actual、calendar、activation scope、hash、eligible count、日次awardを検証。
ゼロXP receipt、ineligible/zero confirmed actualも保存。表示名・planned targets・Growthは
複製しない。Level/総XPをmutable列として保存せず、SUM(awards)とXP-1から導出する。
activation flagとrowの整合性を検証し、row欠損による再activationを拒否する。

## E. Transactionと復旧

DB名は`ascend-xp-sqlite-lab-<name>.db`に限定。暗黙のDB生成・activationはない。
Expo connectionは`useNewConnection:true`で開き、外部にraw connectionを公開しない。
全query/closeはDB名のqueueを通し、writeは`BEGIN IMMEDIATE`、readは`BEGIN`でsnapshot化。
FK ON、busy_timeout 250ms、WAL、synchronous FULLを設定する。

receipt、全set evidence、award、quarantineは同じtransactionでcommit/rollbackする。
論理commit点はSQLite COMMIT。COMMIT前の例外でrollbackし、rollback確認不能な接続は
破棄する。COMMITが成立して応答だけ失われた場合は、新接続でdurable receiptを読み、
同じSessionを再加算しない。newlyRecoveredXPは成功call前後の総XP差でありSession配分ではない。

busy/lockedは明示エラー。無限retry、optimistic XP、reset、独自COW/journalはない。
同一processのqueueに加え、SQLiteが別connectionのwriterを制御する。native hardware
永続性、OS crash、fsync実装まで保証するものではない。

applyは渡された合成Sessionを検証するだけでproduction historyを読まない。
将来のcallerはdurably saved Sessionを供給する必要がある。このsource契約の実接続は未実装。

## F. XPルール一致

XP-1の`eligibleXPActual`、15/60 constants、daily identity、Level関数を再利用。
5 reps/20 seconds、既存weight検証、inclusive activation、保存済みlocalDayを維持する。
active/incomplete、pre-activation、excluded Sessionは付与対象外。現在timezoneで補完しない。
全履歴を毎回読み直さず、対象日とSession IDに対するindexed queriesで処理する。
通常readの件数集計や総XP SUMは履歴規模に依存する。全処理が定数時間という主張はしない。

## G. Quarantine

known missing sourceは保存済みdayを隔離。変更されたXP証拠は元/変更先の判明する両日を隔離。
metadata-only変更はhashに含めない。同一IDの異なる新証拠も二重保存せずdayを隔離する。
既存awardは保持し、隔離日は新receiptを追加しない。無関係な正常日は同じtransaction内で継続。

未知のmissing identity、invalid Session、context欠損はbatch全体を変更せずglobal issueを返す。
DB evidence/hash/FK/award破損はsource conflictへ変換せずエラーにする。自動修復・解除なし。
将来の解除には、元receiptとの一致、関連する両日・global IDの再監査、保留理由の明示的解決を
transactionで記録する契約が必要。sourceが読めただけでは解除しない。

## H. テスト結果

- `npm test` — **866成功、0失敗**。既存819件と新しい47チェックを含む。
- production `npm run typecheck`、`npm run lint` — 成功。
- 実験のTypeScriptチェックと、repository rootからの明示的ESLint — 成功。
- iOS/Android/webの最終`expo export --platform all` — 成功。
- `git diff --check` — 成功。
- native実機/simulator — 未実施。

実験外からのESLint指定をmy-app内で行った初回コマンドは対象外pathとして拒否された。
repository rootから明示configで実行し、成功を確認した。lint ruleは無効化していない。
補助的process samplingは自動承認reviewの利用上限で実行されなかった。
通常のtest/benchmarkで検証を継続した。

mock DBだけのtransaction検証は使用せず、Node組み込みの
実SQLiteでRepositoryの同じSQLを実行した。native adapterの動作は別の検証範囲。

counts 0〜5、同日/別日、cap、PR/Growth非依存、全actual、ゼロreceipt、historical除外、
inclusive boundary、duplicate IDs、metadata変更、missing context/source、cross-day conflict、
並行connection、途中writeごとのrollback、schema/activation中断、ack喪失、close/reopen、
unsupported version、破損証拠、FK/unique/CHECKを検証。

実SQLiteのpage quotaでSQLITE_FULLを発生させた。最初の20-set fixtureは空きpageに収まり
期待したエラーが出ず失敗したため、600-set fixtureに変更してrollbackを確認した。
process終了testsは初回TS preloadがstartup deadlineに達した。workerをpure Node SQLにして、
COMMIT前後のSIGKILLと新接続での監査を確認した。productルールを緩める変更はない。

## I. 容量・性能

benchmarkはNode実SQLite、macOS、WAL/FULLで実行。4種目×3 sets、2 Sessions/日。
各件数で独立3回のbulk/逐次投入、repeat/state read/lookupは各20回を行う。
bulk/audit/reopenのp95は3標本しかなく、分布の強い推定にはならない。
DB/WAL/SHM、checkpoint前後とclose後、逐次保存量、median/p95を記録する。
Node process peak RSSは全benchmarkの累積high-waterでありdataset単独やnativeのmemoryではない。

総XP query欄はmetadata・件数も含むRepository state readで、裸のSUMだけの時間ではない。
reopenはconnectionの開き直しで、OS cacheのcold restart時間ではない。
既存AsyncStorageのNode memory-adapter timingと、実SQLite disk timingを直接比較しない。

実測結果。時間欄はmedian / p95、単位ms。bulk/逐次total/audit/reopenは各3回、
通常Sessionは件数×3、repeat/read/lookupは各60標本。全unit suite/exportと並行していたため、
host負荷によるばらつきも含む。

| Sessions | bulk | 逐次total | 単一Session | repeat |
| --- | --- | --- | --- | --- |
| 100 | 2044.24 / 5744.27 | 2289.96 / 3045.58 | 6.63 / 149.57 | 8.13 / 110.26 |
| 500 | 11170.71 / 11411.02 | 10691.36 / 15132.26 | 6.26 / 159.38 | 10.35 / 182.02 |
| 1000 | 12766.51 / 15996.03 | 12837.96 / 23134.32 | 6.66 / 47.32 | 11.01 / 73.85 |
| 5000 | 34146.57 / 47515.84 | 42369.82 / 109110.43 | 7.88 / 32.88 | 16.60 / 58.04 |

| Sessions | state read | receipt lookup | full audit | connection reopen |
| --- | --- | --- | --- | --- |
| 100 | 0.42 / 21.82 | 1.22 / 39.02 | 559.03 / 803.19 | 2.96 / 3.62 |
| 500 | 0.46 / 3.58 | 1.08 / 18.97 | 3491.14 / 4662.77 | 3.40 / 4.13 |
| 1000 | 0.52 / 5.76 | 1.12 / 15.27 | 3284.95 / 4874.68 | 9.29 / 11.88 |
| 5000 | 5.10 / 13.40 | 1.24 / 5.18 | 6072.88 / 10946.37 | 9.18 / 17.57 |

| Sessions | close後DB bytes | bulk後WAL bytes | bulk後SHM bytes | bulk後合計 bytes | checkpoint後合計 bytes | 逐次保存後合計 bytes |
| --- | --- | --- | --- | --- | --- | --- |
| 100 | 405,504 | 457,352 | 32,768 | 494,216 | 438,272 | 4,501,032 |
| 500 | 1,794,048 | 1,854,032 | 32,768 | 1,890,896 | 1,826,816 | 5,852,928 |
| 1000 | 3,518,464 | 3,588,552 | 32,768 | 3,625,416 | 3,551,232 | 7,679,816 |
| 5000 | 17,485,824 | 17,637,752 | 65,536 | 35,189,112 | 17,551,360 | 21,471,144 |

checkpoint後WALは0、close後はWAL/SHMとも0。各件数の3試行で上記file sizesは一致した。
Node process累積peak RSSは100/500/1000/5000で、それぞれ114.1/125.8/156.2/404.4 MiB。
baselineや過去datasetのallocationを含み、nativeの追加memory量ではない。
bulk入力を丸ごとprojectionする現PoCはmemoryもbounded batchもproduction水準に確定していない。

5,000 Sessionsのclose後DBは約16.68 MiB、bulk後一時合計は約33.56 MiB。
小さいentryのAsyncStorage v3と比べても、SQLiteの保存量が必ず小さいとは確認できなかった。
一方、通常更新に独自COW revisionを残し続ける処理は不要であり、容量管理の対象をDB/WALへ集約できる。
本測定はfilesをOS cacheから完全に排除したcold I/O試験ではない。


## J. Native/web互換性と実機手順

初回および最終のiOS/Android/web exportは実行。Hermes bundle生成はnative実行ではない。
実iPhone/Android/simulatorは利用していないため、native persistence・性能は未検証。

browser実SQLite WASMでは、専用originでOPENの未activation状態、合成Session +15、
同一Session再実行+0、rollback probe、close、page reload、reopen後の15 XP保持とfull auditを確認。
確認したbrowser console errorは0。webのdisk-full/kill/performanceまで検証したという主張はしない。

```sh
cd /Users/tonosaki/Desktop/PF/ASCEND/experiments/xp-sqlite-2fb
npx expo start --go --lan --port 8161
```

1. SDK 58対応Expo Goで、この実験のQRを開く。ASCENDやExpo Goの実データをresetしない。
2. OPEN。初回はXP 0/Level 1/activatedAt null。再試験では既存合成15 XPでもよい。
3. ACTIVATE + SYNTHETIC SESSION。totalXP 15、receipt/set各1。
4. 再度実行。newlyRecoveredXP 0、totalXP 15。
5. ROLLBACK PROBE。rollback verifiedと同じ総量。FULL AUDITも成功すること。
6. CLOSE → OPEN、Expo reload、実験終了/再起動 → OPEN/AUDIT。同じ15 XP。
7. HOLD UNCOMMITTED TRANSACTIONを使う隔離試験では10秒以内に実験を終了し、次回auditで
   未commit probeが残らないことを確認。これは合成DB限定で行う。
8. iPhone機種/iOS/Expo Go版、Android機種/OS、consoleと失敗stackを記録する。

static webは`tests/serve.cjs`でCOOP/COEPとWASM MIMEを付けて配信する。headersなし環境へ
黙ってAsyncStorage fallbackしない。実験export/harnessだけに設定を限定している。

## K. AsyncStorage v3との比較

SQL schema、PK/FKとtransactionで、COW tree、root switching、pending journal、object GCを
XPの通常保存から除ける。実SQLiteのrollback/ack recoveryに根拠がある。一方、indexesを含む
DB footprintがJSON byte合計より必ず小さいとは限らない。WAL/SHMも余裕が必要。

native bridge cost、Expo vendor SQLite版、web WASM/OPFS、端末storage pressureは別条件。
Nodeのp95が200ms未満でもnative目標達成を宣言しない。通常処理はwhole-history replayを避けるが、
state aggregate/full auditは規模に依存し、bulkは大きな入力をメモリに保持する。

## L. Production migrationへの残作業

native検証、容量/latency基準、source durability契約、legacy backup/fingerprint/parity、
cutover markerとrollbackを別途承認・実装する必要がある。DBを準備できただけではauthorityを
切り替えず、旧AsyncStorage ledgerを保持したまま検証する。新DBへの通常award開始と旧writerの
停止を単一coordinatorで制御し、二重authorityを作らない。本phaseにはその実装はない。

## M. 推奨

isolated SQLite方向はCONDITIONAL GO。production移行・XP-3接続はnative合格と別承認まで保留。
Node実SQLiteとweb WASMでtransaction/永続性の根拠が得られたが、native/Hermesのp95 200ms目標、
実機storage failure、startup memoryをまだ確認できていない。
