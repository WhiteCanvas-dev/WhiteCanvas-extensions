[English](README.md) | **日本語**

# 書庫パック

ZIP 以外の書庫を読む Extension を、まとめて入れる Pack です。

## 入るもの

| Extension | 書庫 |
|---|---|
| RAR/CBR アーカイブハンドラ（`archive-rar`） | `.rar` `.cbr` |
| 7Z/CB7 アーカイブハンドラ（`archive-7z`） | `.7z` `.cb7` |

ZIP・CBZ は WhiteCanvas 本体に入っているコアの Extension が受け持つので、この Pack には入っていません。

## 仕組み

- この Pack は WhiteCanvas に同梱しています。最初の起動で中身が入るので、RAR・7Z の書庫を最初から読めます。
- Pack は入れ物で、動くのは中の Extension です。Extension の一覧には Pack の行と、中の Extension が 1 つずつ出ます。中の Extension は、それぞれ更新・無効化・削除ができます。
- Pack を外すときに、中の Extension もまとめて外せます。
- 中の Extension がすでに入っているときは、Pack の方が新しい版のときだけ更新します。そうでなければそのままにします。
- 削除した Extension と、外した Pack は、WhiteCanvas を更新しても入れ直しません。戻したいときは、Extension 欄の「探す」からこの Pack（か、その Extension）を入れてください。

## 知っておくとよいこと

- 中の Extension には実行ファイルが入っています。動くのは Windows だけです。
- それぞれの Extension でできること・制限（パスワード付き・分割・ソリッドの書庫）は、各 Extension の README を見てください。
- RAR の読み取りには、公式のフリーウェア UnRAR を同梱しています。UnRAR には別のライセンスがあります。`archive-rar` の README を見てください。

## ソース

`manifest.json` の `bundles` に、中に入れる Extension を並べています。`.wce` そのものは、Pack を固めるときに各 Extension から写します。
