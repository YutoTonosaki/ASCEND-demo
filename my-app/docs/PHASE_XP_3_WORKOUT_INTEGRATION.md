# Phase XP-3 — Workout XP Integration, Activation, and Recovery

実装開始: 2026-12-13、仕上げ: 2026-12-14 (America/Vancouver)。判定: CONDITIONAL GO。
本phaseでCodexによる実機実行はしていない。XP-4は開始していない。

## Audit / preserved baseline

AGENTS.mdのSDK57資料、実際のSDK58 SQLite reference、XP-2F-C、ProductionXPRepository、
SessionRepository/Provider、LiveWorkout/Summary/History、root Providers、Growth/Rewards/Season、
AppState、HOME/PLAYER、EN/JA・既存controlsとtestsを確認した。
開始時はLabの5 re-export filesとNode test adapterに未commit変更があった。これらは変更していない。
既存XP-1/Level公式、SQL schema/rules、authority key/name、SessionRepository、Growth/PR/OVR、
Rewards/Coins、Career/Club、Match/Season、PLAYER、3D assetのproduction sourceは維持する。

## Files / architecture

- `src/xp/controller.ts`: repository portを受けるroot-owned event drain、hydration guard、coalescing、stale state、dispose。
- `src/xp/provider.tsx`: SessionProvider内側のXPProvider、同じ`localStorageAdapter`を使うfactory、AppState listener、connection lifecycle。
- `src/xp/sqlite/native.ts`: Expo adapterのlazy importとWeb SAB/isolation guard。import failureはXP境界内で捕捉する。
- `src/xp/sqlite/production.ts`: readonly `sessionState`、optional queue/work timing、missing contextをcoreで分類するため冗長なpre-projectを除去。
- `src/sessions/provider.tsx`: successful commit後の完成ID subscriber。SessionRepository/schemaは変更しない。
- `src/app/_layout.tsx`: XPProvider追加。従来Providersの相対順序は維持。
- `src/components/xp/progression.tsx`、HOME、既存SessionSummary: compact XP activation/status UI。
- `src/localization/locales/en.ts`、`ja.ts`: semantic `xp.*` keys。
- `tests/xp-integration.test.cjs`、`tests/fixtures/xp3.cjs`、`tests/browser-xp-workout.cjs`。
- `tools/benchmark-xp3.cjs`: isolated Node/actual SQLite benchmark。
- このreport。

ProviderがSession hydrationをpending/ready/errorで渡す。XP stateはstatus/summary/stale/busy/error/
globalIssues/lastSuccessfulReconciliationと現在表示中のSession receipt状態を持つ。
progressは既存`levelProgress(totalXP)`だけから導出する。unavailableを0 XPで置換しない。
最後のconfirmed summaryを残す場合はstaleと表示し、最新の保存成功とは扱わない。
通常画面にSQL内部エラー・IDs・開発用操作を表示しない。

## Activation sequence

```
HOME: ACTIVATE XP → explanation → CANCEL (no write)
                            → CONFIRM
Session hydration ready → inspect → prepare if safe → activate
  → durable Session IDs exclusion + original boundary in SQL transaction
  → activation readback → load → publish → reconcile only after activation
```

開始前のcompleted Workoutsは除外、active Workoutは後のcompleted commitで対象になり得る。
同時刻のorderingは既存exact-adapter queueに従う。repeat/ack lossでもoriginal boundary/exclusionsを
置換しない。prepare成功・activate失敗ならinactive/preparingを維持し、明示再試行する。
準備中にSession hydrationが失敗した場合もactivationを開始しない。
startup、foreground、Workout completion、Summary/Historyの描画からactivate/prepareしない。
valid legacy v1/v2はmigration-requiredで停止し、raw bytesを保持する。移行未実装の方針は不変。

## Completion / failure / recovery sequence

