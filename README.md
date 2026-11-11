# WhiteCanvas-extensions

WhiteCanvas の公式 Extension・Skin です。ソースを読めるように置き、インストール用の `.wce` は [Releases](../../releases) にあります。

| フォルダ | 内容 |
|---|---|
| `core/` | コア Extension（アプリに同梱され、アプリと一緒に更新されます） |
| `bundled/` | 同梱 Extension（アプリに同梱されます） |
| `extras/` | 同梱しない公式 Extension（必要な人だけ入れます） |
| `skins/` | Skin |

- このリポジトリは WhiteCanvas 本体のリポジトリから自動で反映しています。ここを直接書き換えても、次の反映で上書きされます。
- Native Runtime の実行ファイル（`bin/`）はソースには置いていません。`.wce` の中に入っています。
- 一覧（バージョン・ダウンロード URL・sha256）は [WhiteCanvas-registry](https://github.com/dolphinNa-lab/WhiteCanvas-registry) の `index.json` です。
- Release は Extension ごとに 1 件です（タグは `<id>`）。中に `<id>-<version>.wce` が直近 3 版ぶんと、対応する本体のバージョン（`minAppVersion`）ごとの最後の版が入っています。
