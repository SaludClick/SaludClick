const pool = require("../config/database");
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const formulasPrivadas = require('../config/formulas-privadas');

async function crearSolicitudFormula(usuarioId, key, hash, nombre, pdf) {
    const db = await pool.connect();
    let file, committing = false;
    try {
        await db.query('BEGIN');
        const { rows: [patient] } = await db.query(
            "SELECT id FROM usuarios WHERE id=$1 AND rol_id=2 AND estado='ACTIVO' FOR SHARE", [usuarioId]);
        if (!patient) throw Object.assign(new Error('La cuenta del paciente no está vigente.'), { status: 403 });
        const { rows: [created] } = await db.query(
            `INSERT INTO solicitudes(usuario_id,estado,tipo_entrega,idempotency_key,idempotency_hash,solo_formula)
             VALUES($1,'PENDIENTE','RECOGER',$2,$3,true)
             ON CONFLICT(usuario_id,idempotency_key) DO NOTHING RETURNING id`, [usuarioId,key,hash]);
        if (!created) {
            const { rows: [previous] } = await db.query(
                `SELECT s.id,s.estado,s.solo_formula,s.idempotency_hash,
                   NOT EXISTS(SELECT 1 FROM farmacia_asignaciones a WHERE a.solicitud_id=s.id AND a.activa) AS pendiente
                 FROM solicitudes s WHERE s.usuario_id=$1 AND s.idempotency_key=$2`, [usuarioId,key]);
            if (!previous?.solo_formula || previous.idempotency_hash !== hash) throw orderConflict('La clave de envío ya se utilizó.');
            if (previous.pendiente) throw orderConflict('La solicitud no tiene una farmacia asignada.');
            const { rows: archivos } = await db.query(`
                SELECT f.id,f.nombre_archivo,f.nombre_original AS nombre,f.tipo_mime,g.permite_descarga
                FROM farmacia_formulas_autorizadas g JOIN formulas_medicas f ON f.id=g.formula_id
                WHERE g.solicitud_id=$1 AND g.activa AND g.autorizado_por=$2
                  AND f.usuario_id=$2 AND f.estado<>'ELIMINADA' AND f.tipo_mime='application/pdf'`,
                [previous.id,usuarioId]);
            const { formulasDisponibles } = require('../services/farmacia-formula-archivo.service');
            if (!(await formulasDisponibles(archivos)).length)
                throw orderConflict('No se pudo confirmar el PDF original de la solicitud.');
            await db.query('COMMIT');
            return { solicitudId:previous.id,estado:previous.estado,soloFormula:true,asignacionPendiente:false,replayed:true };
        }
        const farmacia = require('./farmacia-operacion.repository').createRepository();
        const asignacion = await farmacia.asignarNuevaEn(db,created.id,usuarioId);
        if (asignacion.asignacionPendiente) throw orderConflict('No hay una farmacia autorizada para tu cuenta. La solicitud no se guardó.');
        const dir = formulasPrivadas;
        await fs.mkdir(dir,{recursive:true,mode:0o700});
        const nombreArchivo = randomUUID() + '.pdf';
        const target = path.join(dir,nombreArchivo);
        const handle = await fs.open(target,'wx',0o600);
        file = target;
        try { await handle.writeFile(pdf); }
        finally { await handle.close(); }
        const formulaId = await require('./formula.repository').crear({
            usuarioId,nombreArchivo,nombreOriginal:nombre,tipoMime:'application/pdf',tamano:pdf.length
        },db);
        await farmacia.autorizarFormulaEn(db,usuarioId,created.id,formulaId,true,{pdfRequerido:true,soloFormula:true});
        committing = true;
        await db.query('COMMIT');
        return {...asignacion,solicitudId:created.id,estado:'PENDIENTE',soloFormula:true,replayed:false};
    } catch (error) {
        await db.query('ROLLBACK').catch(()=>{});
        if (file && !committing) await fs.unlink(file).catch(()=>{});
        throw error;
    } finally {
        db.release();
    }
}

function orderConflict(message) {
    return Object.assign(new Error(message), { status: 409 });
}

