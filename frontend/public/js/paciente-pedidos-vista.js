import { pacienteAutorizado } from './paciente-panel.js';
import { apiFetch } from './api.js';
import { constanciaUrl, localDate, patientDate, pedidoActivo, pedidoEstado, pedidoEtiqueta, progress } from './paciente-pedidos.js';

if (pacienteAutorizado()) {
    const history = document.body.dataset.patientPage === 'historial';
    const list = document.getElementById('tablaPedidos');
    const status = document.getElementById('estadoSeguimiento');
    const filters = ['buscarHistorial', 'estadoHistorial', 'fechaHistorial', 'ordenHistorial']
        .map(id => document.getElementById(id));
    const requested = Number(new URLSearchParams(location.search).get('pedido') || /^#pedido-(\d+)$/.exec(location.hash)?.[1]);
    let orders = [];
    let busy = false;
    let rendered = false;

    function node(tag, text, cls) {
        const element = document.createElement(tag);
        element.textContent = text;
        if (cls) element.className = cls;
        return element;
    }

    function link(label, url) {
        const element = node('a', label, 'ad-button');
        element.href = url;
        return element;
    }

    function card(order) {
        const article = node('article', '', 'ad-card patient-record');
        article.id = 'pedido-' + order.id;
        const heading = node('header', '', 'patient-record-heading');
        const badge = node('p', pedidoEtiqueta(order), 'patient-status');
        badge.dataset.status = pedidoEstado(order);
        heading.append(node('h2', 'Pedido #' + order.id), badge);
        article.append(heading);
        const date = patientDate(order.fecha);
        if (date) article.append(node('p', 'Solicitud · ' + date, 'patient-record-meta'));
        const delivery = { DOMICILIO: 'A domicilio', RECOGER: 'Recogida en farmacia' }[order.tipo_entrega];
        if (delivery) article.append(node('p', delivery, 'patient-record-meta'));
        const stages = history ? null : progress(order);
        if (stages) article.append(stages);

        const details = node('details', '');
        details.append(node('summary', 'Consultar detalles'));
        const detailStatus = node('div', '');
        detailStatus.setAttribute('role', 'status');
        details.append(detailStatus);
        let loading = false;
        let loaded = false;
        details.addEventListener('toggle', async () => {
            if (!details.open || loading || loaded) return;
            loading = true;
            detailStatus.textContent = 'Consultando detalles…';
            try {
                const [detail, dispensing] = await Promise.all([
                    apiFetch('/api/pedidos/' + order.id),
                    order.estado_dispensacion
                        ? apiFetch('/api/dispensacion/solicitudes/' + order.id).catch(() => null)
                        : null
                ]);
                const {pedido} = detail;
                if (!Array.isArray(pedido) || !pedido.length) throw new Error('El detalle del pedido no está disponible.');
                const info = pedido[0];
                const medicines = pedido.filter(item => item.medicamento_id != null);
                const stage = dispensing?.datos;
                detailStatus.replaceChildren();
                if (Number.isSafeInteger(stage?.farmacia_id)) {
                    detailStatus.append(node('p', 'Farmacia asignada · #' + stage.farmacia_id));
                }
                if (patientDate(stage?.vence_at)) {
                    detailStatus.append(node('p', 'Vigencia de la autorización · ' + patientDate(stage.vence_at)));
                }
                if (info.observaciones) detailStatus.append(node('p', 'Observaciones · ' + info.observaciones));
                if (info.direccion && order.tipo_entrega === 'DOMICILIO') detailStatus.append(node('p', 'Dirección · ' + info.direccion));
                if (medicines.length) {
                    const items = node('ul', '');
                    for (const item of medicines) items.append(node('li', (item.nombre || 'Medicamento #' + item.medicamento_id) + ' × ' + item.cantidad));
                    detailStatus.append(node('strong', 'Medicamentos asociados'), items);
                } else detailStatus.append(node('p', 'Todavía no hay medicamentos registrados en el detalle.'));
                const authorized = Object.entries(stage?.autorizadas || {}).filter(([id, quantity]) =>
                    /^[1-9]\d*$/.test(id) && Number.isSafeInteger(quantity) && quantity > 0);
                if (authorized.length) {
                    const items = node('ul', '');
                    for (const [id, quantity] of authorized) {
                        const name = medicines.find(item => String(item.medicamento_id) === id)?.nombre;
                        items.append(node('li', (name || 'Medicamento #' + id) + ' × ' + quantity));
                    }
                    detailStatus.append(node('strong', 'Cantidades autorizadas'), items);
                }
                loaded = true;
            } catch (error) {
                detailStatus.textContent = error.message;
            } finally { loading = false; }
        });
        article.append(details);

        const actions = node('div', '', 'ad-actions');
        if (history && pedidoActivo(order)) actions.append(link('Ver seguimiento', 'seguimiento.html?pedido=' + order.id + '#pedido-' + order.id));
        const receipt = constanciaUrl(order, history ? 'historial' : 'seguimiento');
        if (receipt) actions.append(link('Constancia y documentos', receipt));
        if (actions.childElementCount) article.append(actions);
        return article;
    }

    function render() {
        if (history) {
            const [, select] = filters;
            const previous = select.value;
            const labels = [...new Set(orders.map(pedidoEtiqueta))].sort((a, b) => a.localeCompare(b, 'es'));
            select.replaceChildren(new Option('Todos', ''), ...labels.map(label => new Option(label)));
            select.value = labels.includes(previous) ? previous : '';
        }
        const visible = orders.filter(order => {
            if (!history) return pedidoActivo(order) || order.id === requested;
            const [search, state, date] = filters;
            return String(order.id).includes(search.value.trim().replace(/^#/, ''))
                && (!state.value || pedidoEtiqueta(order) === state.value)
                && (!date.value || localDate(order.fecha) === date.value);
        });
        visible.sort((a, b) => {
            const sign = filters[3]?.value === 'asc' ? 1 : -1;
            return sign * ((new Date(a.fecha) - new Date(b.fecha)) || a.id - b.id);
        });
        const open = new Set([...list.querySelectorAll('article:has(details[open])')].map(element => element.id));
        list.replaceChildren(...visible.map(card));
        for (const id of open) {
            const details = document.getElementById(id)?.querySelector('details');
            if (details) details.open = true;
        }
        status.textContent = visible.length ? '' : history ? 'No se encontraron pedidos.' : 'No tienes pedidos activos para seguir.';
        status.dataset.state = visible.length ? '' : 'empty';
        const description = document.querySelector('.patient-empty-description');
        if (description) description.hidden = Boolean(visible.length);
        if (!rendered && requested) document.getElementById('pedido-' + requested)?.scrollIntoView();
        rendered = true;
    }

    async function load(background = false) {
        if (busy || !pacienteAutorizado()) return;
        busy = true;
        try {
            const {pedidos} = await apiFetch('/api/pedidos');
            if (!Array.isArray(pedidos)) throw new Error('El servidor no devolvió los pedidos.');
            const next = [...new Map(pedidos.map(order => [order.id, order])).values()];
            if (!background || JSON.stringify(next) !== JSON.stringify(orders)) {
                orders = next;
                if (!background || !list.contains(document.activeElement)) render();
            }
        } catch (error) {
            status.dataset.state = 'error';
            const description = document.querySelector('.patient-empty-description');
            if (description) description.hidden = true;
            status.textContent = error.message;
        } finally { busy = false; }
    }
    if (history) {
        for (const input of filters) input.addEventListener('input', render);
        document.getElementById('recargarHistorial').addEventListener('click', () => load());
    }
    void load();
    if (!history) {
        window.setInterval(() => { if (!document.hidden && !list.contains(document.activeElement)) void load(true); }, 15000);
        document.addEventListener('visibilitychange', () => { if (!document.hidden && !list.contains(document.activeElement)) void load(true); });
    }
}
