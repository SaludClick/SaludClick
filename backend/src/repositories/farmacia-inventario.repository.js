const { AMBITO, createRepository } = require('./farmacia-operacion.repository');

function createInventoryRepository(db, origen) {
    const { scoped, tx } = createRepository(db, undefined, origen);
    return (id, { propio, solicitudes, etapas }) => {
        const read = async c => {
            const { rows: [farmacia] } = await c.query(
                "SELECT concat_ws(' ', nombre, apellido) AS nombre FROM usuarios WHERE id=$1", [id]);
            const { rows: medicamentos } = await c.query(`
                SELECT m.id, m.codigo_fuente, m.nombre, m.presentacion, m.stock_minimo, m.requiere_formula,
                    m.descripcion, m.nombre_generico, m.principio_activo, m.registro_sanitario, m.cum,
                    cat.nombre AS categoria, m.stock, m.estado::text AS estado,
                    ${propio ? 'x.reservado' : 'NULL'} AS reservado
                FROM medicamentos m LEFT JOIN categorias cat ON cat.id=m.categoria_id
                ${propio ? 'LEFT JOIN farmacia_existencias x ON x.medicamento_id=m.id AND x.farmacia_id=$1' : ''}
                ORDER BY m.nombre,m.id`, propio ? [id] : []);

            const pedidos = solicitudes ? (await c.query(`
                SELECT s.id, fa.asignada_at AS recepcion,
                    ${etapas ? `CASE d.estado
                        WHEN 'EN_REPARTO' THEN 'EN_CAMINO' WHEN 'PREPARADA' THEN 'LISTA'
                        WHEN 'PARCIAL' THEN 'PARCIAL' WHEN 'ENTREGADA' THEN 'ENTREGADA'
                        WHEN 'RECHAZADA' THEN 'RECHAZADA' WHEN 'CANCELADA' THEN 'CANCELADA'
                        ELSE s.estado::text END` : 's.estado::text'} AS estado,
                    entregas.fecha AS entrega, COALESCE(items.lineas,'[]'::jsonb) AS items
                FROM solicitudes s JOIN farmacia_asignaciones fa ON fa.solicitud_id=s.id
                ${etapas ? 'LEFT JOIN dispensaciones_etapas d ON d.solicitud_id=s.id AND d.farmacia_id=fa.farmacia_id' : ''}
                LEFT JOIN LATERAL (
                    SELECT max(fecha) AS fecha FROM (
                        SELECT created_at AS fecha FROM farmacia_solicitud_eventos
                        WHERE solicitud_id=s.id AND farmacia_id=$1 AND estado='ENTREGADA'
                        ${etapas ? `UNION ALL SELECT e.fecha FROM dispensacion_eventos e
                            WHERE e.solicitud_id=d.solicitud_id AND e.resultado->>'estado' IN ('ENTREGADA','PARCIAL')
                              AND e.resultado ? 'entrega'` : ''}
                    ) fechas
                ) entregas ON true
                LEFT JOIN LATERAL (
                    SELECT jsonb_agg(to_jsonb(linea) ORDER BY linea.id) AS lineas FROM (
                        SELECT m.id,m.codigo_fuente,m.nombre,sum(ds.cantidad) AS cantidad
                        FROM detalle_solicitud ds JOIN medicamentos m ON m.id=ds.medicamento_id
                        WHERE ds.solicitud_id=s.id GROUP BY m.id
                        ${etapas ? `UNION ALL SELECT m.id,m.codigo_fuente,m.nombre,item.value::bigint
                            FROM jsonb_each_text(d.autorizadas) item JOIN medicamentos m ON m.id=item.key::int
                            WHERE NOT EXISTS (SELECT 1 FROM detalle_solicitud WHERE solicitud_id=s.id)` : ''}
                    ) linea
                ) items ON true
                WHERE ${AMBITO} ORDER BY fa.asignada_at DESC,s.id DESC`, [id])).rows : null;

            const { rows: movimientos } = await c.query(`
                WITH entregas(medicamento_id, cantidad) AS (
                    ${propio ? `SELECT medicamento_id, cantidad FROM farmacia_stock_eventos
                        WHERE farmacia_id=$1 AND tipo='ENTREGA' UNION ALL` : ''}
                    SELECT (item->>'medicamentoId')::int, (item->>'cantidad')::int
                    FROM farmacia_solicitud_eventos e CROSS JOIN LATERAL jsonb_array_elements(e.cantidades) item
                    WHERE e.farmacia_id=$1 AND e.estado='ENTREGADA'
                    ${propio ? `AND NOT EXISTS (SELECT 1 FROM farmacia_stock_eventos x
                        WHERE x.farmacia_id=e.farmacia_id AND x.solicitud_id=e.solicitud_id
                          AND x.tipo='ENTREGA' AND x.medicamento_id=(item->>'medicamentoId')::int)` : ''}
                    ${etapas ? `UNION ALL
                        SELECT item.key::int,item.value::int
                        FROM dispensacion_eventos e
                        JOIN LATERAL (
                            SELECT prep.resultado FROM dispensacion_eventos prep
                            WHERE prep.solicitud_id=e.solicitud_id AND prep.fecha<=e.fecha
                              AND (
                                  (e.accion='DISPENSAR' AND prep.accion='PREPARAR')
                                  OR (prep.accion='ASIGNAR_VISITA' AND
                                      prep.resultado->>'visita_id'=e.entrada->>'visita_id')
                              )
                            ORDER BY prep.fecha DESC LIMIT 1
                        ) preparacion ON true
                        CROSS JOIN LATERAL jsonb_each_text(preparacion.resultado->'preparadas') item
                        WHERE e.resultado ? 'entrega' AND preparacion.resultado->>'farmacia_id'=$1::text
                          ${propio ? `AND NOT EXISTS (SELECT 1 FROM farmacia_stock_eventos x
                              WHERE x.solicitud_id=e.solicitud_id AND x.farmacia_id=$1
                                AND x.operacion_etapa=e.clave AND x.tipo='ENTREGA'
                                AND x.medicamento_id=item.key::int)` : ''}` : ''}
                ), movimientos AS (
                    SELECT medicamento_id, cantidad, 'entrega' AS tipo FROM entregas
                    ${etapas ? `UNION ALL
                        SELECT item.key::int, item.value::int, 'envio'
                        FROM (
                            SELECT DISTINCT ON (solicitud_id, COALESCE(resultado->>'visita_id', clave::text)) resultado
                            FROM dispensacion_eventos
                            WHERE accion='ASIGNAR_VISITA' AND resultado->>'farmacia_id'=$1::text
                            ORDER BY solicitud_id, COALESCE(resultado->>'visita_id', clave::text), fecha
                        ) despacho
                        CROSS JOIN LATERAL jsonb_each_text(despacho.resultado->'preparadas') item` : ''}
                )
                SELECT movimientos.medicamento_id, m.codigo_fuente,m.nombre,m.presentacion,m.stock_minimo,cat.nombre AS categoria,
                    COALESCE(sum(cantidad) FILTER (WHERE tipo='envio'),0)::text AS enviados,
                    COALESCE(sum(cantidad) FILTER (WHERE tipo='entrega'),0)::text AS entregados
                FROM movimientos JOIN medicamentos m ON m.id=movimientos.medicamento_id LEFT JOIN categorias cat ON cat.id=m.categoria_id GROUP BY movimientos.medicamento_id,m.id,cat.nombre
                ORDER BY medicamento_id`, [id]);
            return { farmacia: farmacia.nombre, medicamentos, pedidos, movimientos };
        };
        return propio || solicitudes ? scoped(id, false, read) : tx(id, 3, false, read);
    };
}

module.exports = { createInventoryRepository };
