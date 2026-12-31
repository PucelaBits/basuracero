ALTER TABLE incidencias ADD COLUMN cierre_canal TEXT CHECK(cierre_canal IN ('correo'));