```
final actual set → SessionRepository.commit resolves
 → SessionProvider publishes normal saved data + notifies completed Session ID
 → existing LiveWorkout onComplete / Coins / Growth Presentation / Season continue
 → root XPController queues apply([ID]) independently
 → ProductionXPRepository rereads validated durable Session
 → SQL receipt/evidence/day award transaction → readback → root state
```

completed notificationはAsync commit成功後のみで、listenerの同期例外がWorkout成功を失敗へ変えない。
XP PromiseをLiveWorkoutはawaitしない。UIを閉じてもroot controllerが処理する。
lost Session write acknowledgmentでcommitがrejectした場合は通知しない。durable completed Sessionは
restart/foreground/manual retryから回復できる。SessionRepositoryの元のwrite/retry契約は変更しない。

```
XP write/readback failure → saved Workout/PR/Growth/Coins remain
 → XP unavailable/stale + retry → one bounded state read (may discover committed XP)
 → explicit retry/foreground → validated durable Sessions → idempotent reconcile

termination after Session commit → restart
 → read existing XP authority (never activate) + successful Session hydration
 → existing active account only → reconcile → missing receipts committed once
```

load/recovery/activation/completed IDsのpending flags/Setを単一drainで処理する。重なるrequestsはcoalesceし、
in-flight中のnew completionを次batchで処理する。failed recovery中のcompletionもbounded follow-upを行う。
既知のglobalIssuesがあるときは、new completionもpartial applyではなくfull reconciliationへ回す。
これにより日付不明のsourceが残ったまま、別日の完了通知でglobal blockが消えてXPが追加されることを防ぐ。
readonly receipt inspectionが失敗した場合も、保持する累計をstale/unavailableにする。
自分のerror/data更新では再試行しない。foregroundはnon-active→active transitionだけを受ける。
set毎・navigation毎のfull scanはしない。explicit retryは一操作で、無限retry/backoff loopはない。
追加outbox/ledgerは作らず、durable Session historyを回復源にする。

cleanupはsubscriber/AppState listenerを外し、in-flight operation終了後にconnectionを閉じる。
旧controllerはpublicationを抑制する。新instanceは同じadapter/name queueとSQL constraintsで保護される。
React Strict Modeのeffect replayも同じdispose/reopen契約を使う。実機Fast Refreshの全操作を検証したと
主張しない。cross-process atomicityは引き続き保証しない。

## Rules / calendar / Level / quarantine

XP-1を維持: eligible confirmed actual setごと15 XP、5 reps/20 seconds、captured localDayごと最大60。
PR/Growth不要。weighted actualの既存validationは不変。0 XP receiptも保存する。
日付はsaved completionContextだけを使用。現在timezoneで過去日を再計算しない。
DST/travelで既存awardは移動しない。device-clock変更の防止はなく、rollbackでactivation以前のtimestampに
なったcompletionは除外され得る。future time、clock不整合は既存validationに従う。

Levelは既存cumulative formulaから導出。Level報酬、OVR増加、Coins、weekly/streak bonus、skill pointsなし。
Levelを独立保存しない。BigInt thresholdsをUIからJSON保存しない。

known missing sourceは該当日、changed XP evidenceは判明した旧/新日をquarantineし、awardsは減らさない。
metadata-only変更は競合にしない。不明calendar scopeはunsafe batchをglobal block。
corrupt/unsupported/unreadable sourceやDBは書込停止。自動repair/reset/quarantine解除をしない。
read-only session inspectionはexclusions、saved receipt/source fingerprint、日内quarantineを確認し、
Summaryを開くだけではapply/reconcileしない。root startup/foreground recoveryとは区別する。

## Minimal UI / attribution

HOMEだけに開始確認・Level・保存済みtotal XP・状態・retryを追加。5 tabs、PLAYER、既存Cardは維持。
current-day金額の新APIは作らず、HOMEには日次上限のルールだけを表示する（仕様の任意項目）。

