const states = {
    PENDIENTE: ['Solicitud recibida', 0], DOCUMENTADA: ['Pendiente de validación', 0],
    APROBADA: ['Pedido aceptado', 1], AUTORIZADA: ['Pedido aceptado', 1],
    ASIGNADA: ['Pedido aceptado', 1], PREPARANDO: ['En preparación', 2],
    PREPARADA: ['En preparación', 2], LISTA: ['Listo para entrega', 2],
    EN_REPARTO: ['En ruta', 3], ENTREGADA: ['Entregado', 4],
    PARCIAL: ['Entrega parcial'], RECHAZADA: ['Rechazado'],
    CANCELADA: ['Cancelado']
};
const closed = new Set(['ENTREGADA', 'RECHAZADA', 'CANCELADA']);
export const pedidoEstado = order => order.estado_dispensacion || order.estado;
export const pedidoActivo = order => !closed.has(pedidoEstado(order));
export const pedidoEtiqueta = order => states[pedidoEstado(order)]?.[0] || pedidoEstado(order) || 'Estado no disponible';
export const constanciaUrl = (order, source) => order.tipo_entrega === 'DOMICILIO' && Number.isSafeInteger(order.id)
    ? '/pages/constancia-entrega.html?solicitud=' + order.id + (source === 'historial' ? '&desde=historial' : '') : null;

export function progress(order) {
    const current = states[pedidoEstado(order)]?.[1];
    if (current === undefined) return null;
    const list = document.createElement('ol');
    list.className = 'patient-stage';
    list.setAttribute('aria-label', 'Etapas del pedido');
    const stages = [
        ['Solicitud recibida', 'file-medical'], ['Pedido aceptado', 'check'],
        ['En preparación', 'box'], ['En ruta', 'truck'], ['Entregado', 'circle-check']
    ];
    stages.forEach(([label, icon], index) => {
        if (index === 3 && order.tipo_entrega === 'RECOGER' && current !== 3) return;
        const step = document.createElement('li');
        const symbol = document.createElement('i');
        symbol.className = 'fa-solid fa-' + icon;
        symbol.setAttribute('aria-hidden', 'true');
        step.toggleAttribute('data-reached', index <= current);
        if (index === current) step.setAttribute('aria-current', 'step');
        if (index < current) step.setAttribute('aria-label', label + ' · Completada');
        step.append(symbol, label);
        list.append(step);
    });
    return list;
}

export function localDate(value) {
    const stamp = new Date(value);
    if (!value || !Number.isFinite(stamp.getTime())) return '';
    return new Intl.DateTimeFormat('sv-SE', {timeZone: 'America/Bogota'}).format(stamp);
}

export function patientDate(value) {
    return localDate(value) ? new Intl.DateTimeFormat('es-CO', {
        dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Bogota'
    }).format(new Date(value)) : '';
}
