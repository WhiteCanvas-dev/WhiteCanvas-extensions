[English](README.md) | **日本語**

# Web ブックマークパック

Web ブックマークの Adapter を、まとめて入れる Pack です。入れると、それぞれのサイトのページをブックマークしたときに、名前・サムネイル・作品の情報が付きます。

## 入るもの

| Extension | サイト |
|---|---|
| YouTube Adapter（`youtube.adapter`） | youtube.com・youtu.be |
| ニコニコ Adapter（`niconico.adapter`） | nicovideo.jp・nico.ms |
| Nアニメ Adapter（`nanime.adapter`） | anime.nicovideo.jp の作品ページ |
| Vimeo Adapter（`vimeo.adapter`） | vimeo.com |
| Netflix Adapter（`netflix.adapter`） | netflix.com |
| Prime Video Adapter（`primevideo.adapter`） | primevideo.com・amazon.co.jp / amazon.com の動画のページ |

Web ブックマークそのもの（`web-bookmark`）は WhiteCanvas 本体に入っているので、この Pack には入っていません。

## 仕組み

- Pack は入れ物で、動くのは中の Adapter です。Extension の一覧には Pack の行と、中の Adapter が 1 つずつ出ます。中の Adapter は、それぞれ更新・無効化・削除ができます。
- Pack を外すときに、中の Adapter もまとめて外せます。
- 中の Adapter がすでに入っているとき（YouTube Adapter は WhiteCanvas に同梱しています）は、Pack の方が新しい版のときだけ更新します。そうでなければそのままにします。

## 知っておくとよいこと

- Adapter はそれぞれのサイトの公開されているページを読みます。取れる情報はサイトによって違い、サイトがアプリからの読み取りをしばらく断ることがあります（Prime Video）。詳しくは各 Adapter の README を見てください。

## ソース

`manifest.json` の `bundles` に、中に入れる Adapter を並べています。`.wce` そのものは、Pack を固めるときに各 Adapter から写します。