Summaryはprocessing / saved / no eligible / day cap reached / pending recovery / unavailable /
excluded / blockedを区別する。額は**confirmed cumulative total**で、今回のWorkoutの獲得額ではないと説明。
Session XP allocationや`newlyRecoveredXP`を今回の獲得XPとして表示しない。
read-only receiptが確認できなければ保存成功と表示しない。0とfailureを混同しない。
表示中のIDだけをinspectし、閉じた後に遅いreadが返っても過去detailを再公開しない。

Actionは既存accessible button/disabled stateを使用。confirmationはHOMEのscroll内に置き、cancel可能。
EN/JA、wrapping、small screens、拡大文字、Reduce Motionに対応する静的UI。native VoiceOver/
Dynamic Type/safe areasはphone acceptanceが必要。XP-4のprogress barやanimationを先行実装しない。

## Platform / dependencies / security

依存追加・upgrade・platform configuration変更なし。Expo SDK58、expo-sqlite58.0.19を維持。
WebではWASM/worker、SharedArrayBuffer、cross-origin isolation、COOP/COEP headersが必要。
main applicationの実SQLite pathをbrowserで検証する。Lab成功だけで代用しない。
adapter import/open失敗はXP unavailableとし、他のtabsは利用可能。AsyncStorageへのfallbackはない。
SQLite schema1/rules1、DB `ascend-experience.db`、authority `ascend.experience.v1` version3は不変。
実験DB・合成XPをproductionへimportしない。

XP-2F-Cのaudit 19 affected dependency reports (Critical1/High4/Moderate14)は未解決。
今回package/lockは変更していない。cross-spawn/CLI等だけでなくSVG関連もあり、無害とは評価しない。
今回新たなdependency/remediationはなく、強制更新しない。一般release security対応は別task。

## Verification / initial corrections

- 初回focused tests: 19 passed / 1 failed。fixture生成を2回呼び別Session IDを通知していた。
  同一durable fixture IDを保持する修正後に通過。eligibility/XP validationは緩和していない。
- 初回type/lintはJA dictionaryの挿入位置ミスとnullable completedAtを検出。object内へ移動し、
  completed statusの型guardを明示。lint ruleを無効にしていない。
- 初期focused SQLite合同: 95 passed / 0 failed (new25 + prior70、actual Node SQLite + mocked lifecycleを区別)。
- 追加のdrain/error/closed-detail safeguards後に27 passed / 0 failed。さらにdefinitive corrupt authorityを
  transient errorで隠さない分類を追加。最終レビューでは、既知のglobal blockを新完了のpartial applyで消さない
  actual SQLテストと、readonly inspection失敗で累計をstaleにするmockテストを強化した。
  最終重点suiteは **99 passed / 0 failed** (新規29 + 既存70、全918件の内数)。
- full suiteは途中版914 passed / 0 failed、次の版916 passed / 0 failed。最後の分類修正を含む全suiteは917 passed / 0 failed、exit 0。その後の最終read/global guardを含む全suiteは **918 passed / 0 failed**、exit 0 (既存889 + 新規29、subtests含む)。
- 重点suiteはactual Node SQLiteテストとmock lifecycle/pure Levelテストを含む。全99件をnative SQLite実行とは扱わない。
- TypeScript/lint、asset verification、git diff --checkは最終再確認でpassed。実験/AVS/PLAYERのsourceやpackage/lockは変更していない。
- `next.active === null`ガードは、incomplete setごとのcompleted配列走査を避けるもの。現ソースの全918件・重点99件・type/lint/exportと実Workout browserで確認した。
- iOS/Android/web all exportが通過し13 static routes、main SQLite worker/loader chunkを生成。
  現ソースの最終all exportもexit 0、`/tmp/ascend-xp3-acceptance-export`にiOS/Android Hermes bundlesと13 static routesを出力。Hermes compilationとnative実行を混同しない。
