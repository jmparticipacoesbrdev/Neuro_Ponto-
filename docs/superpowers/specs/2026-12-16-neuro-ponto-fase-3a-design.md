# Especificação de Design — Neuro Ponto (Fase 3A: Modo Totem QR TOTP + Kiosk CPF/PIN + Biometria LGPD)

**Data:** 2026-12-16  
**Status:** Aprovado  
**Alinhamento com migrations `20261216000100..20261216000600`:** utiliza `np_closure.signing_key` (`CLOSURE_HMAC_KEY`) para provas HMAC server-only nas RPCs de Kiosk/Totem (zero `service_role`), segue `tenant_permissions` (`REVOKE ALL` de `anon`/`PUBLIC`, `REVOKE TRUNCATE, REFERENCES, TRIGGER` de `authenticated`, índices em todas as FKs conforme `supabase-postgres-best-practices`), mantém `employees` intacto (PIN em `employee_totem_pins`) e integra-se automaticamente ao trigger `fiscal_capture` (`rep_fiscal_records`, coletor `'04'`) e `closure_revision`.

---

## 1. Banco de Dados (`20261216000700_totem_totp_and_lgpd_biometrics.sql`)
- **`public.totem_devices`:** dispositivos Totem vinculados à filial (`branches`), com `device_key_hash` (SHA-256), `totp_secret_encrypted` (AES-256-GCM; nunca exposto via `SELECT` — `REVOKE SELECT(totp_secret_encrypted)` ou lido exclusivamente via RPC com prova HMAC!), `totp_step_seconds IN (15, 30)`, `active`, `last_seen_at`.
- **`public.biometric_consents` (LGPD Art. 11):** termo versionado com `term_text_hash`, timestamp, IP e User-Agent; índice único parcial `UNIQUE (employee_id) WHERE status = 'GRANTED'`; `DELETE`/`TRUNCATE` bloqueados (`42501`).
- **`public.employee_biometric_templates`:** apenas *embeddings* cifrados com AES-256-GCM (`embedding_ciphertext`, `embedding_iv`, `embedding_auth_tag`, `embedding_dim`, `model_version`). Trigger `BEFORE INSERT OR UPDATE` exige consentimento `'GRANTED'` ativo (`BIOMETRIC_CONSENT_REQUIRED`, `42501`).
- **`revoke_biometric_consent` (LGPD Art. 18 VI):** marca `status = 'REVOKED'` e **elimina fisicamente (`DELETE`)** o template em `employee_biometric_templates` na mesma transação.
- **`public.employee_totem_pins`:** armazena apenas hash `scrypt` salgado do PIN de 6 dígitos (alternativa não-biométrica sem discriminação), sem acesso direto `SELECT`/`INSERT`/`UPDATE`/`DELETE` por `authenticated`.
- **`time_punches`:** adiciona colunas retrocompatíveis `totem_device_id uuid NULL REFERENCES totem_devices(id)` e `verification_method text NOT NULL DEFAULT 'SESSION_GEO' CHECK IN ('SESSION_GEO', 'TOTEM_QR_TOTP', 'TOTEM_PIN', 'TOTEM_BIOMETRIC')`.
- **RPC `register_totem_punch(...)`:** exige prova HMAC `totem-v1|...` assinada com `np_closure.signing_key` (impedindo qualquer chamada direta fora do backend Next.js), serializa por `employee_id`, aplica idempotência, debounce 60s, lock atômico em `company_nsr_counters`, `geofence_status = 'INSIDE'`, `source = 'TOTEM'`, `integrity_hash` SHA-256 idêntico à Fase 1, e suporta colaboradores com `user_id = NULL`.

## 2. Domínio Puro Server-Only (`src/domain/totem/`, TDD)
- `totp.ts`: RFC 6238 (`HMAC-SHA1`, 6 dígitos, passo 15s/30s, janela `[-1, 0, +1]`, `timingSafeEqual`).
- `biometrics.ts`: AES-256-GCM (`BIOMETRIC_ENCRYPTION_KEY`, 32 bytes hex) para segredos TOTP e vetores *embedding*, `cosineSimilarity` com limiar `0.80`, `hashPin`/`verifyPin` (`scryptSync` + `timingSafeEqual`), e `signTotemServerProof` (`CLOSURE_HMAC_KEY`).

## 3. APIs e Telas
- APIs: `/api/totem/devices`, `GET /api/totem/qr`, `POST /api/totem/punch-qr`, `POST /api/totem/kiosk-punch`, `POST /api/totem/pin`, `/api/lgpd/biometrics/{consent,revoke,enroll}`.
- Telas: `/totem` (Kiosk com QR Code SVG girando a cada 30s + contagem regressiva + batida CPF/PIN + comprovante NSR), `/ponto` (batida por código TOTP + card LGPD/PIN) e `/painel/totens` (`owner`/`admin`/`hr`).
