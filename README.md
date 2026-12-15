# Neuro Ponto

SaaS Multi-Tenant de Controle de Ponto (**REP-P** em conformidade com a **Portaria MTE nº 671/2021**), construído com **Next.js (App Router + TypeScript)**, **Supabase Local (Postgres + Auth + RLS + RPCs atômicas)** e **Motor de Cálculo CLT puro (`server-only`, TDD com Vitest)**.

## Setup Local

1. Instale as dependências:
   ```bash
   npm install
   ```
2. Suba o Supabase local (portas `54421`/`54422` configuradas em `supabase/config.toml`):
   ```bash
   npm run db:start
   ```
3. Copie `.env.example` para `.env.local` e preencha `NEXT_PUBLIC_SUPABASE_ANON_KEY` e `SUPABASE_SERVICE_ROLE_KEY` com os valores exibidos pelo Supabase local.
4. Execute o seed programático (cria usuários via `auth.admin.createUser()`):
   ```bash
   npm run db:seed
   ```
5. Inicie a aplicação:
   ```bash
   npm run dev
   ```

## Testes e Verificação

```bash
npm run typecheck
npm run lint
npm test                 # Testes unitários de domínio (TZ=UTC)
npm run test:integration # Testes de integração contra o Supabase local (RLS, NSR concorrente, 42501, geofencing, hash)
npm run build
```
