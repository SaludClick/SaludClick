ALTER TABLE dispensaciones_etapas DROP CONSTRAINT dispensaciones_etapas_estado_check;
ALTER TABLE dispensaciones_etapas ADD CONSTRAINT dispensaciones_etapas_estado_check
    CHECK (estado IN ('DOCUMENTADA','AUTORIZADA','ASIGNADA','PREPARADA','EN_REPARTO','PARCIAL','ENTREGADA','CANCELADA','RECHAZADA'));

ALTER TABLE dispensaciones_etapas
    ADD COLUMN autorizacion_pdf bytea,
    ADD COLUMN autorizacion_nombre varchar(120),
    ADD COLUMN autorizacion_actor_id integer REFERENCES usuarios(id),
    ADD COLUMN autorizacion_fecha timestamptz,
    ADD CONSTRAINT dispensacion_documento_autorizado_check
    CHECK ((autorizacion_pdf IS NULL AND autorizacion_nombre IS NULL AND autorizacion_actor_id IS NULL
            AND autorizacion_fecha IS NULL AND estado <> 'DOCUMENTADA')
        OR (autorizacion_pdf IS NOT NULL AND octet_length(autorizacion_pdf) BETWEEN 1 AND 5242880
            AND autorizacion_nombre IS NOT NULL AND autorizacion_actor_id IS NOT NULL
            AND autorizacion_fecha IS NOT NULL AND farmacia_id IS NOT NULL));

-- La revisión de medicamentos incrementa la versión de la asignación sin cambiar su titularidad.
CREATE OR REPLACE FUNCTION proteger_asignacion_historica() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'version') = (to_jsonb(OLD) - 'version') THEN
            RETURN NEW;
        END IF;
    END IF;
    IF NEW.activa THEN
        PERFORM 1 FROM solicitudes WHERE id=NEW.solicitud_id FOR UPDATE;
        IF EXISTS (SELECT 1 FROM dispensaciones_etapas WHERE solicitud_id=NEW.solicitud_id) THEN
            RAISE EXCEPTION 'La solicitud se gestiona mediante dispensación por etapas.' USING ERRCODE='23514';
        END IF;
    END IF;
    RETURN NEW;
END
$$;
