ALTER TABLE incidencias ADD COLUMN cierre_origen TEXT CHECK(cierre_origen IN ('autor','votos','admin'));
