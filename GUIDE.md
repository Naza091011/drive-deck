# Drive Deck のコードを、ほかのアプリの参考にする

iPhone のホーム画面に置ける Web アプリ「Drive Deck」のコードの案内です。最新のコードは、いつも <https://github.com/Naza091011/drive-deck> にあります。

## いちばん簡単な使い方

新しいアプリを作るときに、Claude にアドレスを渡して頼みます。

> https://github.com/Naza091011/drive-deck を参考にして、○○のアプリを作って。iPhoneのホーム画面に置けて、無料で公開できる形にして。

「Spotify のところだけ」「地図のところだけ」のように、一部だけでも頼めます。ここから下は、作る人（Claude）が見るための案内です。

## どのアプリにも使える土台

| できること | ファイル |
| --- | --- |
| ホーム画面に置くと、全画面のアプリになる | `index.html`、`public/manifest.webmanifest`、`public/icon-180.png` など |
| 画面の端まで使い、時計やカメラの穴を避ける | `src/styles.css` の先頭100行ほど、`src/lib/device.ts` |
| GitHub に送るだけで、試験をして公開する | `.github/workflows/pages.yml` |
| 電波がなくても起動する | `src/sw.js`、`vite.config.ts` の `offline` |
| 設定を保存する | `src/lib/store.ts`、`src/lib/settings.ts` |
| お知らせと「元に戻す」を出す | `src/lib/toast.ts`、`src/components/ToastView.tsx` |
| 昼と夜で色を変える | `src/lib/theme.ts`、`src/styles.css` の先頭 |
| ファイルを保存する・読み込む | `src/lib/device.ts` の `handOver`、`src/lib/labels.ts`、`src/lib/zip.ts` |
| iPhone の大きさで、画面を自動で試す | `e2e/run.mjs`、`e2e/fakes.mjs` |

## 機能ごと

| できること | ファイル |
| --- | --- |
| 現在地を使う | `src/lib/geo.ts`、`src/components/Location.tsx` |
| 無料の地図を出す | `src/components/OsmMap.tsx`、`src/lib/osm/style.ts` |
| 場所と住所を探す（無料） | `src/lib/osm/search.ts`、`src/components/SearchSheet.tsx` |
| 車の道順と、曲がり角の案内（無料） | `src/lib/osm/valhalla.ts`、`src/lib/osm/route.ts`、`src/lib/osm/guidance.ts`、`src/lib/drive.ts`。出発前に2〜3本の道から選ぶのは `src/lib/choose.ts` と `src/components/RoadCards.tsx`、地図で押した道を通るのは `src/lib/osm/tap.ts`。進み具合から到着時刻を直すのは `src/lib/osm/pace.ts`、混んだ道を避けるのは `src/lib/detour.ts` と `src/lib/osm/detour.ts` |
| Google マップを使う | `src/components/GoogleMap.tsx`、`src/lib/google.ts`。リンクで開くだけなら `src/lib/nav.ts` |
| Spotify とつなぐ | ログイン `src/lib/spotify-auth.ts`、再生 `src/lib/spotify.ts`、検索とプレイリスト `src/lib/spotify-library.ts`、画面 `src/components/Music.tsx` |
| アプリの中で Claude に聞く | `src/lib/claude.ts`、`src/lib/chat.ts`、`src/components/ClaudePanel.tsx`。キーなしで Claude のアプリを開くだけなら `src/lib/claude-app.ts` |

## 写したら、変えるところ

1. **名前:** `drive-deck` と `Drive Deck` を、全部のファイルで新しい名前に置き換える。保存の名前にも使っているので、そのままだと、同じ GitHub で公開した Drive Deck と設定が混ざる。アイコンも差し替える。
2. **`vite.config.ts` の `CSP`:** 通信してよい相手の一覧。ここにない相手との通信は止まるので、新しく使うサービスを足し、使わないものは消す。
3. **店と信号のデータ:** 使わないなら、`test/nav.test.ts` と `test/shops.test.ts` を消す。データがないと失敗し、公開が止まる。`src/sw.js` の `PLACES` と `LIGHTS`、`vite.config.ts` の `places` のところも要らなくなる。
4. **`src/lib/osm/valhalla.ts` の `CLIENT`:** 道順の計算を使うなら、新しいアプリに合う名前にする。個人がわかる名前は入れない。
5. **Spotify:** アプリのアドレスが変わるので、Spotify の開発者ページの Redirect URI に、新しいアドレスを足す。
6. **GitHub:** 新しいリポジトリの Settings → Pages → Source を「GitHub Actions」にする。最初の1回だけ。

## iPhone でつまずいたところ

対策は、どれもコードに入っています。

- **Safari とホーム画面のアプリは、保存の場所が別。** Safari で入れた設定は引き継がれない。ログインのあと Safari に戻ってしまったときは、コードを写してもらう（`src/components/LoginHandoff.tsx`）。
- **アイコンを消すと、保存したものも消える。** 消えて困るものは、ファイルに控えられるようにする（`src/lib/labels.ts`）。
- **画面のいちばん上に、iPhone がもやとぼかしを重ねることがある。** 文字は上から85pxより下に置く（`src/styles.css`）。
- **キーボードが出ても、画面は自動では縮まない。** 見えている高さに合わせ直す（`src/lib/device.ts` の `useVisibleHeight`）。
- **現在地の許可は、ボタンを押した流れの中で頼む。** 一度断られると、開き直すまで二度と確認が出ない（`src/lib/geo.ts`）。
- **「“ファイル”に保存」の画面は、ボタンを押した直後でないと出せない**（`src/lib/device.ts` の `handOver`）。

## 守ること

- **鍵やパスワードを、コードに書かない。** 公開しているリポジトリは誰でも読める。Drive Deck では、使う人が自分の iPhone に入れる形にしている（`src/components/SettingsSheet.tsx`）。
- **無料の地図・検索・道順は、寄付などで動く公共サービス。** 個人で使う範囲にとどめ、「1秒に1回まで」の約束を守る（`src/lib/osm/turns.ts`）。大勢が使うアプリには向かない。
- **渋滞つきの道順は、曲がり角の案内と組み合わせられない。** Google の渋滞は無料枠でも使えるが、その上に自分で案内を作ることは規約で禁止されている。ほかの会社の無料枠にも、日本の渋滞を車の案内に使えるものは見つからなかった（2026年12月）。
- **地図やデータの出典を、画面に出す。** 条件は `README.md` の「データと使用条件」にある。

## 店と信号のデータ

`public/places/` と `public/lights/`（合わせて約62MB）は、全国の店と信号のデータです。コードだけをまとめた ZIP には入っていません。なくても地図・検索・道案内は動きますが、地図に出る店の名前が減り、打っている途中の候補と信号の数は出ません。

動かし方は `README.md` の「開発」にあります。
