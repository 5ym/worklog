# syntax=docker/dockerfile:1
# サーバは .NET (Native AOT)。画面の TS と CSS は Bun で検査・圧縮してから埋め込む (Bun は組む段だけ)。
#
#   docker build -t worklog .
#   docker build --target test .                  # C# の整形の確かめと単体テスト
#   docker build --build-arg E2E=true --target e2e .   # E2E (テストのログインの道が開く実行ファイルで回す。配らない)

ARG SDK_IMAGE=mcr.microsoft.com/dotnet/sdk:11.0.101-resolute-aot

# 画面の TS と CSS: lint・整形・型の検査をしてから wwwroot へ圧縮・バンドルする。どの CPU 向けでも同じものなので組むマシンで動かす
FROM --platform=$BUILDPLATFORM oven/bun:1.5.0-slim AS client
WORKDIR /src/client
COPY src/Worklog/client/package.json src/Worklog/client/bun.lock ./
RUN bun install --frozen-lockfile
COPY src/Worklog/client/ ./
RUN bun lint && bun fmt --check && bun check && bun run bundle

FROM ${SDK_IMAGE} AS test
WORKDIR /src
COPY global.json Directory.Build.props Worklog.slnx ./
COPY src/ src/
COPY tests/ tests/
COPY --from=client /src/wwwroot/ src/Worklog/wwwroot/
RUN dotnet format Worklog.slnx --verify-no-changes && dotnet run --project tests/Worklog.Tests

# AOT は動かす CPU と同じ CPU で組む (arm64 はエミュレーションで組むので遅い)
FROM ${SDK_IMAGE} AS build
ARG E2E=false
WORKDIR /src
COPY global.json Directory.Build.props ./
COPY src/Worklog/Worklog.csproj src/Worklog/
ARG TARGETARCH
RUN case "$TARGETARCH" in \
      amd64|"") echo linux-x64 ;; \
      arm64) echo linux-arm64 ;; \
      *) echo "対応していない TARGETARCH: $TARGETARCH" >&2; exit 1 ;; \
    esac > /rid \
 && dotnet restore src/Worklog/Worklog.csproj -r "$(cat /rid)"
COPY src/ src/
COPY --from=client /src/wwwroot/ src/Worklog/wwwroot/
RUN dotnet publish src/Worklog/Worklog.csproj -c Release --no-restore -r "$(cat /rid)" -p:E2E=$E2E -p:CopyOutputSymbolsToPublishDirectory=false -o /out/app
# 実行の段にはシェルが無いので、ボリュームを被せる data/ はここで作って持ち主ごと写す
RUN mkdir -p /out/data
# chiseled には tzdata が無い。稼働日の区切りとダイジェストの時刻に要るので、IANA の名前の分だけ写す
RUN mkdir -p /out/zoneinfo && cd /usr/share/zoneinfo && tar cf - --exclude=posix --exclude=right . | tar xf - -C /out/zoneinfo
# 実行ファイルに入る .NET の実行環境と NuGet のパッケージのライセンス (licenses/dotnet/<パッケージ>/)
RUN mkdir -p /out/licenses/dotnet/runtime && cp /usr/share/dotnet/LICENSE.txt /usr/share/dotnet/ThirdPartyNotices.txt /out/licenses/dotnet/runtime/ \
 && cd /root/.nuget/packages && for d in */*/; do \
      p="/out/licenses/dotnet/${d%%/*}" && mkdir -p "$p" && cp "$d"*.nuspec "$p/" \
      && find "$d" -maxdepth 1 -type f \( -iname 'license*' -o -iname '*notice*' \) -exec cp -t "$p/" {} + || exit 1; \
    done

# nuspec に文を同梱しないものは上流のタグから文を取る (Microsoft のものは .NET の LICENSE と同じ MIT)
ADD --chmod=644 --checksum=sha256:df1ead8112405db9f2abd4714c3cb90e4615246da5bb345431ed25c198647492 https://raw.githubusercontent.com/DamianEdwards/RazorSlices/v0.12.2/LICENSE /out/licenses/dotnet/razorslices/
ADD --chmod=644 --checksum=sha256:cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30 https://raw.githubusercontent.com/ericsink/SQLitePCL.raw/v3.0.5/LICENSE.TXT /out/licenses/dotnet/sqlitepclraw/
ADD --chmod=644 --checksum=sha256:5a1ab2f670f86dd2f8d42e40a8459cc278ca6d5225a7e2a5fa3ea0184396a6d9 https://raw.githubusercontent.com/ericsink/SQLitePCL.raw/v3.0.5/NOTICE.TXT /out/licenses/dotnet/sqlitepclraw/

# E2E: TS の試験 (e2e/) を、E2E 用に組んだ AOT の実行ファイルに流す (スタブのサーバ越し。外へは出ない)。
# 版を Dockerfile にだけ書くため、CI も s.sh もこの段を組む (`docker build --build-arg E2E=true --target e2e .`)
FROM oven/bun:1.5.0-slim AS e2e
WORKDIR /usr/src/app
COPY e2e/ e2e/
COPY --from=build /out/app/ .e2e-bin/
RUN WORKLOG_BIN=/usr/src/app/.e2e-bin/Worklog bun test e2e

# シェルもパッケージマネージャも無い chiseled (glibc・OpenSSL・CA 証明書だけ)。
# AOT の実行ファイルは .NET の実行環境が要らないので runtime-deps。OpenSSL が無い土台 (distroless の base-nossl) では
# ログインの暗号で落ちる。alpine は少し小さいがシェルが入り musl になるので、シェルの無いこれにしている
# uid は Bun 版と同じ 1000:1000 (今のボリュームをそのまま書ける)
FROM mcr.microsoft.com/dotnet/runtime-deps:11.0.1-resolute-chiseled@sha256:35afbb04b2c3bef1648e794eec329de7124c1bc492fcfd3e600dbd704e5e8f90
WORKDIR /usr/src/app
EXPOSE 3000
# 土台の ASPNETCORE_HTTP_PORTS (8080) は使わない (PORT で待ち受ける。残すと起動のたびに上書きの警告が出る)
ENV ASPNETCORE_HTTP_PORTS= DATABASE_PATH=/usr/src/app/data/worklog.db
COPY --from=build --chown=1000:1000 /out/data ./data
COPY --from=build /out/zoneinfo /usr/share/zoneinfo
# SQLite (e_sqlite3) は実行ファイルの隣から読む
COPY --from=build /out/app/Worklog /usr/local/bin/worklog
COPY --from=build /out/app/libe_sqlite3.so /usr/local/bin/
COPY --from=build /out/licenses ./licenses
COPY LICENSE ./licenses/worklog/
COPY --from=client /src/client/node_modules/@sveti/blades/LICENSE.md ./licenses/blades/
USER 1000:1000
# 運用コマンドは実行ファイルの引数で動かす (`docker exec worklog worklog set-plan`)。死活は /healthz
ENTRYPOINT ["/usr/local/bin/worklog"]
