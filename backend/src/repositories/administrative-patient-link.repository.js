const { clave } = require('../services/farmacia-identidad.rules');

async function linkPatients(db, actor, userId, source) {
    const eligible = (await db.$queryRawUnsafe(`
        SELECT u.id, u.cedula, u.tipo_documento FROM usuarios u
        WHERE u.rol_id=2 AND u.cedula IS NOT NULL
          AND (u.id=$1 OR ($1::int IS NULL AND u.estado='ACTIVO'))
          AND NOT EXISTS (SELECT 1 FROM afiliado_cuentas_origen a WHERE a.usuario_id=u.id)
    `, userId)).filter(u => clave(u.tipo_documento, u.cedula));
    if (!eligible.length) return 0;

    const { afiliados } = await (source ?? require('./afiliados-origen.repository')).leer();
    const matches = new Map();
    for (const a of afiliados) {
        const key = clave(a.tipo_documento, a.documento);
        if (!key || a.estado?.trim().toLowerCase() !== 'activo') continue;
        matches.set(key, matches.has(key) ? null : a);
    }
    const candidates = eligible.flatMap(u => {
        const a = matches.get(clave(u.tipo_documento, u.cedula));
        return a?.id && a.eps_id ? [{ usuario_id: u.id, afiliado_id: a.id, eps_id: a.eps_id }] : [];
    });
    if (!candidates.length) return 0;

    const linked = await db.$queryRawUnsafe(`
        WITH rutas AS (
            SELECT p.*, r.farmacia_id
            FROM jsonb_to_recordset($1::jsonb) p(usuario_id int, afiliado_id text, eps_id text)
            JOIN farmacia_rutas_eps r ON r.eps_id=p.eps_id AND r.activa
            JOIN usuarios admin ON admin.id=r.autorizado_por AND admin.rol_id=1 AND admin.estado='ACTIVO'
            JOIN usuarios actor ON actor.id=$2 AND actor.rol_id=1 AND actor.estado='ACTIVO'
            JOIN usuarios f ON f.id=r.farmacia_id AND f.rol_id=3 AND f.estado='ACTIVO'
            JOIN eps_farmacias ef ON ef.farmacia_id=f.id AND ef.eps_id=r.eps_id AND ef.activa
            JOIN eps_entidades e ON e.id=r.eps_id AND e.activa
            WHERE (SELECT count(*) FROM eps_farmacias WHERE farmacia_id=f.id AND activa)=1
            FOR SHARE OF r,admin,actor,f,ef,e
        ), vinculados AS (
            INSERT INTO afiliado_cuentas_origen(usuario_id,afiliado_id,eps_id,verificado_por)
            SELECT usuario_id,afiliado_id,eps_id,$2 FROM rutas
            ON CONFLICT DO NOTHING
            RETURNING usuario_id,afiliado_id
        )
        INSERT INTO farmacia_autorizacion_eventos(actor_id,farmacia_id,tipo,detalle)
        SELECT $2,r.farmacia_id,'IDENTIDAD_VERIFICADA',
            jsonb_build_object('usuarioId',v.usuario_id,'afiliadoId',v.afiliado_id)
        FROM vinculados v JOIN rutas r USING(usuario_id,afiliado_id)
        RETURNING id
    `, JSON.stringify(candidates), actor);
    return linked.length;
}

module.exports = { linkPatients };
