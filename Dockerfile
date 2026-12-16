# syntax=docker/dockerfile:1.7
# Neuro Ponto — imagem de produção (Next.js standalone).
# Manter o major do Node igual ao CI (.github/workflows/ci.yml → NODE_VERSION); o CI confere.
ARG NODE_IMAGE=node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8

# ---------- deps: dependências exatas do lockfile ----------
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund

# ---------- build: next build (output standalone) ----------
FROM ${NODE_IMAGE} AS build
WORKDIR /app
# Variáveis NEXT_PUBLIC_* são embutidas no JavaScript do navegador no build (públicas por
# natureza): a imagem é específica do ambiente. Segredos NUNCA entram como build arg.
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY
ENV NEXT_PUBLIC_SUPABASE_URL=${NEXT_PUBLIC_SUPABASE_URL} \
    NEXT_PUBLIC_SUPABASE_ANON_KEY=${NEXT_PUBLIC_SUPABASE_ANON_KEY} \
    NEXT_TELEMETRY_DISABLED=1 \
    TZ=UTC
RUN test -n "$NEXT_PUBLIC_SUPABASE_URL" && test -n "$NEXT_PUBLIC_SUPABASE_ANON_KEY" \
    || (echo 'Informe --build-arg NEXT_PUBLIC_SUPABASE_URL e NEXT_PUBLIC_SUPABASE_ANON_KEY' >&2; exit 1)
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build && node scripts/prepare-standalone.mjs

# ---------- runner: runtime mínimo, usuário não-root ----------
FROM ${NODE_IMAGE} AS runner
# openssl (CAdES/ICP-Brasil) e zip (pacote TXT+P7S) usados pela emissão fiscal;
# tzdata para fusos IANA; ca-certificates para TLS com o Supabase.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl zip ca-certificates tzdata \
 && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    TZ=UTC \
    PORT=3000 \
    HOSTNAME=0.0.0.0

WORKDIR /app
COPY --from=build --chown=root:root /app/.next/standalone ./
# Cache de runtime do Next: único diretório gravável da aplicação (tmpfs no compose).
RUN mkdir -p /app/.next/cache && chown node:node /app/.next/cache

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health?probe=live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "server.js"]
