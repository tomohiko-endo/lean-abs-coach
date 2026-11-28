# Codex 引き継ぎメモ

## 引き継ぎ時の確認

- 開発前に `AGENTS.md`、`README.md`、`CHANGELOG.md`、`TEST_PLAN.md` を読む。
- 現在の実装と、ヘッダー・設定・Service Worker・更新ページのバージョン表記を確認する。
- `node tests/workout-logic.test.js` を実行し、変更に関連するブラウザー回帰項目を `TEST_PLAN.md` に沿って確認する。
- `leanAbsCoach.v1` と既存記録を保持する。確認が必要な事項がなければ、別ブランチのPRをmainへマージし、GitHub Pagesで最新版の配信を確認する。

## 以後の依頼テンプレート

例:

```text
Lean Abs Coachをv7.1.0へ更新してください。
要件:
- ○○を追加
- △△を修正

AGENTS.mdの互換性ルールを厳守してください。
実装後はTEST_PLAN.mdの関連テストと `node tests/workout-logic.test.js` を実行し、
変更ファイル、テスト結果、既存データ互換性への影響を報告してください。
```

## 本番反映時の確認

実装と関連テストの後、確認事項がなければ本番反映と公開確認まで進める。ユーザーから保留の指示がある場合は、その指示に従う。

コード生成後のテスト結果と差分確認を省略しない。
