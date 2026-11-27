# WhiteCanvas-extensions

WhiteCanvas の公式 Extension と Skin です。

- **使いたい人**: WhiteCanvas の左パネルの Extension 欄 →「探す」から入れられます。手で入れるときは、下の「入手」のリンクから `.wce` をダウンロードし、WhiteCanvas の設定 → Extension からインストールします。
- **作りたい人**: 各リポジトリのソースをサンプルとして読めます。`manifest.json` が入口です。
- 各 Extension の説明は、リポジトリの `README.md`（英語）と `README.ja.md`（日本語）にあります（順に追加しています）。

名前のリンクはソース、「入手」のリンクは `.wce` のダウンロードページです。

このリポジトリに置いているのは、アプリと一体のコア Extension のソースだけです。コア Extension はアプリに入っていて、アプリの更新でだけ新しくなるので、ここでは `.wce` を配っていません（読むためのソースです）。それ以外の Extension・Skin は、1 つにつき 1 つのリポジトリで公開しています（外部の作者が作るときと同じ形）。

## 種類

| 種類 | 置き場所 | 入れ方 |
|---|---|---|
| コア Extension | このリポジトリの [`core/`](core) | アプリに入っています。外せません。アプリの更新でだけ新しくなります |
| 同梱 Extension | それぞれのリポジトリ | アプリに入っています。使わないものは無効にできます |
| 追加 Extension | それぞれのリポジトリ | 必要な人だけ入れます |
| Skin | それぞれのリポジトリ | 必要な人だけ入れます |

## コア Extension

アプリの基本機能を受け持ちます。アプリに入っていて、アプリの更新でだけ新しくなります（「探す」には出ません）。

| 名前 | 説明 |
|---|---|
| [Thumb Image](core/thumb-image) | 画像・動画・書庫のサムネイルを作る |
| [Meta Image](core/meta-image) | 画像の大きさ・形式・EXIF を読み取る |
| [Meta Video](core/meta-video) | 動画の長さ・解像度などを読み取り、代表の 1 コマをサムネイルにする |
| [Sprite Video](core/sprite-video) | 動画のシークバーに出すプレビュー画像を作る |
| [Video Contact Sheet](core/video-contact-sheet) | 動画のコマを並べた一覧（コンタクトシート）を作る |
| [ZIP/CBZ アーカイブハンドラ](core/archive-zip) | ZIP・CBZ の中の画像や動画を、展開せずにライブラリで扱う |
| [Folder Tree](core/folder-tree) | 左のパネルにフォルダツリーを出し、フォルダで絞り込む |
| [Web ブックマーク登録](core/web-bookmark) | Web の動画や画像の URL を、ライブラリにブックマークとして登録する |

## 同梱 Extension

### AI 生成画像

| 名前 | 説明 | 入手 |
|---|---|---|
| [AI Meta — Stable Diffusion / A1111](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-ai-meta-a1111) | A1111 形式の PNG からプロンプト・モデル・生成パラメータを読み取り、検索できるようにする | [.wce](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-ai-meta-a1111/releases/latest) |
| [AI Meta — ComfyUI](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-ai-meta-comfyui) | ComfyUI 形式の PNG からプロンプト・モデル・生成パラメータを読み取り、検索できるようにする | [.wce](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-ai-meta-comfyui/releases/latest) |
| [SD Launcher](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-sd-launcher) | 手元で動いている Stable Diffusion WebUI などを、WhiteCanvas のタブの中で開く | [.wce](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-sd-launcher/releases/latest) |

### AI でタグ付け

| 名前 | 説明 | 入手 |
|---|---|---|
| [AI Tagger](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-ai-tagger) | 画像に合うタグを AI が提案し、選んで付けられる。推定はタガー Extension に任せる | [.wce](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-ai-tagger/releases/latest) |
| [WD Tagger v3](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-wd.tagger) | AI Tagger 用のタガー。手元の PC で推定する（GPU 不要。モデルは初回にダウンロード） | [.wce](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-wd.tagger/releases/latest) |

### AI チャット

| 名前 | 説明 | 入手 |
|---|---|---|
| [AI Chat](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-ai-chat) | チャットで頼んで、ライブラリの検索・タグ付け・評価をする。AI への接続はプロバイダー Extension に任せる | [.wce](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-ai-chat/releases/latest) |
| [Claude Provider](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-claude.provider) | AI Chat を Claude につなぐ | [.wce](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-claude.provider/releases/latest) |
| [OpenAI Compatible Provider](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-openai.provider) | AI Chat を OpenAI と、同じ形式の API（OpenRouter・LM Studio・ollama など）につなぐ | [.wce](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-openai.provider/releases/latest) |

### Web ブックマーク

