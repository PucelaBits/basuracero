ALTER TABLE reportes_solucion ADD COLUMN es_autor INTEGER CHECK(es_autor IN (0,1));
