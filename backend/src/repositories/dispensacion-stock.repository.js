const { fail } = require("../validators/administrative.validator");

async function verificarSinMovimientosHistoricos(db, solicitudId) {
    const { rows } = await db.query(
        "SELECT 1 FROM farmacia_stock_eventos WHERE solicitud_id=$1 LIMIT 1",
        [solicitudId]
    );
    if (rows.length) fail("El pedido tiene movimientos históricos de inventario que requieren conciliación.", 409);
}

async function moverStock(db, { order, nuevas = {}, entrega = false }) {
    await verificarSinMovimientosHistoricos(db, order.solicitud_id);
    const previas = order.preparadas;
    const ids = [...new Set([...Object.keys(previas), ...Object.keys(nuevas)])].map(Number).sort((a, b) => a - b);
    if (entrega && !ids.length) fail("No existe una preparación para descontar.", 409);
    for (const medicamentoId of ids) {
        const anterior = previas[medicamentoId] || 0;
        const delta = (nuevas[medicamentoId] || 0) - anterior;
        if (!entrega && delta === 0) continue;
        const cantidad = entrega ? anterior : Math.abs(delta);
        if (entrega) continue;
        const ajusteStock = delta > 0 ? -cantidad : cantidad;
        const changed = await db.query(
            `UPDATE medicamentos SET stock=stock+$2
             WHERE id=$1 AND stock+$2>=0 AND ($2>0 OR estado='DISPONIBLE')
             RETURNING id`, [medicamentoId, ajusteStock]
        );
        if (!changed.rows.length) {
            fail(delta > 0 ? "No hay existencias disponibles suficientes en el catálogo." : "No se pudo liberar la reserva de inventario.", 409);
        }
    }
}

module.exports = { moverStock, verificarSinMovimientosHistoricos };
