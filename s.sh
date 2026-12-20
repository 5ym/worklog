#!/bin/sh
# 開発はすべてコンテナ内で行う。手元に .NET も Bun も入れない。

bun_image=oven/bun:1.5.0-slim
sdk_image=mcr.microsoft.com/dotnet/sdk:11.0.101-resolute-aot

case "$1" in
  "u")
    [ -f compose.override.yml ] || { cp compose.override.yml.example compose.override.yml; echo "compose.override.yml を作成しました。値を埋めてから ./s.sh u してください。"; exit 0; }
    docker compose up --build
    ;;
  "t")
    docker build --target test .
    ;;
  "e")
    docker build --build-arg E2E=true --target e2e-bin -o .e2e-bin . \
      && docker run --rm -v "$PWD:/usr/src/app" -w /usr/src/app -e WORKLOG_BIN=/usr/src/app/.e2e-bin/Worklog \
        $bun_image sh -c 'bun i --frozen-lockfile && bun test e2e'
    ;;
  "c")
    # 画面の TS と CSS の lint・整形・型と、C# の整形
    docker build --target client . \
      && docker run --rm -v "$PWD/dotnet:/w" -w /w $sdk_image dotnet format Worklog.slnx --verify-no-changes
    ;;
  "p")
    # プランの確認・変更: ./s.sh p            一覧
    #                     ./s.sh p <email> pro|free
    shift
    docker compose exec worklog worklog set-plan "$@"
    ;;
  *)
    echo "u  起動 (初回は compose.override.yml を作る)"
    echo "t  ユニットテスト"
    echo "e  E2E テスト"
    echo "c  検査 (TS・CSS・C# の整形)"
    echo "p  プランの確認・変更 (p / p <email> pro|free)"
    ;;
esac
