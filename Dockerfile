FROM oven/bun:1.5.0-slim AS base
WORKDIR /usr/src/app
EXPOSE 3000
# 型検査 (bun check) の .svelte の変換 (@sveltejs/ts-content-mapper) は本物の Node で動く。
# bun の node シムでは落ちるので、開発用のこの段にだけ Node を入れる (配信用には入らない)
COPY --from=node:26.15.1-trixie-slim /usr/local/bin/node /usr/local/bin/node
RUN apt-get update && apt-get install -y --no-install-recommends libatomic1 && rm -rf /var/lib/apt/lists/*

# 組む段はビルドするマシンの CPU で動かし、配信先の CPU 向けの実行ファイルを作る (BUN_TARGET)。
# arm64 のイメージを作るときもエミュレーションで bun i や vite build を回さずに済む
FROM --platform=$BUILDPLATFORM oven/bun:1.5.0-slim AS builder
ARG TARGETARCH
WORKDIR /usr/src/app
ENV NODE_ENV=production
COPY package.json bun.lock ./
RUN bun i --frozen-lockfile
COPY . .
RUN BUN_TARGET=bun-linux-$(echo $TARGETARCH | sed s/amd64/x64/) bun run build
# SQLite は WAL を使うので、DB ファイルと同じディレクトリに書き込み権が必要。
# 配信用のイメージにはシェルが無いので、ディレクトリはここで作って COPY する
RUN mkdir -p /out/data

# 配信用は 1 つの実行ファイル (bun build --compile --trim。画面のファイルも中) と glibc だけの distroless。
# uid は 1000 (旧 oven/bun の bun) で動かす。データのボリュームは 1000 のものなので、変えると書けなくなる。
# 運用コマンドは実行ファイルの引数で動かす (`docker exec worklog worklog set-plan`)
FROM gcr.io/distroless/base-nossl-debian13:latest@sha256:aab9cf53da97798026be648b5437aedac7ea65ef03cdc43b2a5f362e07f4f603
WORKDIR /usr/src/app
EXPOSE 3000
COPY --from=builder --chown=1000:1000 /out/ ./
COPY --from=builder /usr/src/app/build/server /usr/local/bin/worklog
USER 1000:1000
ENV DATABASE_PATH=/usr/src/app/data/worklog.db
# 死活の確認は /healthz を外から叩いてする (オーケストレーターのプローブなど)
ENTRYPOINT ["/usr/local/bin/worklog"]
