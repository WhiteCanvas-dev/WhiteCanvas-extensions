# WhiteCanvas-extensions

WhiteCanvas の公式 Extension と Skin です。

- **使いたい人**: [Releases](../../releases) から `.wce` をダウンロードし、WhiteCanvas の設定 → Extension からインストールします。
- **作りたい人**: 各フォルダのソースをサンプルとして読めます。`manifest.json` が入口です。
- 各 Extension の説明は、フォルダの中の `README.md`（英語）と `README.ja.md`（日本語）にあります（順に追加しています）。

名前のリンクはソース、「入手」のリンクは `.wce` のダウンロードページです。

コア以外の Extension・Skin は、1 つにつき 1 つのリポジトリに順に移しています（外部の作者が作るときと同じ形。移したものは、リンクがそのリポジトリを指します）。

## 種類

| フォルダ | 種類 | 入れ方 |
|---|---|---|
| [`core/`](core) | コア Extension | アプリに入っています。外せません |
| [`bundled/`](bundled) | 同梱 Extension | アプリに入っています。使わないものは無効にできます |
| [`extras/`](extras) | 追加 Extension | 必要な人だけ、ここから入れます |
| [`skins/`](skins) | Skin | 必要な人だけ、ここから入れます |

## コア Extension

アプリの基本機能を受け持ちます。

| 名前 | 説明 | 入手 |
|---|---|---|
| [Thumb Image](core/thumb-image) | 画像・動画・書庫のサムネイルを作る | [.wce](../../releases/tag/thumb-image) |
| [Meta Image](core/meta-image) | 画像の大きさ・形式・EXIF を読み取る | [.wce](../../releases/tag/meta-image) |
| [Meta Video](core/meta-video) | 動画の長さ・解像度などを読み取り、代表の 1 コマをサムネイルにする | [.wce](../../releases/tag/meta-video) |
| [Sprite Video](core/sprite-video) | 動画のシークバーに出すプレビュー画像を作る | [.wce](../../releases/tag/sprite-video) |
| [Video Contact Sheet](core/video-contact-sheet) | 動画のコマを並べた一覧（コンタクトシート）を作る | [.wce](../../releases/tag/video-contact-sheet) |
| [ZIP/CBZ アーカイブハンドラ](core/archive-zip) | ZIP・CBZ の中の画像や動画を、展開せずにライブラリで扱う | [.wce](../../releases/tag/archive-zip) |
| [Folder Tree](core/folder-tree) | 左のパネルにフォルダツリーを出し、フォルダで絞り込む | [.wce](../../releases/tag/folder-tree) |
| [Web ブックマーク登録](core/web-bookmark) | Web の動画や画像の URL を、ライブラリにブックマークとして登録する | [.wce](../../releases/tag/web-bookmark) |

## 同梱 Extension

### AI 生成画像

| 名前 | 説明 | 入手 |
|---|---|---|
| [AI Meta — Stable Diffusion / A1111](bundled/ai-meta-a1111) | A1111 形式の PNG からプロンプト・モデル・生成パラメータを読み取り、検索できるようにする | [.wce](../../releases/tag/ai-meta-a1111) |
| [AI Meta — ComfyUI](bundled/ai-meta-comfyui) | ComfyUI 形式の PNG からプロンプト・モデル・生成パラメータを読み取り、検索できるようにする | [.wce](../../releases/tag/ai-meta-comfyui) |
| [SD Launcher](bundled/sd-launcher) | 手元で動いている Stable Diffusion WebUI などを、WhiteCanvas のタブの中で開く | [.wce](../../releases/tag/sd-launcher) |

### AI でタグ付け

| 名前 | 説明 | 入手 |
|---|---|---|
| [AI Tagger](bundled/ai-tagger) | 画像に合うタグを AI が提案し、選んで付けられる。推定はタガー Extension に任せる | [.wce](../../releases/tag/ai-tagger) |
| [WD Tagger v3](bundled/wd.tagger) | AI Tagger 用のタガー。手元の PC で推定する（GPU 不要。モデルは初回にダウンロード） | [.wce](../../releases/tag/wd.tagger) |

### AI チャット

