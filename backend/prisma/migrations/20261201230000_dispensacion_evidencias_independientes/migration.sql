BEGIN;

CREATE TABLE dispensacion_evidencias_independientes (
    id uuid PRIMARY KEY,
    farmacia_id integer NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
    eps_id varchar(80) NOT NULL REFERENCES eps_entidades(id) ON DELETE RESTRICT,
    domiciliario_id integer NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
    clave uuid NOT NULL,
    nombre varchar(120) NOT NULL,
    tipo_mime varchar(32) NOT NULL CHECK (tipo_mime IN ('application/pdf','image/jpeg','image/png')),
    sha256 char(64) NOT NULL,
    contenido bytea NOT NULL CHECK (octet_length(contenido) BETWEEN 1 AND 5242880),
    fecha timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (farmacia_id, domiciliario_id, clave)
);

CREATE INDEX dispensacion_evidencia_independiente_farmacia_fecha_idx
    ON dispensacion_evidencias_independientes(farmacia_id, fecha DESC);
CREATE INDEX dispensacion_evidencia_independiente_eps_fecha_idx
    ON dispensacion_evidencias_independientes(eps_id, fecha DESC);

COMMIT;
