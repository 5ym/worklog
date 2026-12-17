FROM oven/bun:1.4.5-slim AS base
WORKDIR /usr/src/app
EXPOSE 3000

FROM base AS builder
ENV NODE_ENV=production
COPY package.json bun.lock ./
RUN bun i --frozen-lockfile
COPY . .
RUN bun run build
# SQLite は WAL を使うので、DB ファイルと同じディレクトリに書き込み権が必要。
# 配信用のイメージにはシェルが無いので、ディレクトリはここで作って COPY する
RUN mkdir -p /out/data

FROM base AS prod-deps
COPY package.json bun.lock ./
RUN bun i --frozen-lockfile --production

# 配信用はシェルもパッケージマネージャも無い distroless の Bun。uid は今までどおり 1000 (oven/bun の bun) で動かす。
# データのボリュームは 1000 のものなので、変えると書けなくなる。distroless には bun という名前のユーザーが無いので数字で書く。
# 運用スクリプト (scripts/set-plan.ts) は bun を直に起こすだけなので、シェルが無くても動く
FROM oven/bun:1.4.5-distroless
WORKDIR /usr/src/app
EXPOSE 3000
COPY --from=builder   --chown=1000:1000 /out/ ./
USER 1000:1000
ENV DATABASE_PATH=/usr/src/app/data/worklog.db
COPY --from=prod-deps --chown=1000:1000 /usr/src/app/node_modules ./node_modules
COPY --from=builder   --chown=1000:1000 /usr/src/app/package.json ./package.json
COPY --from=builder   --chown=1000:1000 /usr/src/app/build ./build
# 運用スクリプト（プランの付与など）を Pod 内で実行できるように含める
COPY --from=builder   --chown=1000:1000 /usr/src/app/scripts ./scripts
# 死活の確認は /healthz を外から叩いてする (オーケストレーターのプローブなど)。
# ENTRYPOINT が bun なので、CMD に bun を重ねない (`bun bun ./build` は `bun build` になってバンドルし始める)
ENTRYPOINT ["/usr/local/bin/bun"]
CMD ["./build"]
