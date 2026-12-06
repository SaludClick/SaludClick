const prisma = require('../config/prisma');
const DISPONIBILIDAD = {
    bajos: { estado: 'DISPONIBLE', stock: { gt: 0 } },
    disponibles: { estado: 'DISPONIBLE', stock: { gt: 0 } },
    agotados: { estado: { in: ['DISPONIBLE', 'AGOTADO'] }, stock: 0 },
    inactivos: { estado: 'INACTIVO', stock: { gte: 0 } },
    inconsistentes: { OR: [{ stock: { lt: 0 } }, { estado: 'AGOTADO', stock: { gt: 0 } }] },
    desconocidos: { estado: null, stock: { gte: 0 } }
};
const baseSelect = { id: true, nombre: true, descripcion: true, codigo_fuente: true, imagen: true, presentacion: true, stock: true, estado: true,
    stock_minimo: true, requiere_formula: true, categoria: { select: { nombre: true } } };
const catalogoSelect = { ...baseSelect, descripcion: true, nombre_generico: true,
    principio_activo: true, concentracion: true, forma_farmaceutica: true, via_administracion: true,
    registro_sanitario: true, estado_registro_invima: true, catalogo_verificado: true };
const detailSelect = { ...catalogoSelect, categoria_id: true, cum: true, ium: true, titular_registro: true,
    modalidad_comercializacion: true, created_at: true, updated_at: true };

function whereFor({ buscar, disponibilidad, formula }) {
    const conditions = [];
    if (buscar) conditions.push({ OR: ['nombre', 'nombre_generico', 'principio_activo', 'presentacion', 'registro_sanitario', 'cum']
        .map(field => ({ [field]: { contains: buscar, mode: 'insensitive' } })) });
    if (disponibilidad !== 'todas') conditions.push(DISPONIBILIDAD[disponibilidad]);
    if (formula !== 'todas') conditions.push({ requiere_formula: formula === 'desconocido' ? null : formula === 'requiere' });
    return conditions.length ? { AND: conditions } : {};
}
async function estadosExistencias(tx) {
    return (await tx.$queryRawUnsafe(`WITH datos AS (
      SELECT id,estado::text AS estado,stock,COALESCE(stock_minimo,0) AS stock_minimo FROM medicamentos
    ) SELECT
      coalesce(array_agg(id) FILTER(WHERE estado='DISPONIBLE' AND stock>COALESCE(stock_minimo,0)),ARRAY[]::int[]) AS disponibles_ids,
      coalesce(array_agg(id) FILTER(WHERE estado='DISPONIBLE' AND stock>0 AND stock<=COALESCE(stock_minimo,0)),ARRAY[]::int[]) AS bajos_ids,
      count(*) FILTER(WHERE estado='DISPONIBLE' AND stock>COALESCE(stock_minimo,0))::int AS disponibles,
      count(*) FILTER(WHERE estado IN ('DISPONIBLE','AGOTADO') AND stock=0)::int AS agotados,
      count(*) FILTER(WHERE estado='DISPONIBLE' AND stock>0 AND stock<=COALESCE(stock_minimo,0))::int AS bajos
      FROM datos`))[0];
}
async function listar(options, catalogo = false) {
    return prisma.$transaction(async tx => {
        const estados=await estadosExistencias(tx);
        const idsFiltro=options.disponibilidad==='bajos'?estados.bajos_ids:options.disponibilidad==='disponibles'?estados.disponibles_ids:null;
        const baseWhere=whereFor(idsFiltro?{...options,disponibilidad:'todas'}:options);
        const where=idsFiltro?{...baseWhere,id:{in:idsFiltro}}:baseWhere;
        const [medicamentos, total, totalCatalogo, disponibles, agotados, inactivos, inconsistentes, desconocidos, bajos, saldo] = await Promise.all([
            tx.medicamento.findMany({ where, skip: options.skip, take: options.take, orderBy: [{ nombre: 'asc' }, { id: 'asc' }], select: catalogo ? catalogoSelect : baseSelect }),
            tx.medicamento.count({ where }), tx.medicamento.count(),
            estados.disponibles,
            estados.agotados,
            ...['inactivos', 'inconsistentes', 'desconocidos'].map(key => tx.medicamento.count({ where: DISPONIBILIDAD[key] })),
            estados.bajos,
            catalogo ? null : tx.medicamento.aggregate({ where: { id: { in: estados.disponibles_ids } }, _sum: { stock: true } })
        ]);
        const resumen = { total: totalCatalogo, disponibles, agotados, inactivos, inconsistentes, desconocidos, bajos };
        if (!catalogo) {
            // PREPARAR ya descuenta estas reservas del stock global.
            resumen.unidades = saldo._sum.stock ?? 0;
            if (medicamentos.length) {
            const reservas = await reservasGlobales(tx, medicamentos.map(med => med.id));
                for (const med of medicamentos) med.reservado = reservas.get(String(med.id)) ?? 0;
            }
        }
        return { medicamentos, total, resumen };
    }, { isolationLevel: 'RepeatableRead' });
}
async function reservasGlobales(tx, ids) {
    const rows = await tx.$queryRawUnsafe(`SELECT item.key AS medicamento_id, sum(item.value::bigint) AS reservado
        FROM dispensaciones_etapas etapa
        CROSS JOIN LATERAL jsonb_each_text(etapa.preparadas) AS item
        WHERE etapa.estado IN ('PREPARADA', 'EN_REPARTO')
          AND item.key IN (SELECT jsonb_array_elements_text($1::jsonb))
          AND NOT EXISTS (SELECT 1 FROM farmacia_stock_eventos evento WHERE evento.solicitud_id = etapa.solicitud_id)
        GROUP BY item.key`, JSON.stringify(ids));
    return new Map(rows.map(row => [row.medicamento_id, Number(row.reservado)]));
}
async function detalle(id,catalogo=false){
    return prisma.medicamento.findUnique({
        where: { id },
        select: catalogo ? { ...detailSelect, unidades_por_caja: true } : detailSelect
    });
}
async function exportar(options) {
    return prisma.medicamento.findMany({where:whereFor(options),take:50001,orderBy:[{nombre:'asc'},{id:'asc'}],select:baseSelect});
}
module.exports = { listar, detalle, exportar };