- `browser-xp-workout`: 最終固定ソースの`/tmp/ascend-xp3-acceptance-export`を配信し、main production SQLite/WASMでEN/JA通過、exit 0。
  unknown completion contextを投入した後、別日の実UI完了でもtotal120とglobal issueを保持することも確認。明示activation/cancel、15→30→45→60→60、
  intentional XP failure/retry（普通のWorkout/Growth/Coinsは成功）、reload、day2 durable recovery→120 XP/Level2、
  unchanged Coins on Level/recovery、History read、legacy blocked、unsupported SAB containmentを確認。
  390/320px、JA 1.5x font+line-height、Reduce Motion、no horizontal overflow/page exceptions。
  JA XP panel screenshotを目視確認した。native Dynamic Typeの証明ではない。
- browser初回: QA static hostのextensionless `/train` reloadが404。hostの`.html`解決を修正。
  次は60 XPの上限説明と累計の2要素にselectorが一致し、exact cumulative labelへ修正。
  次はTRAIN reload後にHOMEへ移動せず非表示HOMEを待っていた。手順を修正後通過。
  これらのためにproduct XP計算、UI、旧assertionを変更していない。
- 既存production browser 28 scriptsを実行。初回25 passed / 3 failed。audit/Coachの404はQA favicon配信修正後に両方exit 0。
- 残るCinematicの初回reveal stage wait timeoutは、単独で全14 scenariosをassertion/clock/timeout未変更で再実行してexit 0。初回timeoutの原因は確定していない。並列負荷が原因と断定せず、product sourceを変更していない。
- 最終的に既存production 28 scriptsが再試験込みですべて成功。対象: audit、AVS、Cards、Career、Coach、Input、Growth、Localization/Polish、Match cinematic/history/integration/resolution/rewards、Overlays、Presentation、Rating Details、Records、Seasons、Rewards、Sessions/Session Progression、SHOP/purchase-fix/UX/expansion、Squat PR、XP-production (main scope)。
- `browser-shop-ux-compare`はreference比較用capture utilityのため対象外。既存assertionを削除/緩和していない。
- 既存28の一括実行は`/tmp/ascend-xp3-final-export`、Cinematic補完は`/tmp/ascend-xp3-verified-export`。最後のerror分類/通知ガード補強はXP専用のguardで、現ソースは新XP browser、全918 tests・重点99 tests/type/exportで再確認済み。
- Growth DebugはIPv6 localhostの待受へIPv4接続した初回と、cold compile253秒がtest180秒を超えた
  次の試行で失敗。実待受URLとcompile完了を確認した再試験はexit 0。open/refreshのzero writes、decimal data、corrupt/retry、320/390px、production入口不在、page errorsなしを確認。assertion/timeoutは緩和していない。
- Dev Metroには既存SVG `accessible={false}` 警告、NO_COLOR/FORCE_COLOR notices、既存validatorの `xp/ledger.ts → activation.ts → ledger.ts` require cycle警告が見えた。parserはmodule初期化時に相互呼出しせず、Node/WASMのactivation/reloadは成功したが、新production Hermes pathはphone acceptanceが必要。警告隠蔽や依存upgradeをしていない。
- SHOP regressionが生成した9枚のtracked screenshotsは今回開始時にcleanで、testの出力先であることを確認して元に戻した。XPと無関係な画像差分を残さない。
- ブラウザ実行ツールは外部`/tmp/ascend-xp2fc-qa`、cached Chromium 1234を使用。SDK/runtime依存は増やさず、`/tmp/xp3-chrome.cjs`のlaunch設定だけで既存scriptsへbrowser pathを指定。通常profileや実phone dataは使わない。

## Performance

`node tools/benchmark-xp3.cjs`。100/500/1000/5000 histories、20 normal new completed Sessions/規模。
real SessionRepository → completion notification → XPController → production repository → actual Node SQL。
AsyncStorageはmemory adapter。React/native bridge/renderは含まず、controller publicationまでのAPI時間。
full test/exportと並行したhost負荷下の値であり、native FPS/latencyや安定した端末p95を推定しない。
initializationはload+prepare、activationのbulk exclusions時間とは別。Session commitはrepository全体。
XP apply workはSession reread/validation/SQL/readbackを含む。queue待ちはexact-adapter queue分で、SQL-name
queue内の待ちはwork時間に含まれる。publication overheadはnotification→controller更新からrepository時間を引く。

