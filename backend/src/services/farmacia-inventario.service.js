const { createHash } = require('node:crypto');
const { fallo } = require('../config/farmacia-operacion');
const { listado } = require('../validators/farmacia-existencias.validator');
const stock = require('../config/farmacia-stock');
const solicitudes = require('../config/farmacia-solicitudes');
const { presentar } = require('./farmacia-existencias.service');
const { generarInventario } = require('./farmacia-excel.service');

const indicadores = {
    medicamentosDisponibles: 'Medicamentos disponibles',
    unidadesDisponibles: 'Unidades disponibles',
    agotados: 'Medicamentos agotados',
    stockBajo: 'Medicamentos con stock bajo',
    unidadesEnviadas: 'Unidades de medicamentos enviadas',
    unidadesEntregadas: 'Unidades de medicamentos entregadas',
    solicitudesRecibidas: 'Solicitudes recibidas',
    solicitudesPendientes: 'Solicitudes pendientes',
    solicitudesAtendidas: 'Solicitudes atendidas (aprobadas)',
    solicitudesPreparacion: 'Solicitudes en preparación',
    solicitudesEnCamino: 'Solicitudes en camino',
    solicitudesEntregadas: 'Solicitudes entregadas',
    solicitudesCanceladas: 'Solicitudes rechazadas o canceladas'
};

const estadoSolicitud = {
    PENDIENTE: 'Pendiente', APROBADA: 'Aprobada', PREPARANDO: 'En preparación', LISTA: 'Lista',
    PARCIAL: 'Entrega parcial', EN_CAMINO: 'En camino', ENTREGADA: 'Entregada',
    RECHAZADA: 'Rechazada', CANCELADA: 'Cancelada'
};

function calcular(datos, { etapas }) {
    const movimientos = new Map(datos.movimientos.map(m => [m.medicamento_id, m]));
    const activos = new Set(datos.medicamentos.map(m => m.id));
    const medicamentos = datos.medicamentos.map(raw => {
        const m = presentar(raw);
        const stockBajo = m.stock > 0 && m.stock <= m.stock_minimo;
        const grupo = !Number.isInteger(m.stock) ? 'desconocidos' : m.stock < 0 ? 'inconsistentes'
            : m.stock === 0 ? 'agotados' : stockBajo ? 'bajos' : 'disponibles';
        return { ...m, stockBajo, grupo,
            estadoInventario: { bajos: 'Stock bajo', disponibles: 'Disponible', agotados: 'Agotado',
                inconsistentes: 'Inconsistencia', desconocidos: 'Estado desconocido' }[grupo],
            enviados: etapas ? Number(movimientos.get(m.id)?.enviados ?? 0) : null, entregados: Number(movimientos.get(m.id)?.entregados ?? 0) };
    });
    for (const { medicamento_id: id, enviados, entregados, ...med } of datos.movimientos) {
        if (activos.has(id)) continue;
        medicamentos.push({ ...med, id, stock: null, reservado: null, grupo: 'sinExistencias',
            estadoInventario: 'Sin existencias registradas', enviados: etapas ? Number(enviados) : null, entregados: Number(entregados) });
    }
    const contar = grupo => medicamentos.filter(m => m.grupo === grupo).length;
    const suma = columna => medicamentos.reduce((n, m) => n + (m[columna] ?? 0), 0);
    const pedidos = datos.pedidos;
    const estados = new Map();
    for (const p of pedidos ?? []) estados.set(p.estado, (estados.get(p.estado) ?? 0) + 1);
    const contarPedidos = (...keys) => pedidos ? keys.reduce((n, key) => n + (estados.get(key) ?? 0), 0) : null;
    const resumen = {
        medicamentosDisponibles: contar('disponibles') + contar('bajos'),
        unidadesDisponibles: medicamentos.reduce((n, m) => n + Math.max(0, m.stock ?? 0), 0),
        agotados: contar('agotados'), stockBajo: contar('bajos'),
        unidadesEnviadas: etapas ? suma('enviados') : null, unidadesEntregadas: suma('entregados'),
        solicitudesRecibidas: pedidos?.length ?? null,
        solicitudesPendientes: contarPedidos('PENDIENTE'), solicitudesAtendidas: contarPedidos('APROBADA'),
        solicitudesPreparacion: contarPedidos('PREPARANDO', 'LISTA', 'PARCIAL'),
        solicitudesEnCamino: etapas ? contarPedidos('EN_CAMINO') : null, solicitudesEntregadas: contarPedidos('ENTREGADA'),
        solicitudesCanceladas: contarPedidos('RECHAZADA', 'CANCELADA')
    };
    const alcance = { tipo: 'CATALOGO_GLOBAL', titularidadVerificada: false,
        movimientosHabilitados: false, umbralOrientativo: 'STOCK_MINIMO',
        descripcion: 'Stock del catálogo de medicamentos que utiliza Farmacia' };
    const snapshot = { farmacia: datos.farmacia, medicamentos, pedidos, resumen, alcance };
    const version = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
    return { ...snapshot, version, inconsistentes: contar('inconsistentes'), desconocidos: contar('desconocidos') };
}

function createInventoryService(leer = require('../repositories/farmacia-inventario.repository').createInventoryRepository()) {
    async function consultar(id) {
        const opciones = { propio: stock.habilitado(), solicitudes: solicitudes.habilitadas(),
            etapas: process.env.DISPENSACION_ETAPAS_ENABLED === 'true' };
        return calcular(await leer(id, opciones), opciones);
    }
    return {
        async listar(id, query) {
            const o = listado(query);
            const { farmacia, medicamentos, resumen, alcance, version, inconsistentes, desconocidos } = await consultar(id);
            const buscar = o.buscar.toLowerCase();
            const filtrados = medicamentos.filter(m => (o.disponibilidad === 'todas' || m.grupo === o.disponibilidad
                || (o.disponibilidad === 'disponibles' && m.grupo === 'bajos')
                || (o.disponibilidad === 'inactivos' && m.estado === 'INACTIVO'))
                && (o.formula === 'todas' || m.requiere_formula === ({ requiere: true, 'no-requiere': false, desconocido: null })[o.formula])
                && (!buscar || [m.nombre, m.codigo_fuente, m.presentacion, m.descripcion, m.nombre_generico,
                    m.principio_activo, m.registro_sanitario, m.cum].some(v => v?.toLowerCase().includes(buscar))));
            return { farmacia, alcance, resumen, version, inconsistentes, desconocidos,
                medicamentos: filtrados.slice(o.skip, o.skip + o.take),
                paginacion: { pagina: o.pagina, tamano: o.take, total: filtrados.length, paginas: Math.ceil(filtrados.length / o.take) } };
        },
        async exportar(id, { version, ...query }) {
            listado(query);
            const snapshot = await consultar(id);
            if (version !== undefined && version !== snapshot.version) {
                throw fallo(409, 'INVENTARIO_ACTUALIZADO', 'El inventario cambió. Actualiza los datos antes de descargar el Excel.');
            }
            return generarInventario(snapshot, indicadores, estadoSolicitud);
        }
    };
}

module.exports = { createInventoryService };
