# Debian glibc base — NOT alpine：better-sqlite3 使用 glibc 预编译产物，
# 同时避免低功耗自托管设备上的 musl / Node futex 兼容问题。
# 必须 ≥22：better-sqlite3 v13 要求 Node ≥22；其 N-API 预编译产物随包自带（linux-x64 / arm64），构建阶段无需编译工具链。
# 安装时必须 --ignore-scripts：node:22 自带的 npm 10 不认 better-sqlite3 v13 的 "gypfile": false，
# 见到 binding.gyp 就会跑 node-gyp rebuild，而 slim 镜像没有 Python / 编译器（npm ≥11.7 才认该字段）。
# 案卷从本分支构建。容器使用非回环监听，运行时须显式配置 ANJIAN_PUBLIC_ORIGIN。
FROM node:22-slim

ENV NODE_ENV=production TZ=Asia/Shanghai HOST=0.0.0.0 \
    DB_PATH=/app/data/anjian.db ANJIAN_FILES_ROOT=/app/data/files
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY server.js CHANGELOG.md ./
COPY src ./src
COPY public ./public
COPY rules ./rules
COPY tools ./tools
RUN mkdir -p /app/data/files && chown -R node:node /app/data
USER node

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "server.js"]