| 名前 | 説明 | 入手 |
|---|---|---|
| [YouTube Adapter](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-youtube.adapter) | YouTube の URL から、タイトル・サムネイルなどの動画情報を取る | [.wce](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-youtube.adapter/releases/latest) |
| [Web Image Adapter](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-web-image.adapter) | 画像への直リンクを、画像のブックマークとして扱う | [.wce](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-web-image.adapter/releases/latest) |

## 追加 Extension

| 名前 | 説明 | 入手 |
|---|---|---|
| [7Z/CB7 アーカイブハンドラ](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-archive-7z) | 7Z・CB7 の中の画像や動画を、展開せずにライブラリで扱う | [.wce](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-archive-7z/releases/latest) |
| [RAR/CBR アーカイブハンドラ](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-archive-rar) | RAR・CBR の中の画像や動画を、展開せずにライブラリで扱う | [.wce](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-archive-rar/releases/latest) |
| [Duplicate Finder](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-dup-finder) | 中身が同じファイルを探して並べ、残すものを選んで他を削除する | [.wce](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-dup-finder/releases/latest) |
| [Remote Viewer](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-remote-viewer) | LAN 内のスマホや別の PC のブラウザから、ライブラリを見る・探す・再生する・漫画のように読む | [.wce](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-remote-viewer/releases/latest) |
| [Video Converter](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-video-convert) | アプリで再生できない形式の動画を見つけ、H.264 + AAC の MP4 に変換する | [.wce](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-video-convert/releases/latest) |
| [Quick Flag](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-quick-flag) | 星の評価とは別に、ボタン 1 つで「良い / 悪い」の印を付ける | [.wce](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-quick-flag/releases/latest) |
| [ニコニコ Adapter](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-niconico.adapter) | ニコニコ動画の URL から、動画情報を取る | [.wce](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-niconico.adapter/releases/latest) |
| [Vimeo Adapter](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-vimeo.adapter) | Vimeo の URL から、動画情報を取る | [.wce](https://github.com/WhiteCanvas-dev/WhiteCanvas-ext-vimeo.adapter/releases/latest) |

## Skin

一覧画面の見た目と操作を丸ごと入れ替えます。

| 名前 | 説明 | 入手 |
|---|---|---|
| [Cinema](https://github.com/WhiteCanvas-dev/WhiteCanvas-skin-cinema) | 動画向け。条件ごとの棚が縦に並び、横に流して選ぶ | [.wce](https://github.com/WhiteCanvas-dev/WhiteCanvas-skin-cinema/releases/latest) |
| [Archive Shelf](https://github.com/WhiteCanvas-dev/WhiteCanvas-skin-archive) | 漫画・書庫向け。本棚に表紙を並べる | [.wce](https://github.com/WhiteCanvas-dev/WhiteCanvas-skin-archive/releases/latest) |
| [CoverFlow](https://github.com/WhiteCanvas-dev/WhiteCanvas-skin-coverflow) | 選んだ 1 枚を中央に大きく出し、左右を奥へ傾けて横に流す | [.wce](https://github.com/WhiteCanvas-dev/WhiteCanvas-skin-coverflow/releases/latest) |

## 組み合わせて使うもの

| これを使うには | これも必要 |
|---|---|
| WD Tagger v3 | AI Tagger |
| Claude Provider / OpenAI Compatible Provider | AI Chat |
| YouTube / ニコニコ / Vimeo / Web Image Adapter | Web ブックマーク登録（コア） |

## 実行ファイルを含むもの

次の Extension は、処理の一部を実行ファイル（Windows 用）で行います。ソースは `native/` にあります。

- ZIP/CBZ アーカイブハンドラ（実行ファイルは `.wce` の中にだけ入っていて、このリポジトリには置いていません）
- 7Z/CB7 アーカイブハンドラ・RAR/CBR アーカイブハンドラ・WD Tagger v3・Remote Viewer（ビルド済みの実行ファイルを、それぞれのリポジトリの `bin/` に置いています。RAR は公式の UnRAR（フリーウェア）を同梱しています）

## バージョンと対応する WhiteCanvas

- このリポジトリ（コア Extension）には Release がありません。コア Extension はアプリに入っている版で動き、アプリの更新でだけ新しくなります。
- それぞれのリポジトリで公開しているものは、版ごとに Release があります（タグは `v<version>`）。
- アプリが読む一覧（バージョン・ダウンロード URL・sha256）は [WhiteCanvas-registry](https://github.com/WhiteCanvas-dev/WhiteCanvas-registry) の `index.json` です。

## このリポジトリについて

WhiteCanvas 本体のリポジトリから自動で反映しています。フォルダの中を直接書き換えても、次の反映で上書きされます。

## ライセンス / License

[MIT License](LICENSE)。各 Extension のフォルダにも同じ `LICENSE` があり、`.wce` にも入っています。

Each extension folder has the same `LICENSE`, and it is also included in the `.wce`.
