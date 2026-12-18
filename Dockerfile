FROM oven/bun:1.4.5-slim AS base
WORKDIR /usr/src/app
EXPOSE 3000
# 型検査 (scripts/typecheck.ts) の .svelte の変換 (@sveltejs/ts-content-mapper) は本物の Node で動く。
# bun の node シムでは落ちるので、開発用のこの段にだけ Node を入れる (配信用には入らない)
COPY --from=node:26.15.1-trixie-slim /usr/local/bin/node /usr/local/bin/node
RUN apt-get update && apt-get install -y --no-install-recommends libatomic1 && rm -rf /var/lib/apt/lists/*

# 組む段はビルドするマシンの CPU で動かす。出てくるのは JS だけで CPU に依存しないので、
# arm64 のイメージを作るときもエミュレーションで bun i や vite build を回さずに済む
FROM --platform=$BUILDPLATFORM oven/bun:1.4.5-slim AS builder
WORKDIR /usr/src/app
ENV NODE_ENV=production
COPY package.json bun.lock ./
RUN bun i --frozen-lockfile
COPY . .
RUN bun run build
# SQLite は WAL を使うので、DB ファイルと同じディレクトリに書き込み権が必要。
# 配信用のイメージにはシェルが無いので、ディレクトリはここで作って COPY する
RUN mkdir -p /out/data

# 配信用はシェルもパッケージマネージャも無い distroless の Bun。uid は 1000 (oven/bun の bun) で動かす。
# データのボリュームは 1000 のものなので、変えると書けなくなる。distroless には bun という名前のユーザーが無いので数字で書く。
# 実行時の依存 (dependencies) は無い。使うものは全部 build に束ねられている。
# 運用スクリプト (scripts/set-plan.ts) は bun を直に起こすだけなので、シェルが無くても動く
FROM oven/bun:1.4.5-distroless
WORKDIR /usr/src/app
EXPOSE 3000
COPY --from=builder   --chown=1000:1000 /out/ ./
USER 1000:1000
ENV DATABASE_PATH=/usr/src/app/data/worklog.db
COPY --from=builder   --chown=1000:1000 /usr/src/app/package.json ./package.json
COPY --from=builder   --chown=1000:1000 /usr/src/app/build ./build
# 運用スクリプト（プランの付与など）をコンテナの中で実行できるように含める
COPY --from=builder   --chown=1000:1000 /usr/src/app/scripts ./scripts
# 死活の確認は /healthz を外から叩いてする (オーケストレーターのプローブなど)。
# ENTRYPOINT が bun なので、CMD に bun を重ねない (`bun bun ./build` は `bun build` になってバンドルし始める)
ENTRYPOINT ["/usr/local/bin/bun"]
CMD ["./build"]
