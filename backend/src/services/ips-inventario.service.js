const { fail } = require("../validators/administrative.validator");

function crearConsultaInventario(pool) {
    return async (actor, { desde = "", hasta = "" } = {}) => {
        const valida = value => value === "" || (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value).toJSON()?.slice(0, 10) === value);
        if (!valida(desde) || !valida(hasta) || (desde && hasta && desde > hasta)) fail("Rango de fechas invÃ¡lido.");
        const db = await pool.connect();
        try {
            await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
            const { rows: [ips] } = await db.query(`SELECT i.id FROM ips_accesos a
                JOIN ips_entidades i ON i.id=a.ips_id JOIN usuarios u ON u.id=a.usuario_id
                WHERE a.usuario_id=$1 AND a.activo AND i.activa AND u.rol_id=4 AND u.estado='ACTIVO'
                AND u.session_version=$2 AND (a.revocado_at IS NULL OR to_timestamp($3)>a.revocado_at)`,
            [actor.id, actor.sv, actor.iat]);
            if (!ips) fail("Se requiere una vinculaciÃ³n IPS activa.", 403);
            const params = [ips.id, desde || null, hasta || null];
            const { rows: [totales] } = await db.query(`WITH pedidos AS (
                SELECT DISTINCT d.solicitud_id,d.estado FROM dispensaciones_etapas d
                WHERE d.ips_id=$1 AND d.autorizacion_fecha IS NOT NULL
                AND ($2::date IS NULL OR d.autorizacion_fecha >= $2::date::timestamp AT TIME ZONE 'America/Bogota')
                AND ($3::date IS NULL OR d.autorizacion_fecha < ($3::date+1)::timestamp AT TIME ZONE 'America/Bogota')
            ), eps AS (SELECT e.eps_id FROM ips_eps e JOIN eps_entidades x ON x.id=e.eps_id
                WHERE e.ips_id=$1 AND e.activa AND x.activa)
            SELECT (SELECT count(DISTINCT a.usuario_id)::int FROM afiliado_cuentas_origen a
                JOIN usuarios u ON u.id=a.usuario_id WHERE a.eps_id IN (SELECT eps_id FROM eps)
                AND a.verificado_at IS NOT NULL AND u.rol_id=2 AND u.estado='ACTIVO') clientes_activos,
                (SELECT count(*)::int FROM pedidos) solicitudes_recibidas,
                (SELECT count(*)::int FROM pedidos WHERE estado IN ('PENDIENTE','AUTORIZADA','ASIGNADA')) solicitudes_pendientes,
                (SELECT count(*)::int FROM pedidos WHERE estado='APROBADA') solicitudes_aprobadas,
                (SELECT count(*)::int FROM pedidos WHERE estado='RECHAZADA') solicitudes_rechazadas,
                (SELECT count(*)::int FROM pedidos WHERE estado IN ('PREPARANDO','LISTA','EN_REPARTO','PARCIAL')) solicitudes_en_proceso,
                (SELECT count(*)::int FROM pedidos WHERE estado='ENTREGADA') solicitudes_entregadas,
                (SELECT count(DISTINCT f.farmacia_id)::int FROM eps_farmacias f
                    WHERE f.eps_id IN (SELECT eps_id FROM eps) AND f.activa) farmacias_vinculadas`, params);
            const { rows: estados } = await db.query(`SELECT d.estado,count(DISTINCT d.solicitud_id)::int total
                FROM dispensaciones_etapas d WHERE d.ips_id=$1 AND d.autorizacion_fecha IS NOT NULL
                AND ($2::date IS NULL OR d.autorizacion_fecha >= $2::date::timestamp AT TIME ZONE 'America/Bogota')
                AND ($3::date IS NULL OR d.autorizacion_fecha < ($3::date+1)::timestamp AT TIME ZONE 'America/Bogota')
                GROUP BY d.estado ORDER BY d.estado`, params);
            await db.query("COMMIT");
            return { ...totales, estados };
        } catch (error) {
            await db.query("ROLLBACK");
            throw error;
        } finally { db.release(); }
    };
}

module.exports = { crearConsultaInventario };
