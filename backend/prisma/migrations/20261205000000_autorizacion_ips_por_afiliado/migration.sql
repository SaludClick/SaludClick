CREATE TABLE ips_autorizaciones_afiliado (
    id uuid PRIMARY KEY,
    eps_id text NOT NULL REFERENCES eps_entidades(id),
    afiliado_id text NOT NULL,
    identidad_hash text NOT NULL,
    ips_id text NOT NULL REFERENCES ips_entidades(id),
    farmacia_id integer NOT NULL REFERENCES usuarios(id),
    actor_id integer NOT NULL REFERENCES usuarios(id),
    clave uuid NOT NULL,
    huella text NOT NULL,
    nombre varchar(120) NOT NULL,
    pdf bytea CHECK (octet_length(pdf) BETWEEN 1 AND 5242880),
    fecha timestamptz NOT NULL DEFAULT clock_timestamp(),
    vence_at timestamptz NOT NULL,
    cerrada_at timestamptz,
    solicitud_id integer UNIQUE REFERENCES dispensaciones_etapas(solicitud_id),
    UNIQUE (actor_id, clave),
    CHECK ((solicitud_id IS NULL) = (pdf IS NOT NULL))
);
CREATE UNIQUE INDEX ips_autorizaciones_afiliado_pendiente
    ON ips_autorizaciones_afiliado(eps_id, afiliado_id) WHERE cerrada_at IS NULL;
CREATE INDEX ips_autorizaciones_afiliado_farmacia
    ON ips_autorizaciones_afiliado(farmacia_id, fecha DESC) WHERE cerrada_at IS NULL;
