# Lean Abs Coach

iPhoneのホーム画面から使う、リーンバルク向けの個人用トレーニング・体組成記録PWAです。

現在のアプリバージョン: **v7.5.0**

## 目的

目標は「腹筋の割れた痩せマッチョ」。
筋肉量を増やしつつ、体脂肪の増加を抑えるために以下を管理します。

- ジムA / 自宅B / ジムC のトレーニング
- 重量、回数、RIR
- 次回の負荷・回数提案
- 体重、体脂肪、腹囲、食事
- HealthPlanet → Appleヘルスケア連携
- 履歴、グラフ、ChatGPT報告文
- JSON/CSVバックアップ

## 技術構成

ビルド不要の静的PWAです。

- `index.html` — アプリ本体
- `sw.js` — Service Worker
- `update.html` — キャッシュ強制更新
- `manifest.webmanifest` — PWA設定（既存GitHubリポジトリ）
- `icon.svg` — アプリアイコン（既存GitHubリポジトリ）
- `AGENTS.md` — Codex向け開発ルール
- `CHANGELOG.md` — 更新履歴
- `TEST_PLAN.md` — 回帰テスト仕様
- `tests/workout-logic.test.js` — 主要ロジックの自動テスト

## 追加種目を記録する

筋トレ画面でジムA・自宅B・ジムC・臨時のいずれかを選び、「種目を追加」を開きます。標準種目、アダクション、アブダクション、自由入力から選べます。追加は選択中の日付とメニューの入力に適用されます。臨時には基本種目がなく、追加した種目には「削除」ボタンが表示されます。回数とRIRを入力して保存すると、履歴・報告・次回判定に反映され、再追加時に前回値を引き継げます。

## データ

ユーザーデータはブラウザのlocalStorageに保存します。

**互換性上もっとも重要な値:**

```js
const STORAGE_KEY = 'leanAbsCoach.v1';
```

このキーはバージョンアップしても変更しません。回数が保存されている旧版セットは、RIRが空欄でも「RIR不明」として履歴・報告に表示されます。「実施状況を編集」でセットごとに訂正できます。回数が保存されていないセットには元データが必要です。

## ローカル確認

静的Webサーバーで開きます。

例:

```bash
python3 -m http.server 8000
```

ブラウザで `http://localhost:8000/` を開きます。

主要ロジックのテスト:

```bash
node tests/workout-logic.test.js
```

## GitHub Pages

本番はGitHub Pagesで配信し、iPhoneでは「ホーム画面に追加」したPWAとして使います。

更新時は `APP_VERSION` と Service Worker のキャッシュ名を必ず更新し、`update.html` 経由で古いPWAキャッシュを削除できる状態を維持します。

## Codexでの開発

最初に必ず `AGENTS.md` を読んでください。
特に以下は破壊禁止です。

- `leanAbsCoach.v1` のlocalStorage互換性
- 新規入力ではRIR未入力 = 未実施
- レッグプレス100kg上限
- ディップスは負荷式
- HealthPlanet取り込みは体組成タブのみ
- 同日体組成データの統合

変更後は `TEST_PLAN.md` の回帰項目を確認してください。
