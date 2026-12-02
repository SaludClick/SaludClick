import { apiFetch } from './api.js';
import { checkAuthGuard } from './auth.js';
import { descargarProtegido } from './farmacia-descargas.js';
import { estadoSolicitudFormula } from './pedido-temporal.js';

const section = document.getElementById('historialEntregas');
const date = new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Bogota' });

function node(tag, text = '') {
    const element = document.createElement(tag);
    element.textContent = text;
    return element;
}

function documentActions(label, name, path, allowDownload = true, verb = 'Ver') {
    const item = node('div');
    item.append(node('p', name ? label + ' · ' + name : label + ' no disponible.'));
    if (!name) return item;
    const status = node('p');
    status.setAttribute('role', 'status');
    for (const preview of allowDownload ? [true, false] : [true]) {
        const button = node('button', preview ? verb + ' ' + label.toLowerCase() : 'Descargar ' + label.toLowerCase());
        button.type = 'button';
        button.addEventListener('click', async () => {
            button.disabled = true;
            status.textContent = '';
            try { await descargarProtegido(preview ? path : path + (path.includes('?') ? '&' : '?') + 'descarga=1', name, { mostrar: preview }); }
            catch (error) { status.textContent = error.message; }
            finally { button.disabled = false; }
        });
        item.append(button);
    }
    item.append(status);
    return item;
}

function deliveryCard(delivery, opened) {
    const details = node('details');
    details.dataset.entrega = delivery.clave;
    details.open = opened.has(delivery.clave);
    if(delivery.sin_pedido){
        const when=date.format(new Date(delivery.fecha));
        details.append(node('summary','Evidencia sin pedido asociado · '+when),
            node('p','Domiciliario: '+(delivery.domiciliario||'Sin domiciliario registrado')),
            node('p','Estado: Evidencia recibida sin pedido asociado.'));
        const documents=node('div');documents.className='delivery-documents';
        documents.append(node('h3','Evidencia recibida'),documentActions(
            'Evidencia sin pedido asociado',delivery.nombre,
            '/api/dispensacion/evidencias-sin-pedido/'+encodeURIComponent(delivery.id), true, 'Visualizar'));
        details.append(documents);
        return details;
    }
    const patient = delivery.nombre + ' ' + delivery.apellido;
    const when = date.format(new Date(delivery.fecha));
    details.append(
        node('summary', 'Pedido #' + delivery.solicitud_id + ' · ' + patient + ' · ' + when),
        node('p', 'Documento: ' + ([delivery.tipo_documento, delivery.cedula].filter(Boolean).join(' ') || 'Sin registrar')),
        node('p', 'Fecha y hora de entrega: ' + when),
        node('p', 'Domiciliario: ' + (delivery.domiciliario || 'Sin domiciliario registrado')),
        node('p', delivery.estado === 'ENTREGADA' ? 'Pedido entregado' : 'Estado del pedido: ' + estadoSolicitudFormula(delivery.estado)),
        node('h3', 'Medicamentos entregados')
    );
    const medicines = node('ul');
    for (const item of delivery.medicamentos || []) medicines.append(node('li', item.nombre + ' × ' + item.cantidad));
    details.append(medicines.childElementCount ? medicines : node('p', 'Sin detalle de medicamentos registrado.'));

    const documents = node('div');
    documents.className = 'delivery-documents';
    documents.append(node('h3', 'Documentos de la entrega'));
    const path = '/api/dispensacion/solicitudes/' + delivery.solicitud_id + '/documentos?entrega=' + encodeURIComponent(delivery.clave);
    if (!delivery.formulas?.length) documents.append(documentActions('Fórmula médica'));
    for (const formula of delivery.formulas || []) {
        documents.append(documentActions('Fórmula médica', formula.nombre, path + '&tipo=formula&formula=' + encodeURIComponent(formula.id), formula.descarga));
    }
    documents.append(documentActions('Autorización IPS', delivery.autorizacion_nombre, path + '&tipo=autorizacion'));
    if (delivery.comprobante) {
        const proofPath = '/api/dispensacion/solicitudes/' + delivery.solicitud_id +
            '/adjuntos/' + encodeURIComponent(delivery.comprobante.id) + '?tipo=comprobante';
        documents.append(documentActions('Comprobante de entrega', delivery.comprobante.nombre, proofPath));
    } else documents.append(documentActions('Comprobante de entrega'));
    details.append(documents);
    return details;
}

if (section && checkAuthGuard()) {
    const form = section.querySelector('form');
    const previous = section.querySelector('[data-entregas-anterior]');
    const next = section.querySelector('[data-entregas-siguiente]');
    const total = section.querySelector('[data-entregas-total]');
    const notice = section.querySelector('[data-entregas-estado]');
    const index = section.querySelector('[data-entregas-pagina]');
    const list = section.querySelector('[data-entregas-lista]');
    let page = 1, pages = 1, filters = new URLSearchParams(), sequence = 0, rendering = '', loading = false;

    async function load(silent = false) {
        if (silent && (document.hidden || loading)) return;
        const request = ++sequence;
        loading = true;
        if (!silent) notice.textContent = 'Consultando entregas…';
        const params = new URLSearchParams(filters);
        params.set('pagina', String(page));
        try {
            const [{datos},{datos:evidence}] = await Promise.all([
                apiFetch('/api/dispensacion/entregas?' + params),
                apiFetch('/api/dispensacion/evidencias-sin-pedido?' + params)
            ]);
            if (request !== sequence) return;
            pages = Math.max(1, Math.ceil(datos.coincidencias / 10), Math.ceil((evidence.total||0) / 10));
            if (page > pages) { page = pages; return load(); }
            total.textContent = 'Total de entregas realizadas: ' + datos.total +
                (datos.coincidencias === datos.total ? '' : ' · Coincidencias: ' + datos.coincidencias)+
                (evidence.total ? ' · Evidencias sin pedido asociado: '+evidence.total : '');
            index.textContent = 'Página ' + page + ' de ' + pages;
            previous.disabled = page === 1;
            next.disabled = page === pages;
            notice.textContent = datos.entregas.length||evidence.evidencias.length ? '' : 'No se encontraron entregas.';
            const records=[...datos.entregas,...evidence.evidencias].sort((a,b)=>new Date(b.fecha)-new Date(a.fecha));
            const snapshot = JSON.stringify(records);
            if (rendering !== snapshot) {
                rendering = snapshot;
                const opened = new Set([...list.querySelectorAll('details[open]')].map(item => item.dataset.entrega));
                list.replaceChildren(...records.map(delivery => deliveryCard(delivery, opened)));
            }
        } catch (error) {
            if (request === sequence && (!silent || [401, 403, 404].includes(error.status))) {
                list.replaceChildren();
                rendering = '';
                total.textContent = index.textContent = '';
                previous.disabled = next.disabled = true;
                notice.textContent = error.message;
            }
        } finally { if (request === sequence) loading = false; }
    }
    form.addEventListener('submit', event => {
        event.preventDefault();
        filters = new URLSearchParams(new FormData(form));
        page = 1;
        void load();
    });
    previous.addEventListener('click', () => { if (page > 1) { page--; void load(); } });
    next.addEventListener('click', () => { if (page < pages) { page++; void load(); } });
    document.addEventListener('visibilitychange', () => void load(true));
    window.setInterval(() => void load(true), 15000);
    void load();
}