async function buscarPedidoIdempotenteEn(queryable, usuarioId, key, hash) {
    const { rows } = await queryable.query(
        `SELECT s.id AS "solicitudId", s.idempotency_hash,
                p.id AS "pagoId", p.monto AS total, p.estado,
                p.metodo, p.marca, p.ultimos_digitos, p.referencia
         FROM solicitudes s
         LEFT JOIN pagos p ON p.solicitud_id = s.id AND p.usuario_id = s.usuario_id
         WHERE s.usuario_id = $1 AND s.idempotency_key = $2`,
        [usuarioId, key]
    );
    if (!rows.length) return null;

    const pedido = rows[0];
    if (pedido.idempotency_hash !== hash) {
        throw orderConflict(
            "La clave Idempotency-Key ya fue utilizada con otros datos."
        );
    }
    if (pedido.pagoId == null) {
        throw new Error("No se pudo recuperar el resultado del pedido anterior.");
    }

    return {
        solicitudId: pedido.solicitudId,
        pagoId: pedido.pagoId,
        total: Number(pedido.total),
        pago: {
            estado: pedido.estado,
            metodo: pedido.metodo,
            marca: pedido.marca,
            ultimos_digitos: pedido.ultimos_digitos,
            referencia: pedido.referencia
        },
        replayed: true
    };
}

async function buscarPedidoIdempotente(usuarioId, key, hash) {
    return buscarPedidoIdempotenteEn(pool, usuarioId, key, hash);
}

async function listarMedicamentos(ids) {
    if (!ids || ids.length === 0) return [];

    const placeholders = ids.map((_, index) => `$${index + 1}`).join(",");
    const { rows } = await pool.query(
        `SELECT id, nombre, descripcion, categoria_id, precio, stock, imagen, estado
         FROM medicamentos WHERE id IN (${placeholders})`,
        ids
    );
    return rows;
}

async function crearPedidoConPago({
    usuarioId, tipoEntrega, direccion, observaciones, items, total, pago,
    idempotencyKey, idempotencyHash, formula
}) {
    const connection = await pool.connect();
    try {
        await connection.query("BEGIN");

        const pedidoResult = await connection.query(
            `INSERT INTO solicitudes
                (usuario_id, estado, tipo_entrega, direccion, observaciones,
                 idempotency_key, idempotency_hash)
             VALUES ($1, 'APROBADA', $2, $3, $4, $5, $6)
             ON CONFLICT (usuario_id, idempotency_key) DO NOTHING
             RETURNING id`,
            [usuarioId, tipoEntrega, direccion || null, observaciones || null,
                idempotencyKey, idempotencyHash]
        );

        if (!pedidoResult.rows.length) {
            const existing = await buscarPedidoIdempotenteEn(
                connection,
                usuarioId,
                idempotencyKey,
                idempotencyHash
            );
            if (!existing) {
                throw new Error("No se pudo recuperar el resultado del pedido anterior.");
            }
            await connection.query("COMMIT");
            return existing;
        }

        const solicitudId = pedidoResult.rows[0].id;
        const orderedItems = [...items].sort(
            (a, b) => a.medicamento_id - b.medicamento_id
        );

        for (const item of orderedItems) {
            const { rows } = await connection.query(
                `SELECT id, nombre, precio, stock, estado
                 FROM medicamentos WHERE id = $1 FOR UPDATE`,
                [item.medicamento_id]
            );
            const medicamento = rows[0];

            if (!medicamento || medicamento.estado !== "DISPONIBLE") {
                throw new Error(`El medicamento ${item.medicamento_id} no está disponible.`);
            }
            if (medicamento.stock < item.cantidad) {
                throw orderConflict(
                    `Stock insuficiente para ${medicamento.nombre}. Disponible: ${medicamento.stock}.`
                );
            }
            if (Number(medicamento.precio) !== Number(item.precio)) {
                throw orderConflict(
                    `El precio de ${medicamento.nombre} cambió. Actualiza el carrito.`
                );
            }
        }

        for (const item of orderedItems) {
            await connection.query(
                `INSERT INTO detalle_solicitud
                    (solicitud_id, medicamento_id, cantidad, precio, subtotal)
                 VALUES ($1, $2, $3, $4, $5)`,
                [solicitudId, item.medicamento_id, item.cantidad, item.precio, item.subtotal]
            );
            await connection.query(
                `UPDATE medicamentos SET stock = stock - $1 WHERE id = $2`,
                [item.cantidad, item.medicamento_id]
            );
        }

        const pagoResult = await connection.query(
            `INSERT INTO pagos
                (solicitud_id, usuario_id, referencia, metodo, marca,
                 ultimos_digitos, monto, estado, simulacion)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE)
             RETURNING id`,
            [solicitudId, usuarioId, pago.referencia, pago.metodo, pago.marca,
                pago.ultimos_digitos, total, pago.estado]
        );

        let asignacion = {};
        if (require('../config/farmacia-solicitudes').habilitadas()) {
            const farmacia = require('./farmacia-operacion.repository').createRepository();
            if (formula) {
                await farmacia.autorizarFormulaEn(connection, usuarioId, solicitudId, formula.id, formula.permiteDescarga, { pdfRequerido: true });
            }
            asignacion = await farmacia.asignarNuevaEn(connection, solicitudId, usuarioId);
        }
        await connection.query("COMMIT");
        return {
            ...asignacion,
            solicitudId,
            pagoId: pagoResult.rows[0].id,
            replayed: false
        };
    } catch (error) {
        await connection.query("ROLLBACK");
        throw error;
    } finally {
        connection.release();
    }
}

