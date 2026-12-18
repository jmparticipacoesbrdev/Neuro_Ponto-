-- Migration 20261217000900: Politica de canais permitidos por filial (Fase 5C)
-- Permite restringir uma filial a, por exemplo, somente TOTEM ou WEB+MOBILE+TOTEM.

ALTER TABLE public.branches
  ADD COLUMN IF NOT EXISTS allowed_punch_channels text[]
  NOT NULL
  DEFAULT ARRAY['WEB', 'MOBILE', 'TOTEM']::text[];

ALTER TABLE public.branches
  DROP CONSTRAINT IF EXISTS branches_allowed_punch_channels_check;

ALTER TABLE public.branches
  ADD CONSTRAINT branches_allowed_punch_channels_check
  CHECK (
    cardinality(allowed_punch_channels) >= 1
    AND allowed_punch_channels <@ ARRAY['WEB', 'MOBILE', 'TOTEM']::text[]
  );

NOTIFY pgrst, 'reload schema';
