ALTER TABLE incidencias ADD COLUMN ronda_resolucion INTEGER NOT NULL DEFAULT 1 CHECK(ronda_resolucion >= 1);