測定値 (ms)。p95は20標本のnearest rank、初期化/full reconciliationは各1回。

|履歴Sessions|初期化|Session commit p95|XP apply work p95|adapter待機 p95|controller publication追加 p95|full reconciliation|
|---:|---:|---:|---:|---:|---:|---:|
|100|78.81|263.02|171.83|0.02|0.34|405.91|
|500|20.15|1128.41|681.30|0.02|0.67|1305.61|
|1000|22.76|1408.44|965.64|0.02|0.24|945.17|
|5000|16.66|19491.78|9868.23|0.02|1.27|9346.64|

5,000件では既存Session commitだけでもp95約19.5秒、追加XP applyは約9.9秒だった。
この規模で快適性・200ms目標は未達。Node/host競合下の測定でnative値ではないが、無視しない。
queue待ちは逐次benchmarkで競合がほぼない条件であり、実利用の一般的な待機保証ではない。
初回browser実Workout+故意XP失敗+明示retryの累計15 XP到達はEN1684ms/JA2539msだった。さらに現ソース再確認ではEN751ms/JA946ms、正常な完了→XP saved表示は
EN998/1509/1503/1472ms、JA1826/988/1007/1015ms (各4標本)だった。これもPlaywright/React/他Provider込みのUI観測で、
SQL単体やnative p95ではない。
最終固定ソースのbrowserでは故意失敗+retryはEN1599ms/JA1027ms、正常完了→XP saved表示は
EN1034/1426/996/917ms、JA1228/925/1104/1265ms (計8標本、917–1426ms)を観測。
これらは単一の小さいfixture historyでのUI観測であり、native性能保証やp95推定には使用しない。
これは正常applyのみのp95ではなく、UI待機・故意失敗・retryを含む1標本ずつ。
Session whole-document storageによりend-to-endは履歴規模依存。
XP PromiseはWorkout navigationにawaitされないが、同期JSON parse/validationのJS負荷は残る。
正常なsingle-Session XP p95 <200msは目標であり、達成済み・constant timeと主張しない。

## Prior product-owner manual results

product owner報告: XP-2F-B iPhone/Expo Goの7項目（open/read、duplicate、audit、rollback、close/reopen、
kill/restart、uncommitted hold中kill）が成功。mainアプリの8項目（HOME、TRAIN/Builder、History、PLAYER、
PR、Career/Club/Season、Shop/Coins、unexpected XP不在）も成功。
Codex独立実行ではなく、hold終了時の正確なnative transaction stateは計測されていない。
これらは今回のproduction SQLite activation/apply/foreground pathのnative検証を意味しない。

## Physical iPhone acceptance

既存データを保持する。Expo Go/実データをresetせず、時計を変更しない。

```
cd /Users/tonosaki/Desktop/PF/ASCEND/my-app
npx expo start --go --lan
```

**すぐ確認できること**:

1. SDK58対応Expo Goで通常起動。History、Builder、PR、PLAYER OVR/能力値、Club/Season、Coinsを確認。
2. HOMEのXPは明示開始前は未開始。CANCELで変化なし。legacyなら移行必須と表示され、開始を強行しない。
3. 明示CONFIRMで開始。fresh accountはLevel1/0 XP。History/OVR/PR/Coinsは変化しない。
4. 通常のトレーニング時に1 eligible setを完成して保存: generic XP saved、累計15（fresh day/account）。
   incompleteの間は加算なし。追加eligible setsで日計最大60。確認だけのために運動を増やさない。
5. Summaryをすぐ閉じてもHOMEに保存が反映される。History再表示ではreceipt状態が一致し、追加付与なし。
6. Expo reload、終了/再起動、background→foregroundで同じXP。通常のCoins/Growth/PRは従来どおり。
7. EN/JA、大きなDynamic Type、VoiceOverのボタン/disabled状態、safe areas、scroll、small screenを確認。

