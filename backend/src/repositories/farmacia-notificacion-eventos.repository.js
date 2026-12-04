const { habilitadas } = require('../config/farmacia-notificaciones');

async function registrarEvento(c, farmaciaId, tipo, titulo, mensaje, referencia) {
    const result = await c.query(`INSERT INTO notificaciones_farmacia
        (destinatario_id,tipo,titulo,mensaje,referencia_evento)
        VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(destinatario_id,referencia_evento) DO NOTHING RETURNING id`,
    [farmaciaId,tipo,titulo,mensaje,referencia]);
    return result.rows.length > 0;
}

function nivel(stock, minimo) {
    if (stock === 0) return 'agotado';
    if (minimo > 0 && stock <= minimo) return 'bajo';
    return 'disponible';
}

async function registrarStock(c, farmaciaId, origen, evento, anterior, actual) {
    if (!habilitadas() || anterior.stock < 0 || actual.stock < 0) return false;
    const minimo = value => value.stock_minimo || 0;
    const previo = nivel(anterior.stock, minimo(anterior));
    const siguiente = nivel(actual.stock, minimo(actual));
    if (previo === siguiente) return false;

    let tipo, titulo;
    if (siguiente === 'agotado') {
        tipo = 'STOCK_AGOTADO';
        titulo = 'Agotado';
    } else if (actual.stock > anterior.stock && (previo === 'agotado' || previo === 'bajo') && siguiente === 'disponible') {
        await c.query(`UPDATE notificaciones_farmacia SET leida_at=COALESCE(leida_at,now())
          WHERE destinatario_id=$1 AND tipo IN ('STOCK_BAJO','STOCK_AGOTADO')
            AND referencia_evento LIKE $2 AND leida_at IS NULL`,[farmaciaId,`stock:${origen}:${actual.id}:%`]);
        tipo = 'STOCK_REPUESTO';
        titulo = 'Stock actualizado';
    } else if (siguiente === 'bajo') {
        tipo = 'STOCK_BAJO';
        titulo = 'Stock bajo';
    } else {
        return false;
    }
    const mensaje=actual.nombre+': '+actual.stock+' unidades disponibles. Stock mínimo: '+minimo(actual)+' unidades.';
    return registrarEvento(c, farmaciaId, tipo, titulo, mensaje,`stock:${origen}:${actual.id}:${evento}`);
}

module.exports = { registrarEvento, registrarStock };
