#!/bin/sh
# 開発はすべてコンテナ内で行う。ローカルの bun は使わない(バージョン差で事故るため)。

case "$1" in
  "i")
    [ -f compose.override.yml ] || { cp compose.override.yml.example compose.override.yml; echo "compose.override.yml を作成しました。値を埋めてから ./s.sh u してください。"; }
    docker compose run --rm worklog i
    docker compose up
    ;;
  "u")
    docker compose up
    ;;
  "b")
    docker compose exec worklog bash
    ;;
  "t")
    docker compose exec worklog bun run test
    ;;
  "e")
    docker compose exec worklog bun run test:e2e
    ;;
  "c")
    docker compose exec worklog bun run check
    ;;
  "p")
    # プランの確認・変更: ./s.sh p            一覧
    #                     ./s.sh p <email> pro|free
    shift
    docker compose exec worklog bun scripts/set-plan.ts "$@"
    ;;
  *)
    echo "i  初回セットアップ (compose.override.yml 作成 → bun i → up)"
    echo "u  起動"
    echo "b  コンテナ内のシェル"
    echo "t  ユニットテスト"
    echo "e  E2E テスト"
    echo "c  型チェック"
    echo "p  プランの確認・変更 (p / p <email> pro|free)"
    ;;
esac