| 名前 | 説明 | 入手 |
|---|---|---|
| [AI Chat](bundled/ai-chat) | チャットで頼んで、ライブラリの検索・タグ付け・評価をする。AI への接続はプロバイダー Extension に任せる | [.wce](../../releases/tag/ai-chat) |
| [Claude Provider](bundled/claude.provider) | AI Chat を Claude につなぐ | [.wce](../../releases/tag/claude.provider) |
| [OpenAI Compatible Provider](bundled/openai.provider) | AI Chat を OpenAI と、同じ形式の API（OpenRouter・LM Studio・ollama など）につなぐ | [.wce](../../releases/tag/openai.provider) |

### Web ブックマーク

| 名前 | 説明 | 入手 |
|---|---|---|
| [YouTube Adapter](bundled/youtube.adapter) | YouTube の URL から、タイトル・サムネイルなどの動画情報を取る | [.wce](../../releases/tag/youtube.adapter) |
| [Web Image Adapter](bundled/web-image.adapter) | 画像への直リンクを、画像のブックマークとして扱う | [.wce](../../releases/tag/web-image.adapter) |

## 追加 Extension

| 名前 | 説明 | 入手 |
|---|---|---|
| [7Z/CB7 アーカイブハンドラ](extras/archive-7z) | 7Z・CB7 の中の画像や動画を、展開せずにライブラリで扱う | [.wce](../../releases/tag/archive-7z) |
| [RAR/CBR アーカイブハンドラ](extras/archive-rar) | RAR・CBR の中の画像や動画を、展開せずにライブラリで扱う | [.wce](../../releases/tag/archive-rar) |
| [Duplicate Finder](extras/dup-finder) | 中身が同じファイルを探して並べ、残すものを選んで他を削除する | [.wce](../../releases/tag/dup-finder) |
| [Quick Flag](extras/quick-flag) | 星の評価とは別に、ボタン 1 つで「良い / 悪い」の印を付ける | [.wce](../../releases/tag/quick-flag) |
| [ニコニコ Adapter](extras/niconico.adapter) | ニコニコ動画の URL から、動画情報を取る | [.wce](../../releases/tag/niconico.adapter) |
| [Vimeo Adapter](extras/vimeo.adapter) | Vimeo の URL から、動画情報を取る | [.wce](../../releases/tag/vimeo.adapter) |

## Skin

一覧画面の見た目と操作を丸ごと入れ替えます。

| 名前 | 説明 | 入手 |
|---|---|---|
| [Cinema](skins/skin-cinema) | 動画向け。条件ごとの棚が縦に並び、横に流して選ぶ | [.wce](../../releases/tag/skin-cinema) |
| [Archive Shelf](skins/skin-archive) | 漫画・書庫向け。本棚に表紙を並べる | [.wce](../../releases/tag/skin-archive) |
| [CoverFlow](https://github.com/WhiteCanvas-dev/WhiteCanvas-skin-coverflow) | 選んだ 1 枚を中央に大きく出し、左右を奥へ傾けて横に流す | [.wce](https://github.com/WhiteCanvas-dev/WhiteCanvas-skin-coverflow/releases/latest) |

## 組み合わせて使うもの

| これを使うには | これも必要 |
|---|---|
| WD Tagger v3 | AI Tagger |
| Claude Provider / OpenAI Compatible Provider | AI Chat |
| YouTube / ニコニコ / Vimeo / Web Image Adapter | Web ブックマーク登録（コア） |

## 実行ファイルを含むもの

次の Extension は、処理の一部を実行ファイル（Windows 用）で行います。ソースは各フォルダの `native/` にあります。実行ファイルそのものは `.wce` の中にだけ入っていて、このリポジトリのソースには置いていません。

- ZIP/CBZ アーカイブハンドラ
- 7Z/CB7 アーカイブハンドラ
- RAR/CBR アーカイブハンドラ
- WD Tagger v3

## バージョンと対応する WhiteCanvas

- Release は Extension ごとに 1 件です（タグは Extension の ID）。本文の表に、入手できる版と、その版が動く WhiteCanvas のバージョンが出ています。
- `.wce` のファイル名は `<id>-<version>.wce` です。直近 3 版と、対応する WhiteCanvas のバージョンごとの最後の版を残しています。
- アプリが読む一覧（バージョン・ダウンロード URL・sha256）は [WhiteCanvas-registry](https://github.com/WhiteCanvas-dev/WhiteCanvas-registry) の `index.json` です。

## このリポジトリについて

WhiteCanvas 本体のリポジトリから自動で反映しています。フォルダの中を直接書き換えても、次の反映で上書きされます。
