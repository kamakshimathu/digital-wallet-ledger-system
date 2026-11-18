-- Preserve the applied Phase 0 version and checksum; never rewrite its migration.
ALTER TABLE public.schema_migrations ADD COLUMN id BIGINT GENERATED ALWAYS AS IDENTITY;
ALTER TABLE public.schema_migrations DROP CONSTRAINT schema_migrations_pkey;
ALTER TABLE public.schema_migrations ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (id);
ALTER TABLE public.schema_migrations ADD CONSTRAINT schema_migrations_version_key UNIQUE (version);
