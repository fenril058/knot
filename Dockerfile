# digest は Dependabot が Node 26 系のまま追従更新する（major は dependabot.yml で ignore）。
# マルチアーキテクチャを保つため manifest list の digest を指定する。
FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc rolldown.config.ts ./
RUN npm ci
COPY src ./src
COPY public ./public
RUN npm run build:client && npm prune --omit=dev

FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/public ./public
COPY package.json ./
COPY src ./src
# named volume は初回マウント時にイメージ側ディレクトリの所有権を引き継ぐため、
# node ユーザーで init / 書き込みできるよう VOLUME 宣言より前に所有権を設定する。
# bind mount の場合はホスト側の所有権合わせが運用者の責任（docs/ops.md 参照）。
# named volume は初回マウント時にこの権限を引き継ぐ。データは所有者だけが読める権限にする（#131）。
RUN mkdir -p /data && chown node:node /data && chmod 700 /data
USER node
VOLUME /data
EXPOSE 3000
ENTRYPOINT ["node", "src/cli/main.ts"]
CMD ["serve", "--data", "/data", "--port", "3000", "--hostname", "0.0.0.0"]
