# ASCEND SQLite XP Lab

合成データだけを扱う独立実験です。productionのSession/XP/Coinsや画面に接続しません。

```sh
npm ci
npx expo start --go --lan --port 8161
```

OPENはschema初期化のみ、ACTIVATE操作で初めて合成activationを作ります。
合成Sessionは固定IDなので繰り返しても総XPは15です。CLOSE/REOPENとreloadで永続性を確認できます。
ROLLBACK PROBEとHOLDは専用DBでだけ動作します。実データのresetやdevice clock変更は不要です。

検証コマンドはrepository rootから実行します。

```sh
cd my-app
node --require ./tests/register.cjs --test tests/xp-sqlite.test.cjs
node --require ./tests/register.cjs ../experiments/xp-sqlite-2fb/tests/benchmark.cjs
npm test
npm run typecheck
npm run lint
node_modules/.bin/tsc --noEmit -p ../experiments/xp-sqlite-2fb/tsconfig.json
```

実験のexportとweb配信は実験directoryから行います。

```sh
npx expo export --platform all --output-dir /tmp/ascend-xp-sqlite-export
node tests/serve.cjs /tmp/ascend-xp-sqlite-export 8156
```

http://127.0.0.1:8156 を開きます。WASMのためCOOP/COEP headersが必要です。
実機確認は `my-app/docs/PHASE_XP_2F_B_SQLITE_VERIFICATION.md` の手順に従います。
Node実SQLiteの結果をnative Expo/Hermesの実行結果として扱わないでください。