**controlled isolated fixtures限定**:
- lost write/ack、busy、corruption、Session commit後・XP前の終了、midnight/DST/travel、Level-upは
  `tests/xp-integration.test.cjs` (actual Node SQLite) と `tests/browser-xp-workout.cjs` (main WASM)で再現。
- browser faultは専用incognito contextのWorker messageだけを一度失敗させる。production UIにfault/reset
  controlsはない。fixtureはdeveloperの通常browser profile、phone data、real workout historyへ書かない。
- Nativeの失敗注入/Level-up用test accountは本phaseに新設していない。実phoneで故意の破損やfake workoutを
  要求しない。native kill-gapを厳密に再現したとの主張もしない。隔離native harnessが必要なら別途承認する。

## Remaining XP-4 prerequisites

production pathのiPhone acceptance、Android、native AppState/Fast Refresh/VoiceOver、native large-history
latency/storage-pressureは未検証。legacy migration-requiredは依然blocked。Sessionの全体読み取り性能と
security advisory対応をrelease判断に含める。XP-4のPLAYER hierarchy/progress/Level-up演出/Skill Treeは
今回のscopeにない。新しいXP/outbox/Level報酬/自動migrationは導入していない。


## Acceptance coverage map

今回の新production pathのphysical iPhone実行は全行で未実施。

|確認項目|安全な検証方法|
|---|---|
|通常起動・開始前inactive・旧履歴維持|phone通常起動、HOME/Historyを読む|
|明示activation・fresh 0 XP/Level1|phoneで説明確認→CANCEL→CONFIRM|
|1 eligible set=15 XP|通常のトレーニングで完成後の累計を確認|
|追加sets・日次60 cap|自然なトレーニング範囲で確認。自動fixturesも検証済み|
|incompleteは対象外|未完了中のHOME確認。無理にWorkoutを増やさない|
|再起動・重複防止|保存後にreload/restart/foreground|
|Growth/PR/OVR/Coinsが独立|実際の旧値・通常の新結果と比較|
|XP失敗でもWorkout保存成功|isolated Node SQL/browser transport fault。実phone破損は禁止|
|Session commit後XP前の終了と復旧|isolated durable fixture/browser restart。native kill時点は未計測|
|Level-up・日付境界・timezone/DST|isolated fixtures。実phone時計を変更しない|
|unknown calendarのglobal block維持|actual Node SQL、新完了を追加しても既知block/既存XPを維持|

## Source references

- `src/sessions/provider.tsx:72`: durable commit後のnotification、activeがなくなるまで通知しない。
- `src/xp/provider.tsx:25`: root lifecycle、同じadapterのfactory、AppState/cleanup。
- `src/xp/controller.ts`: coalescing、known global issueのfull reconciliation、stale/error publication。
- `src/xp/sqlite/production.ts:309`: durable source reconciliation。
- `src/xp/sqlite/production.ts:362`: readonly receipt/source inspection。
- `src/components/xp/progression.tsx:29`: HOME、同`:100`: Workout Summary。


## Final outcome

固定ソースでfull unit **918 passed / 0 failed**、focused **99 passed / 0 failed**、TypeScript、ESLint、
asset verification、git diff --check、iOS/Android/web exportが成功。main XP browserは最終exportでexit 0。
既存production browser28 scripts + development Growth Debug1 scriptも再試験込みで成功。
新XP browserではlegacy/unsupported failure隔離、通常完了・daily cap・reload/recovery・Level、
known global blockを別日の完了で消さないことまで確認。実phoneのXP-3成功は主張しない。

判定 **CONDITIONAL GO**: functional integrationのsoftware検証は完了。ただしlarge-historyの長い
whole-Session read/queue占有、native acceptance/性能、既存security advisories、legacy migrationを
release判断前に扱う必要がある。200ms目標を達成済みと報告しない。XP-4は未着手。
Git commit/pushはしていない。今回の仕上げで起動した3台のQAサーバーは検証終了後に停止した。以前からのサービスは変更していない。
