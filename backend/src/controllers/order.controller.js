const orderService = require("../services/order.service");

// =================================================
// CREAR PEDIDO
// =================================================

async function crearPedido(req, res) {
    res.set('Cache-Control','no-store');
    const idempotencyKey = req.get("Idempotency-Key");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        String(idempotencyKey || "")
    )) {
        return res.status(400).json({
            ok: false,
            mensaje: "La clave Idempotency-Key debe ser un UUID válido."
        });
    }

    try {
        const resultado = await orderService.crearPedido(
            req.usuario.id,
            req.body,
            idempotencyKey
        );
        const {destinatarios,...publico}=resultado;
        if(destinatarios?.length)try{await req.app.get('farmaciaNotificationEvents')?.(destinatarios);}catch{}

        res.status(201).json({
            ok: true,
            mensaje: publico.soloFormula ? "Fórmula médica recibida." : "Pedido creado y pago simulado aprobado.",
            ...publico
        });

    } catch (error) {
        if (Object.hasOwn(req.body || {}, 'formulaPdf') && ['42P01', '42703'].includes(error.code)) {
            return res.status(503).json({
                ok: false, codigo: 'SOLICITUD_FORMULA_ESQUEMA_PENDIENTE',
                mensaje: 'El esquema para solicitudes con fórmula médica no está actualizado. La solicitud no se guardó.'
            });
        }
        const status = [400, 403, 409, 503].includes(error.status)
            ? error.status
            : 500;
        if(status===500)console.error("Error al crear pedido.");
        res.status(status).json({
            ok: false,
            mensaje: status === 500
                ? "No se pudo crear el pedido."
                : error.message
        });
    }
}

// =================================================
// LISTAR PEDIDOS
// =================================================

async function listarPedidos(req, res) {
    try {
        const pedidos = await orderService.listarPedidos(
            req.usuario.id
        );

        res.json({
            ok: true,
            pedidos
        });

    } catch (error) {
        console.error("Error al listar pedidos.");

        res.status(500).json({
            ok: false,
            mensaje: "No se pudo consultar el historial."
        });
    }
}

// =================================================
// DETALLE DEL PEDIDO
// =================================================

async function detallePedido(req, res) {
    try {
        const pedidoId = Number(req.params.id);

        if (
            !Number.isInteger(pedidoId) ||
            pedidoId < 1
        ) {
            return res.status(400).json({
                ok: false,
                mensaje: "Pedido inválido."
            });
        }

        const detalle = await orderService.detallePedido(
            req.usuario.id,
            pedidoId
        );

        if (!detalle.length) {
            return res.status(404).json({
                ok: false,
                mensaje: "Pedido no encontrado."
            });
        }

        res.json({
            ok: true,
            pedido: detalle
        });

    } catch (error) {
        console.error("Error al consultar pedido.");

        res.status(500).json({
            ok: false,
            mensaje: "No se pudo consultar el pedido."
        });
    }
}

// =================================================
// ELIMINAR PEDIDO
// =================================================

async function eliminarPedido(req, res) {
    try {
        const pedidoId = Number(req.params.id);

        if (
            !Number.isInteger(pedidoId) ||
            pedidoId < 1
        ) {
            return res.status(400).json({
                ok: false,
                mensaje: "Pedido inválido."
            });
        }

        await orderService.eliminarPedido(
            req.usuario.id,
            pedidoId
        );

        res.json({
            ok: true,
            mensaje: "Pedido eliminado correctamente."
        });

    } catch (error) {
        if (error.message === "Pedido no encontrado.") {
            return res.status(404).json({
                ok: false,
                mensaje: error.message
            });
        }
        if (error.code === '23503' && ['farmacia_asignaciones_solicitud_id_fkey',
            'farmacia_solicitud_eventos_solicitud_id_fkey', 'farmacia_formulas_autorizadas_solicitud_id_fkey'].includes(error.constraint)) {
            return res.status(409).json({ ok: false, mensaje: 'El pedido conserva un registro de Farmacia y no se puede eliminar.' });
        }

        console.error("Error al eliminar pedido.");
        res.status(500).json({
            ok: false,
            mensaje: "No se pudo eliminar el pedido."
        });
    }
}

// =================================================
// EXPORTAR
// =================================================

module.exports = {
    crearPedido,
    listarPedidos,
    detallePedido,
    eliminarPedido
};
