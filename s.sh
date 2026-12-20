#!/bin/sh
# 開発はすべてコンテナ内で行う。手元に .NET も Bun も入れない。版は Dockerfile にだけ書く。

case "$1" in
  "u")
    [ -f compose.override.yml ] || { cp compose.override.yml.example compose.override.yml; echo "compose.override.yml を作成しました。値を埋めてから ./s.sh u してください。"; exit 0; }
    docker compose up --build
    ;;
  "t")
    # 画面の TS と CSS の lint・整形・型、C# の整形、ユニットテスト
    docker build --target test .
    ;;
  "e")
    docker build --build-arg E2E=true --target e2e .
    ;;
  "p")
    # プランの確認・変更: ./s.sh p            一覧
    #                     ./s.sh p <email> pro|free
    shift
    docker compose exec worklog worklog set-plan "$@"
    ;;
  *)
    echo "u  起動 (初回は compose.override.yml を作る)"
    echo "t  検査とユニットテスト (TS・CSS・C#)"
    echo "e  E2E テスト"
    echo "p  プランの確認・変更 (p / p <email> pro|free)"
    ;;
esac
