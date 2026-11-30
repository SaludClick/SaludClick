CREATE TABLE vitalix_solicitudes_identidad (
    caso_id integer PRIMARY KEY REFERENCES administrative_cases(id),
    datos jsonb NOT NULL,
    nombre_pdf varchar(120) NOT NULL,
    pdf bytea NOT NULL CHECK (octet_length(pdf) BETWEEN 1 AND 5242880),
    clave_envio uuid NOT NULL,
    huella char(64) NOT NULL,
    estado text NOT NULL DEFAULT 'PENDIENTE' CHECK (estado IN ('PENDIENTE','APROBADA','RECHAZADA')),
    motivo varchar(500),
    validado_por integer REFERENCES usuarios(id),
    validado_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((estado = 'PENDIENTE' AND validado_por IS NULL AND validado_at IS NULL)
        OR (estado <> 'PENDIENTE' AND validado_por IS NOT NULL AND validado_at IS NOT NULL)),
    CHECK ((estado = 'RECHAZADA') = (motivo IS NOT NULL))
);

CREATE UNIQUE INDEX vitalix_identidad_correo
    ON vitalix_solicitudes_identidad ((datos->>'correo')) WHERE estado <> 'RECHAZADA';
CREATE UNIQUE INDEX vitalix_identidad_documento
    ON vitalix_solicitudes_identidad ((datos->>'cedula'))
    WHERE estado <> 'RECHAZADA' AND datos->>'cedula' IS NOT NULL;
