CREATE TABLE IF NOT EXISTS rondas_cerradas (
    incidencia_id INTEGER NOT NULL REFERENCES incidencias(id) ON DELETE CASCADE,
    ronda INTEGER NOT NULL CHECK(ronda >= 1),
    fecha_cierre DATETIME,
    cierre_origen TEXT CHECK(cierre_origen IN ('autor','votos','admin')),
    cierre_canal TEXT CHECK(cierre_canal IN ('correo')),
    fecha_reapertura DATETIME NOT NULL,
    PRIMARY KEY (incidencia_id, ronda)
);
CREATE TABLE IF NOT EXISTS reportes_solucion_historicos (
    id INTEGER PRIMARY KEY,
    incidencia_id INTEGER NOT NULL,
    ronda INTEGER NOT NULL,
    ip TEXT,
    fecha DATETIME,
    usuario TEXT,
    es_autor INTEGER CHECK(es_autor IN (0,1)),
    FOREIGN KEY (incidencia_id, ronda) REFERENCES rondas_cerradas(incidencia_id, ronda) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_reportes_solucion_historicos_incidencia_ronda
    ON reportes_solucion_historicos(incidencia_id, ronda);
CREATE INDEX IF NOT EXISTS idx_reportes_solucion_historicos_fecha
    ON reportes_solucion_historicos(fecha);