async function listarPedidosUsuario(usuarioId) {
    const { rows } = await pool.query(
        `SELECT s.id, s.fecha, s.estado, s.tipo_entrega, s.direccion, s.solo_formula,
                d.estado AS estado_dispensacion,
                COALESCE(SUM(ds.subtotal), 0) AS total,
                p.estado AS pago_estado, p.metodo AS pago_metodo,
                p.marca AS pago_marca, p.ultimos_digitos
         FROM solicitudes s
         LEFT JOIN dispensaciones_etapas d ON d.solicitud_id=s.id AND s.solo_formula
         LEFT JOIN detalle_solicitud ds ON ds.solicitud_id = s.id
         LEFT JOIN pagos p ON p.solicitud_id = s.id
         WHERE s.usuario_id = $1
         ${require('../config/farmacia-operacion').habilitada()?'AND NOT EXISTS (SELECT 1 FROM solicitudes_ocultas_paciente o WHERE o.usuario_id=s.usuario_id AND o.solicitud_id=s.id)':''}
         GROUP BY s.id, p.id, d.estado
         ORDER BY s.fecha DESC`,
        [usuarioId]
    );
    return rows;
}

async function detallePedidoUsuario(usuarioId, pedidoId) {
    const { rows } = await pool.query(
        `SELECT s.id, s.fecha, s.estado, s.tipo_entrega, s.direccion, s.solo_formula,
                d.estado AS estado_dispensacion,
                s.observaciones, ds.medicamento_id, m.nombre, m.imagen,
                ds.cantidad, ds.precio, ds.subtotal, p.referencia,
                p.estado AS pago_estado, p.metodo, p.marca, p.ultimos_digitos
         FROM solicitudes s
         LEFT JOIN dispensaciones_etapas d ON d.solicitud_id=s.id AND s.solo_formula
         LEFT JOIN detalle_solicitud ds ON ds.solicitud_id = s.id
         LEFT JOIN medicamentos m ON m.id = ds.medicamento_id
         LEFT JOIN pagos p ON p.solicitud_id = s.id
         WHERE s.usuario_id = $1 AND s.id = $2
         ORDER BY ds.id`,
        [usuarioId, pedidoId]
    );
    return rows;
}

async function eliminarPedidoUsuario(usuarioId, pedidoId) {
    const connection = await pool.connect();
    try {
        await connection.query("BEGIN");
        const { rows: pedidos } = await connection.query(
            `SELECT id FROM solicitudes
             WHERE id = $1 AND usuario_id = $2 LIMIT 1`,
            [pedidoId, usuarioId]
        );
        if (!pedidos.length) throw new Error("Pedido no encontrado.");
        if(require('../config/farmacia-operacion').habilitada()) {
            await connection.query('INSERT INTO solicitudes_ocultas_paciente(usuario_id,solicitud_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[usuarioId,pedidoId]);
            await connection.query('COMMIT');return true;
        }

        await connection.query(
            "DELETE FROM pagos WHERE solicitud_id = $1 AND usuario_id = $2",
            [pedidoId, usuarioId]
        );
        await connection.query(
            "DELETE FROM detalle_solicitud WHERE solicitud_id = $1",
            [pedidoId]
        );
        await connection.query(
            "DELETE FROM solicitudes WHERE id = $1 AND usuario_id = $2",
            [pedidoId, usuarioId]
        );
        await connection.query("COMMIT");
        return true;
    } catch (error) {
        await connection.query("ROLLBACK");
        throw error;
    } finally {
        connection.release();
    }
}

module.exports = {
    crearSolicitudFormula,
    listarMedicamentos,
    buscarPedidoIdempotente,
    crearPedidoConPago,
    listarPedidosUsuario,
    detallePedidoUsuario,
    eliminarPedidoUsuario
};
