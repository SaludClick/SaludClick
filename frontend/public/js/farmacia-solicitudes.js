import { apiFetch } from './api.js';
import {accionesComprobante,descargarProtegido} from './farmacia-descargas.js';
import {estadoSolicitudFormula} from './pedido-temporal.js';

const labels = { PENDIENTE: 'Pendiente', APROBADA: 'Confirmada', PREPARANDO: 'En preparación', LISTA: 'Lista para entrega', ENTREGADA: 'Entregada', CANCELADA: 'Cancelada' };
const actions = { PREPARANDO: 'Iniciar preparación', LISTA: 'Marcar lista', ENTREGADA: 'Confirmar entrega' };
const blockedActions = { APROBADA: 'Iniciar preparación', PREPARANDO: 'Marcar lista', LISTA: 'Confirmar entrega' };
const authorizationStatus = order => {
    if (order.autorizacion_aceptada) return 'Autorización aceptada';
    if (order.autorizacion_vencida) return 'Autorización IPS vencida';
    if (order.estado_dispensacion === 'DOCUMENTADA') return 'Pendiente de aceptación en Farmacia';
    if (order.autorizacion_vinculada_a) return `Autorización vinculada a #${order.autorizacion_vinculada_a}`;
    return 'Pendiente de autorización IPS';
};
const statusLabel = order => {
    if (order.autorizacion_vinculada_a) return `Autorización vinculada a #${order.autorizacion_vinculada_a}`;
    if (order.estado_dispensacion === 'AUTORIZADA' && order.autorizacion_aceptada)
        return 'Autorización aceptada';
    return order.solo_formula || order.estado_dispensacion
        ? estadoSolicitudFormula(order.estado_dispensacion)
        : labels[order.estado];
};
const nombrePaciente = usuario => [usuario?.nombre, usuario?.apellido].filter(Boolean).join(' ').trim() || 'Nombre no disponible';
const documentoPaciente = usuario => [usuario?.tipo_documento, usuario?.cedula].filter(Boolean).join(' ') || 'Documento no disponible';
const reasons = {
    VALIDACION_FARMACEUTICA_PENDIENTE: 'Requiere validación farmacéutica autorizada; la operación permanece bloqueada.',
    SIN_MEDICAMENTOS: 'La solicitud no tiene medicamentos.',
    MEDICAMENTO_NO_DISPONIBLE: 'Un medicamento no está disponible en el catálogo. Se requiere revisión antes de preparar la solicitud.',
    CANTIDADES_INVALIDAS: 'Las cantidades requieren revisión antes de continuar.',
    STOCK_PROPIO_NO_ACREDITADO: 'Activa y acredita las existencias propias de la farmacia.',
    FORMULA_NO_DISPONIBLE: 'La fórmula médica debe estar disponible.'
};

export function initFarmaciaSolicitudes({ root = document, request = apiFetch, initialContext = {}, onContextChange = () => {} } = {}) {
    const get = id => root.getElementById(id);
    const target = get('farmaciaOrders'), status = get('farmaciaOrdersStatus');
    const detail = get('farmaciaSolicitudDetalle'), content = get('farmaciaSolicitudDetalleContent');
    const confirm = get('farmaciaSolicitudConfirmacion');
    const formulaViewer = get('farmaciaFormulaViewer');
    const formulaFrame = get('farmaciaFormulaFrame');
    const authorizationFrame = get('farmaciaAuthorizationFrame');
    const viewerUrls = new Map();
    let page = initialContext.page || 1, pages = 0, sequence = 0, detailSequence = 0, busy = false, stale = true, writing = false, selected = null, detailId = null;
    const previewUrls=new Map();
    const itemDrafts = new Map();
    function clearPreview() {
        for(const url of previewUrls.values())URL.revokeObjectURL(url);
        previewUrls.clear();
    }
    detail.addEventListener('close',clearPreview);
    const search = get('documentoSolicitudFarmacia');
    let documento = '';
    const operation=get('farmaciaApp')?.dataset.solicitudes==='true',keys=new Map();
    const node = (tag, text, className) => { const el = root.createElement(tag); el.textContent = text; if (className) el.className = className; return el; };
    const say = (text, error = false) => { status.textContent = text; status.setAttribute('role', error ? 'alert' : 'status'); };
    async function pendingAuthorizations(panel, before) {
        const query=before?'?antes='+encodeURIComponent(before):'';
        const {datos}=await request('/api/dispensacion/autorizaciones/pendientes'+query);
        if (!datos.filas.length && !datos.siguiente) return;
        if (!panel.childElementCount) panel.append(node('h4','Autorizaciones IPS pendientes de fórmula'),node('ul',''));
        const list=panel.querySelector('ul');
        for (const row of datos.filas) {
            if (documento && row.cedula!==documento) continue;
            const item=node('li',`${row.paciente} · ${row.tipo_documento} ${row.cedula} `);
            const button=node('button','Descargar PDF');
            button.type='button';
            button.addEventListener('click',()=>descargarProtegido(
                '/api/dispensacion/autorizaciones/pendientes/'+encodeURIComponent(row.id),row.nombre)
                .catch(error=>say(error.message,true)));
            item.append(button);
            list.append(item);
        }
        if (datos.siguiente) {
            const more=node('button','Más autorizaciones');
            more.type='button';
            more.addEventListener('click',async()=>{
                more.disabled=true;
                try { await pendingAuthorizations(panel,datos.siguiente); more.remove(); }
                catch (error) { say(error.message,true); more.disabled=false; }
            });
            panel.append(more);
        }
    }
    function appendFormulas(container, order, heading = true, authorization = false) {
        if (heading) container.append(node('h4', authorization?'Autorización IPS':'Fórmula médica'));
        const documents=authorization?(order.autorizacion_nombre?[{nombre:order.autorizacion_nombre,tipo_mime:'application/pdf',permite_descarga:true}]:[]):order.formulas;
        if (!documents?.length) {
            if(authorization){container.append(node('p','Autorización IPS pendiente.'));return;}
            container.append(node('p', 'Fórmula no disponible'));
            if (order.motivoFormula) container.append(node('p', order.motivoFormula));
            return;
        }
        for (const formula of documents) {
            const group = node('div', '', 'farmacia-formula-actions');
            const feedback = node('p', '');
            feedback.setAttribute('role', 'status');
            group.append(node('p', formula.nombre));
            const path = authorization?`/api/dispensacion/solicitudes/${order.id}/documentos?tipo=autorizacion`:`/api/farmacia/pedidos/${order.id}/formulas/${formula.id}`;
            const addButton = (label, descargar) => {
                const button = node('button', label);
                button.type = 'button';
                button.addEventListener('click', async () => {
                    button.disabled = true;
                    feedback.textContent = '';
                    try {
                        if(heading&&order.solo_formula&&!descargar&&formula.tipo_mime==='application/pdf'){
                            const blob=await request(path,{},'blob');
                            if(!group.isConnected||!detail.open)return;
                            if(blob.type!=='application/pdf'||!blob.size)throw new Error('El archivo recibido no es un PDF válido.');
                            group.querySelector('iframe')?.remove();
                            if(previewUrls.has(group))URL.revokeObjectURL(previewUrls.get(group));
                            const previewUrl=URL.createObjectURL(blob);
                            previewUrls.set(group,previewUrl);
                            const viewer=node('iframe','');
                            viewer.title=authorization?'Vista previa de la autorización IPS':'Vista previa de la fórmula médica';
                            viewer.width='100%'; viewer.height='380'; viewer.src=previewUrl;
                            group.append(viewer);
                        }else await descargarProtegido(descargar ? path + (authorization?'&':'?')+'descarga=1' : path, formula.nombre, { mostrar: !descargar });
                    } catch (error) {
                        feedback.textContent = error.message;
                    } finally {
                        button.disabled = busy || stale || writing;
                    }
                });
                group.append(button);
            };
            addButton(authorization?'Ver autorización':'Ver fórmula médica', false);
            if (formula.permite_descarga) addButton(authorization ? 'Descargar autorización' : 'Descargar fórmula médica', true);
            group.append(feedback);
            container.append(group);
            if (authorization) return group;
        }
    }
    get('farmaciaFormulaCerrar').addEventListener('click', () => formulaViewer.close());
    function clearViewer() {
        for (const [frame, url] of viewerUrls) {
            frame.removeAttribute('src');
            URL.revokeObjectURL(url);
        }
        viewerUrls.clear();
    }
    formulaViewer.addEventListener('close', clearViewer);

    function showDocuments(title, documents) {
        clearViewer();
        get('farmaciaFormulaViewerTitle').textContent = title;
        formulaFrame.hidden = false;
        authorizationFrame.hidden = documents.length === 1;
        for (const [{ blob, label }, frame] of documents.map((document, index) =>
            [document, index ? authorizationFrame : formulaFrame])) {
            const url = URL.createObjectURL(blob);
            viewerUrls.set(frame, url);
            frame.title = label;
            frame.src = url;
        }
        if (!formulaViewer.open) formulaViewer.showModal();
    }

    async function fetchDocument(document, download = false) {
        const suffix = document.authorization ? '&descarga=1' : '?descarga=1';
        const blob = await request(document.path + (download ? suffix : ''), {}, 'blob');
        const supported = document.authorization ? ['application/pdf'] : ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
        if (!blob.size || !supported.includes(blob.type)) {
            throw Object.assign(new Error('Documento no disponible'), { status: 404 });
        }
        return blob;
    }

    function appendFormulaCards(container, order) {
        const formulas = (order.formulas || []).map(formula => ({
            ...formula, label: 'Fórmula médica', path: `/api/farmacia/pedidos/${order.id}/formulas/${formula.id}`
        }));
        const authorization = order.autorizacion_nombre && {
            nombre: order.autorizacion_nombre, tipo_mime: 'application/pdf', permite_descarga: true,
            label: 'Autorización IPS', authorization: true,
            path: `/api/dispensacion/solicitudes/${order.id}/documentos?tipo=autorizacion`
        };
        const documents = formulas.length ? [...formulas] : [{ label: 'Fórmula médica' }];
        if (authorization) documents.push(authorization);
        container.classList.add('farmacia-request-documents');
        const disableDocument = new Map();

        let formulaActionsAdded = false;
        for (const document of documents) {
            const card = node('article', '', 'farmacia-formula-card');
            card.setAttribute('aria-label', document.label);
            const heading = node('div', '', 'farmacia-formula-heading');
            const icon = node('i', '', `fa-solid ${document.tipo_mime && document.tipo_mime !== 'application/pdf' ? 'fa-file-image' : 'fa-file-pdf'}`);
            icon.setAttribute('aria-hidden', 'true');
            const names = node('div', '');
            names.append(node('small', document.label));
            if (document.nombre) names.append(node('strong', document.nombre));
            heading.append(icon, names);
            const actions = node('div', '', 'farmacia-formula-buttons');
            const view = node('button', document.authorization ? 'Ver autorización' : 'Ver fórmula');
            const download = node('button', !document.tipo_mime || document.tipo_mime === 'application/pdf' ? 'Descargar PDF' : 'Descargar fórmula');
            const feedback = node('p', '', 'farmacia-formula-status');
            feedback.setAttribute('role', 'status');
            const compare = authorization && !document.authorization && document.path
                ? node('button', 'Comparar documentos') : null;
            function markUnavailable() {
                for (const button of [view, download, compare].filter(Boolean)) {
                    button.disabled = true;
                    button.setAttribute('data-formula-disabled', '');
                }
                feedback.textContent = 'Documento no disponible';
            }
            disableDocument.set(document, markUnavailable);
            actions.append(view, download);
            if (compare) actions.append(compare);
            for (const button of actions.children) button.type = 'button';
            card.append(heading, actions, feedback);
            container.append(card);
            if (!document.path) {
                markUnavailable();
                continue;
            }
            download.toggleAttribute('data-formula-disabled', !document.permite_descarga);

            function bind(button, action) {
                button.addEventListener('click', async () => {
                    button.setAttribute('data-formula-loading', '');
                    button.disabled = true;
                    feedback.textContent = '';
                    try { await action(); }
                    catch (error) { feedback.textContent = error.message; }
                    finally {
                        button.removeAttribute('data-formula-loading');
                        controls();
                    }
                });
            }
            async function read(item, download = false) {
                try { return await fetchDocument(item, download); }
                catch (error) {
                    if (error.status === 404) {
                        disableDocument.get(item)?.();
                        if (compare) compare.setAttribute('data-formula-disabled', '');
                        throw new Error('Documento no disponible');
                    }
                    throw error;
                }
            }
            bind(view, async () => {
                const blob = await read(document);
                if (card.isConnected) showDocuments(document.nombre, [{ blob, label: document.label }]);
            });
            bind(download, async () => {
                const blob = await read(document, true);
                if (!card.isConnected) return;
                const url = URL.createObjectURL(blob);
                const link = node('a', '');
                link.href = url;
                link.download = document.nombre;
                card.append(link);
                link.click();
                link.remove();
                setTimeout(() => URL.revokeObjectURL(url), 60000);
            });
            if (compare) bind(compare, async () => {
                const [formula, pdf] = await Promise.all([read(document), read(authorization)]);
                if (card.isConnected) showDocuments('Comparar fórmula y autorización IPS', [
                    { blob: formula, label: 'Fórmula médica' }, { blob: pdf, label: 'Autorización IPS' }
                ]);
            });
            if (document.authorization) appendAcceptAuthorization(actions, order);
            else if (!formulaActionsAdded && (order.solo_formula || order.autorizacion_nombre)) {
                card.append(node('p', authorizationStatus(order), 'farmacia-formula-status'));
                if (document.path) {
                    formulaActionsAdded = true;
                    appendFormulaItems(card, order);
                    if (order.autorizacion_aceptada) appendDispatch(card, order);
                }
            }
        }
    }

    const date = value => value ? new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Bogota' }).format(new Date(value)) : 'Fecha no registrada';
    function controls() {
        get('ordersPrevious').disabled = busy || writing || page <= 1;
        get('ordersNext').disabled = busy || writing || page >= pages;
        for (const id of ['farmaciaOrdersRefresh', 'farmaciaOrdersClear', 'documentoSolicitudFarmacia']) get(id).disabled = writing;
        for (const button of target.querySelectorAll('button')) button.disabled = busy || stale || writing ||
            button.hasAttribute('data-formula-disabled') || button.hasAttribute('data-formula-loading') ||
            button.hasAttribute('data-awaiting-authorization') || button.hasAttribute('data-stock-unavailable');
        get('farmaciaSolicitudConfirmar').disabled = writing;
        get('farmaciaSolicitudCancelar').disabled = writing;
        for (const button of content.querySelectorAll('button')) button.disabled = busy || stale || writing || button.hasAttribute('data-awaiting-authorization') || button.hasAttribute('data-stock-unavailable');
    }
    function appendOperation(container, order) {
        if(order.solo_formula||order.estado_dispensacion)return;
        const { siguienteEstado: next, bloqueos } = order.operacion;
        const blockedAction = order.solo_formula && order.estado === 'PENDIENTE' ? 'Iniciar preparación' : blockedActions[order.estado];
        if (!next && bloqueos.length && blockedAction) {
            const button = node('button', blockedAction);
            button.type = 'button';
            const feedback = node('div', '', 'farmacia-order-blocked');
            feedback.setAttribute('role', 'alert');
            feedback.hidden = true;
            button.addEventListener('click', () => {
                if (busy || stale || writing) return;
                feedback.hidden = false;
                feedback.replaceChildren(...bloqueos.map(reason =>
                    node('p', reasons[reason] || 'La operación requiere revisión.')));
            });
            container.append(button, feedback);
            return;
        }
        if (actions[next]) {
            const button = node('button', actions[next]); button.type = 'button';
            button.addEventListener('click', () => {
                if (busy || stale || writing) return;
                selected = order;
                if(get('farmaciaSolicitudRecepcion')){get('farmaciaSolicitudRecepcion').value='';get('farmaciaSolicitudRecepcion').disabled=!order.version||next!=='ENTREGADA';get('farmaciaSolicitudObservaciones').value='';get('farmaciaSolicitudObservaciones').disabled=!order.version;}
                get('farmaciaSolicitudConfirmacionText').textContent = `Solicitud #${order.id}: ${statusLabel(order)} → ${statusLabel({...order,estado:next})}.`;
                if (!confirm.open) confirm.showModal();
                controls();
            });
            container.append(button);
        } else if (order.estado === 'ENTREGADA') container.append(node('p', 'Solicitud entregada. Sin transiciones disponibles.'));
    }
    async function syncConfirmedLink(order) {
        const path = `/api/farmacia/pedidos/${order.id}`;
        await request(path + '/estado', {
            method:'PATCH',body:JSON.stringify({autorizacionOrigen:order.autorizacion_origen_confirmada})
        });
        return (await request(path)).pedido;
    }

    function appendAcceptAuthorization(container, order) {
        if (!container || order.estado_dispensacion !== 'DOCUMENTADA' || order.autorizacion_vencida ||
            !['PENDIENTE','APROBADA'].includes(order.estado)) return;
        const accept = node('button', 'Aceptar'); accept.type = 'button';
        const feedback = node('p', ''); feedback.setAttribute('role', 'status');
        accept.addEventListener('click', async () => {
            if (writing || stale) return;
            writing = true; controls();
            try {
                await request(`/api/farmacia/pedidos/${order.id}/estado`, {
                    method:'PATCH',body:JSON.stringify({items:[],version:order.version,autorizacionConfirmada:true})
                });
                if (detail.open && detailId === order.id) await openDetail(order.id);
                await load();
                say('Autorización aceptada');
            } catch(error) { feedback.textContent = error.message; }
            finally { writing = false; controls(); }
        });
        container.append(accept, feedback);
    }

    function appendFormulaItems(container, order) {
        if (!['PENDIENTE','APROBADA'].includes(order.estado) ||
            order.estado_dispensacion !== 'AUTORIZADA' || !order.autorizacion_aceptada || !order.formulas?.length) return;
        const editor = node('form', '');
        editor.dataset.formulaEditor = '';
        const lookup = node('input', ''); lookup.type = 'search'; lookup.maxLength = 150; lookup.setAttribute('aria-label', 'Buscar en el catálogo de medicamentos');
        const find = node('button', 'Buscar'); find.type = 'submit'; find.formNoValidate = true;
        const results = node('div', '');
        const list = node('ul', '');
        const feedback = node('p', ''); feedback.setAttribute('role', 'status');
        const save = node('button', 'Enviar pedido'); save.type = 'button';
        const { courier, address, loadCouriers } = courierFields(editor, order, feedback, updateSend);
        const unidadesPorFormato = item => item.formato === 'caja' ? item.unidadesPorCaja : 1;
        function updateSend() {
            save.toggleAttribute('data-awaiting-authorization', chosen.size === 0 || !courier.value
                || [...chosen.values()].some(item => !unidadesPorFormato(item)));
            controls();
        }
        const chosen = itemDrafts.get(order.id) ||
            new Map(order.detalles.map(item => [item.medicamento.id, {nombre:item.medicamento.nombre,cantidad:item.cantidad}]));
        const keepDraft = () => itemDrafts.set(order.id, chosen);
        function render() {
            for (const button of results.querySelectorAll('[data-medicamento]')) {
                const added = chosen.has(Number(button.dataset.medicamento));
                button.textContent = added ? 'Agregado' : 'Agregar';
                button.setAttribute('aria-label', `${button.textContent} ${button.dataset.nombre}`);
                button.toggleAttribute('data-stock-unavailable', added || button.dataset.disponible !== 'true');
            }
            list.replaceChildren();
            for (const [id, item] of chosen) {
                const line = node('li', '');
                const label = node('label', item.nombre + ' ');
                const quantity = node('input', ''); quantity.type = 'number'; quantity.min = '1'; quantity.value = item.cantidad;
                quantity.addEventListener('input', () => { item.cantidad = quantity.valueAsNumber; keepDraft(); });
                label.append(quantity);
                const formato = node('select', '');
                formato.setAttribute('aria-label', 'Formato de cantidad para ' + item.nombre);
                for (const [value, text] of [['unidad', 'Unidad'], ['caja', 'Caja']]) {
                    const option = node('option', text); option.value = value; formato.append(option);
                }
                formato.value = item.formato ?? 'unidad';
                const datoCaja = node('small', '');
                datoCaja.setAttribute('role', 'status');
                function mostrarFormato() {
                    const unidades = unidadesPorFormato(item);
                    quantity.disabled = !unidades;
                    quantity.max = String(Math.floor(Math.min(99, item.stockDisponible ?? 99) / (unidades || 1)));
                    datoCaja.textContent = item.formato !== 'caja' ? '' : unidades
                        ? `${unidades} unidades por caja`
                        : item.consultandoCaja ? 'Consultando unidades por caja…'
                            : item.errorCaja || 'Este medicamento no tiene unidades por caja registradas.';
                }
                formato.addEventListener('change', async () => {
                    item.formato = formato.value;
                    keepDraft();
                    if (item.formato === 'caja' && !item.unidadesPorCaja && !item.consultandoCaja) {
                        item.consultandoCaja = true;
                        item.errorCaja = '';
                        mostrarFormato();
                        updateSend();
                        try {
                            const { medicamento } = await request(`/api/farmacia/medicamentos/${id}`);
                            const unidades = medicamento?.unidades_por_caja;
                            if (Number.isSafeInteger(unidades) && unidades > 0) item.unidadesPorCaja = unidades;
                        } catch {
                            item.errorCaja = 'No se pudieron consultar las unidades por caja.';
                        } finally {
                            item.consultandoCaja = false;
                            if (chosen.get(id) === item) {
                                if (line.isConnected) { mostrarFormato(); updateSend(); }
                                else render();
                            }
                        }
                    } else { mostrarFormato(); updateSend(); }
                });
                const remove = node('button', 'Quitar'); remove.type = 'button';
                remove.addEventListener('click', () => { chosen.delete(id); keepDraft(); render(); });
                line.append(label, formato, datoCaja, remove); list.append(line);
                mostrarFormato();
            }
            updateSend();
        }
        let lookupSequence = 0, lookupTimer;
        const normalize = value => String(value ?? '').toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        const addResults = medicamentos => {
            results.replaceChildren();
            if (!medicamentos.length) results.append(node('p', 'No hay coincidencias en el catálogo de medicamentos.'));
            for (const med of medicamentos) {
                const id = Number(med.id);
                const stockDisponible = med.estado === 'DISPONIBLE' ? Number(med.stock) || 0 : 0;
                if (chosen.has(id)) chosen.get(id).stockDisponible = stockDisponible;
                const row = node('div', '');
                row.append(node('span', [med.nombre, med.presentacion, stockDisponible > 0 ? `${stockDisponible} disponibles` : 'Sin existencias'].filter(Boolean).join(' · ') + ' '));
                const add = node('button', 'Agregar'); add.type = 'button';
                add.dataset.medicamento = String(id);
                add.dataset.disponible = String(stockDisponible > 0);
                add.dataset.nombre = med.nombre;
                add.addEventListener('click', () => {
                    if (stockDisponible < 1 || chosen.has(id)) return;
                    if (chosen.size >= 50) {
                        feedback.textContent = 'El pedido admite hasta 50 medicamentos.';
                        return;
                    }
                    chosen.set(id, {nombre:med.nombre,cantidad:1,stockDisponible});
                    keepDraft();
                    render();
                });
                row.append(add);
                results.append(row);
            }
            render();
        };
        async function searchInventory() {
            const sequence = ++lookupSequence;
            const term = lookup.value.trim();
            results.replaceChildren(); feedback.textContent = '';
            if (!term) { find.disabled = false; return; }
            find.disabled = true;
            let matches=[];
            try {
                const catalogQuery = new URLSearchParams({buscar:term,tamano:'50'});
                const firstPage = await request('/api/farmacia/medicamentos?' + catalogQuery);
                const matchesTerm = med => normalize([med.nombre,med.nombre_generico,med.principio_activo,med.presentacion,med.registro_sanitario,med.codigo_fuente].join(' ')).includes(normalize(term));
                matches = firstPage.medicamentos || [];
                for (let page = 2; page <= (firstPage.paginacion?.paginas || 1); page += 1) {
                    if (sequence !== lookupSequence) return;
                    catalogQuery.set('pagina', String(page));
                    const next = await request('/api/farmacia/medicamentos?' + catalogQuery);
                    matches.push(...(next.medicamentos || []));
                }
                // The catalog's SQL search can distinguish accents; scan its existing pages only on a miss.
                if (!matches.length && normalize(term).length >= 3) {
                    const first = await request('/api/farmacia/medicamentos?tamano=50');
                    const pages = Math.max(1,first.paginacion?.paginas || 1);
                    const catalog = { medicamentos: [...(first.medicamentos || [])] };
                    for (let page = 2; page <= pages; page += 1) {
                        if (sequence !== lookupSequence) return;
                        const pageQuery = new URLSearchParams({tamano:'50',pagina:String(page)});
                        const next = await request('/api/farmacia/medicamentos?' + pageQuery);
                        catalog.medicamentos.push(...(next.medicamentos || []));
                    }
                    matches = catalog.medicamentos.filter(matchesTerm);
                }
            } catch(error) { if (sequence === lookupSequence) { feedback.textContent = error.message; find.disabled=false; } return; }
            if (sequence === lookupSequence) {
                addResults(matches);
                find.disabled=false;
            }
        }
        editor.addEventListener('submit', event => { event.preventDefault(); clearTimeout(lookupTimer); void searchInventory(); });
        lookup.addEventListener('input', () => { lookupSequence++; clearTimeout(lookupTimer); lookupTimer = setTimeout(() => void searchInventory(), 180); });
        save.addEventListener('click', async () => {
            if (writing || stale || !courier.reportValidity() || !address.reportValidity()) return;
            const selected = [...chosen];
            const items = selected.map(([medicamentoId,item]) => ({
                medicamentoId, cantidad: item.cantidad * unidadesPorFormato(item)
            }));
            if (!items.length || items.length > 50 || selected.some(([,item], index) =>
                !Number.isInteger(item.cantidad) || item.cantidad < 1 || !Number.isSafeInteger(items[index].cantidad)
                || items[index].cantidad > Math.min(99,item.stockDisponible??99))) {
                feedback.textContent = 'Selecciona de 1 a 50 medicamentos y registra cantidades enteras dentro de las existencias disponibles, con un máximo de 99 unidades por medicamento.'; return;
            }
            const delivery = { domiciliario_id: Number(courier.value), direccion: address.value.trim() };
            if (!delivery.direccion) { feedback.textContent = 'Registra la dirección de entrega.'; return; }
            writing = true; controls();
            try {
                await request(`/api/farmacia/pedidos/${order.id}/estado`, {
                    method:'PATCH',body:JSON.stringify({items,version:order.version,autorizacionConfirmada:true})
                });
                itemDrafts.delete(order.id);
                await sendStage(order.id, 'PREPARAR', { cantidades: Object.fromEntries(items.map(item => [item.medicamentoId, item.cantidad])) });
                await sendStage(order.id, 'ASIGNAR_VISITA', delivery);
                if (detail.open && detailId === order.id) await openDetail(order.id);
                await load();
                say('Pedido enviado al domiciliario.');
            } catch (error) {
                const current = await request(`/api/farmacia/pedidos/${order.id}`).catch(() => null);
                if (current?.pedido.estado_dispensacion && current.pedido.estado_dispensacion !== order.estado_dispensacion) {
                    if (detail.open && detailId === order.id) {
                        await openDetail(order.id, current.pedido);
                        const message = node('p', error.message); message.setAttribute('role', 'alert');
                        content.prepend(message);
                    } else {
                        await load();
                        say(error.message, true);
                    }
                } else feedback.textContent = error.message;
            } finally { writing = false; controls(); }
        });
        editor.prepend(node('h4','Medicamentos según la fórmula'), lookup, find, results, list);
        editor.append(save, feedback);
        container.append(editor);
        render();
        void loadCouriers();
    }
    function sendStage(id, action, body, key = crypto.randomUUID()) {
        return request(`/api/dispensacion/solicitudes/${id}/etapas/${action}`, {
            method:'POST', headers:{'Idempotency-Key':key}, body:JSON.stringify(body)
        });
    }
    function courierFields(form, order, feedback, onChange) {
        const courier=node('select',''); courier.required=true;
        courier.append(new Option('Consultando domiciliarios activos…',''));
        courier.disabled=true;
        const who=node('label','Domiciliario activo vinculado '); who.append(courier);
        form.append(who);
        const address=node('input',''); address.maxLength=255; address.value=order.direccion||order.direccion_registrada||''; address.required=true;
        if(order.autorizacion_nombre) {
            const where=node('label','Dirección de entrega '); where.append(address);
            form.append(where);
        }
        courier.addEventListener('change', onChange);
        async function loadCouriers() {
            try {
                const {datos}=await request('/api/dispensacion/farmacia/domiciliarios');
                if(!form.isConnected)return;
                const rows=datos.vinculados||[];
                courier.replaceChildren(new Option(rows.length?'Selecciona un domiciliario':'No hay domiciliarios activos vinculados',''),
                    ...rows.map(item=>new Option(`${item.nombre||'Domiciliario'} · #${item.id}`,String(item.id))));
                courier.disabled=!rows.length;
                if(datos.disponibles?.length){
                    const link=node('a','Vincular domiciliario');
                    link.href='/pages/dispensacion.html#habilitarDispensacion';
                    who.after(link);
                }
                if(!rows.length)feedback.textContent='No hay domiciliarios activos vinculados para este pedido.';
                onChange();
            } catch(error) {
                if(!form.isConnected)return;
                courier.replaceChildren(new Option('No se pudieron consultar domiciliarios',''));
                feedback.textContent=error.message;
            }
        }
        return {courier,address,loadCouriers};
    }
    function appendDispatch(container, order) {
        const state=order.estado_dispensacion;
        if(!state)return;
        if(order.autorizacion_vencida&&!['CANCELADA','RECHAZADA','ENTREGADA'].includes(state)){
            container.append(node('p','La autorización IPS está vencida.'));
            return;
        }
        if(state==='EN_REPARTO'){
            const manage=node('a','Gestionar envío');
            manage.href=`/pages/dispensacion.html?solicitud=${order.id}`;
            container.append(manage);
            return;
        }
        const prepare=['ASIGNADA','PARCIAL'].includes(state);
        if(!prepare&&(state!=='PREPARADA'||(!order.autorizacion_nombre&&order.tipo_entrega!=='DOMICILIO')))return;
        const form=node('form','');
        const feedback=node('p',''); feedback.setAttribute('role','status');
        const submit=node('button',prepare?'Preparar pedido':order.autorizacion_nombre?'Enviar pedido':'Enviar al domiciliario'); submit.type='submit';
        const delivery=prepare?null:courierFields(form,order,feedback,()=>{
            submit.toggleAttribute('data-awaiting-authorization', !delivery.courier.value);
            controls();
        });
        if(delivery)submit.setAttribute('data-awaiting-authorization','');
        let attempt;
        form.addEventListener('submit',async event=>{
            event.preventDefault();
            if(writing||stale)return;
            const action=prepare?'PREPARAR':'ASIGNAR_VISITA';
            const body=prepare?{cantidades:order.saldo_etapa}:{
                domiciliario_id:Number(delivery.courier.value),
                ...(order.autorizacion_nombre&&{direccion:delivery.address.value.trim()})
            };
            const payload=JSON.stringify(body);
            if(attempt?.body!==payload)attempt={body:payload,key:crypto.randomUUID()};
            writing=true;controls();
            try{
                await sendStage(order.id,action,body,attempt.key);
                if (detail.open && detailId === order.id) await openDetail(order.id);
                await load();
            }catch(error){feedback.textContent=error.message;}
            finally{writing=false;controls();}
        });
        form.append(submit,feedback);
        container.append(form);
        if(delivery)void delivery.loadCouriers();
    }
    const detailVersion = pedido => JSON.stringify([
        pedido.version,pedido.estado,pedido.estado_dispensacion,pedido.autorizacion_nombre
    ]);
    async function openDetail(id, prefetched) {
        clearPreview();
        detailId = id;
        const current = ++detailSequence;
        content.replaceChildren(node('p', 'Cargando detalle…')); content.setAttribute('aria-busy', 'true');
        if (!detail.open) detail.showModal();
        try {
            const { pedido } = prefetched ? {pedido:prefetched} : await request(`/api/farmacia/pedidos/${id}`);
            if (current !== detailSequence || !detail.open) return;
            detail.dataset.version = detailVersion(pedido);
            content.replaceChildren();
            content.append(node('h3', `Solicitud #${pedido.id} · ${statusLabel(pedido)}`), node('p', date(pedido.fecha)));
            content.append(node('p', `Modalidad: ${pedido.solo_formula || pedido.tipo_entrega === 'DOMICILIO' ? 'Domicilio' : 'Recoger en farmacia'}`));
            content.append(node('p', `Paciente: ${nombrePaciente(pedido.usuario)}`), node('p', documentoPaciente(pedido.usuario)));
            if(pedido.eps)content.append(node('p',`IPS: ${pedido.eps}`));
            if(pedido.observaciones)content.append(node('p',`Observaciones: ${pedido.observaciones}`));
            if(pedido.updated_at)content.append(node('p',`Última actualización: ${date(pedido.updated_at)}`));
            if (pedido.tipo_entrega === 'DOMICILIO') content.append(node('p', `Dirección de entrega: ${pedido.direccion || 'No registrada'}`));
            const table = node('table', '', 'farmacia-order-items');
            table.append(node('caption', 'Medicamentos y cantidades'));
            const head = node('thead', ''), header = node('tr', '');
            const columns = ['Medicamento', 'Descripción', 'Presentación', 'Cantidad', 'Requisito de fórmula'];
            for (const text of columns) { const th = node('th', text); th.scope = 'col'; header.append(th); }
            head.append(header); table.append(head);
            const body = node('tbody', '');
            for (const item of pedido.detalles) {
                const row = node('tr', '');
                const values = [item.medicamento.nombre, item.medicamento.descripcion || 'Sin descripción',item.medicamento.presentacion||'Sin presentación registrada', String(item.cantidad), item.medicamento.requiere_formula === false ? 'No requiere' : item.medicamento.requiere_formula === true ? 'Requiere validación' : 'Sin determinar'];
                for (const [index, value] of values.entries()) {
                    const cell = node('td', value);
                    cell.dataset.label = columns[index];
                    row.append(cell);
                }
                body.append(row);
            }
            table.append(body); const wrap = node('div', '', 'farmacia-table'); wrap.append(table); content.append(wrap);
            appendOperation(content, pedido);
            appendFormulas(content, pedido);
            if (pedido.solo_formula || pedido.autorizacion_nombre)
                content.append(node('p', authorizationStatus(pedido), 'farmacia-formula-status'));
            appendFormulaItems(content, pedido);
            const authorizationCard=(pedido.solo_formula||pedido.autorizacion_nombre)?appendFormulas(content,pedido,true,true):null;
            appendAcceptAuthorization(authorizationCard, pedido);
            appendDispatch(content,pedido);
            if(pedido.estado_dispensacion||pedido.version)void appendComprobantes(content,pedido.id);
            if(pedido.historial){content.append(node('h3','Historial de cambios'));for(const event of pedido.historial)content.append(node('p',`${date(event.created_at)} · ${event.responsable} · ${event.estado_anterior} → ${event.estado}${event.observaciones?' · '+event.observaciones:''}`));if(!pedido.historial.length)content.append(node('p','Sin cambios registrados por Farmacia.'));}
        } catch (error) {
            if (current === detailSequence && detail.open) { const alert = node('p', error.message || 'No se pudo cargar el detalle.'); alert.setAttribute('role', 'alert'); content.replaceChildren(alert); }
        } finally { if (current === detailSequence) content.setAttribute('aria-busy', 'false'); }
    }
    async function appendComprobantes(container,id) {
        const section=node('section','');
        const status=node('p','Consultando entregas…');
        status.setAttribute('role','status');
        section.append(node('h3','Comprobantes de entrega'),status);
        container.append(section);
        try{
            const {datos}=await request(`/api/dispensacion/solicitudes/${id}/adjuntos?tipo=comprobante`);
            if(!section.isConnected)return;
            status.textContent=datos.length?'':'Todavía no hay entregas con comprobante.';
            for(const receipt of datos){
                section.append(node('h4',receipt.nombre),node('p',`Entregado por ${receipt.domiciliario} · ${date(receipt.fecha)}`),
                    accionesComprobante(root,receipt));
            }
        }catch(error){if(section.isConnected)status.textContent=error.status===404?'No hay comprobantes disponibles.':error.message;}
    }
    async function load({ background = false } = {}) {
        const current = ++sequence;
        busy = true;
        if (!background) {
            stale = true;
            target.setAttribute('aria-busy', 'true');
            say('Cargando solicitudes…');
        }
        controls();
        try {
            const query = new URLSearchParams({ pagina: String(page), estado: 'activas' });
            if (documento) query.set('documento', documento);
            const result = await request(`/api/farmacia/pedidos?${query}`);
            let linkError;
            for (const [index, order] of result.pedidos.entries()) {
                if (current !== sequence) return;
                if (!order.autorizacion_origen_confirmada || !order.formulas?.length) continue;
                try { result.pedidos[index] = await syncConfirmedLink(order); }
                catch (error) { linkError = error.message; }
            }
            if (current !== sequence) return;
            pages = result.paginacion.paginas;
            if (page > Math.max(1, pages)) { page = Math.max(1, pages); return await load(); }
            onContextChange({ page: documento ? 1 : page });
            target.replaceChildren();
            if (page===1) {
                const panel=node('div','');
                target.append(panel);
                void pendingAuthorizations(panel).catch(error=>{
                    if (![403,404].includes(error.status) && current===sequence) say(error.message,true);
                });
            }
            if (result.pedidos.length) {
                const titles = ['Solicitud', 'Paciente', 'Medicamentos', 'Fórmula médica', 'Acciones'];
                const table = node('table', '', 'farmacia-requests-table');
                table.append(node('caption', 'Solicitudes asignadas'));
                const header = table.createTHead().insertRow();
                for (const title of titles) {
                    const cell = node('th', title);
                    cell.scope = 'col';
                    header.append(cell);
                }
                const body = table.createTBody();
                for (const order of result.pedidos) {
                    const row = body.insertRow();
                    row.className = 'farmacia-order';
                    row.dataset.status = order.estado;
                    const sections = titles.map(title => {
                        const cell = row.insertCell();
                        cell.dataset.label = title;
                        const section = node('div', '');
                        cell.append(section);
                        return section;
                    });
                    const [summary, patient, items, formulas, buttons] = sections;
                    summary.append(node('h3', `Solicitud #${order.id} · ${statusLabel(order)}`), node('p', date(order.fecha)));
                    patient.className = 'farmacia-request-patient';
                    patient.append(node('strong', nombrePaciente(order.usuario)), node('p', documentoPaciente(order.usuario), 'farmacia-patient-document'));
                    if (order.eps) patient.append(node('p', order.eps));
                    if (order.detalles.length) {
                        const medications = node('ul', '');
                        for (const item of order.detalles) {
                            medications.append(node('li', `${item.medicamento.nombre} × ${item.cantidad}`));
                        }
                        items.append(medications);
                    } else {
                        items.append(node('p', 'Sin medicamentos registrados.'));
                    }
                    appendFormulaCards(formulas, order);
                    buttons.className = 'farmacia-order-actions';
                    appendOperation(buttons, order);
                    const more = node('button', 'Ver detalle');
                    more.type = 'button';
                    more.dataset.detail = String(order.id);
                    more.addEventListener('click', () => void openDetail(order.id));
                    buttons.append(more);
                }
                const wrap = node('div', '', 'farmacia-table');
                wrap.append(table);
                target.append(wrap);
            }
            for (const el of root.querySelectorAll('[data-order-count]')) el.textContent = String(result.resumen[el.dataset.orderCount]);
            for (const card of root.querySelectorAll('[data-order-status]')) {
                const key = { PENDIENTE:'pendientes', APROBADA: 'pendientes', PREPARANDO: 'preparando', LISTA: 'listas' }[card.dataset.orderStatus];
                card.querySelector('[data-count]').textContent = String(result.resumen[key]);
                card.querySelector('[data-count-message]').textContent = 'Total en todas las páginas';
                card.setAttribute('aria-busy', 'false');
            }
            get('retryFarmaciaStats').hidden = true;
            if (get('farmaciaOrdersSummaryStatus')) get('farmaciaOrdersSummaryStatus').textContent = 'Indicadores actualizados.';
            get('retryFarmaciaOrders').hidden = true;
            get('ordersPage').textContent = `${result.paginacion.total} solicitudes · Página ${page} de ${Math.max(1, pages)}`;
            say(result.pedidos.length ? 'Solicitudes actualizadas.' : documento ? 'No hay solicitudes para esta cédula.' : 'No hay solicitudes asignadas.');
            stale = false;
            if (linkError) say(linkError, true);
            return true;
        } catch (error) {
            if (current === sequence && (!background || error.status === 403 || error.status === 404)) {
                pages = 0;
                stale = true;
                target.replaceChildren();
                detailSequence++; detailId = null; content.replaceChildren();
                if (detail.open) detail.close();
                if (confirm.open) confirm.close();
                selected = null;
                get('ordersPage').textContent = 'Consulta no disponible';
                for (const el of root.querySelectorAll('[data-order-count]')) el.textContent = '—';
                for (const card of root.querySelectorAll('[data-order-status]')) {
                    card.setAttribute('aria-busy', 'false');
                    card.querySelector('[data-count]').textContent = '—';
                    card.querySelector('[data-count-message]').textContent = 'Sin actualizar. Reintenta la consulta.';
                }
                get('retryFarmaciaStats').hidden = false;
                if (get('farmaciaOrdersSummaryStatus')) get('farmaciaOrdersSummaryStatus').textContent = 'Indicadores no disponibles. Reintenta la consulta.';
                get('retryFarmaciaOrders').hidden = false;
                say(error.message || 'No se pudieron cargar las solicitudes.', true);
            }
            return false;
        } finally { if (current === sequence) { busy = false; target.setAttribute('aria-busy', 'false'); controls(); } }
    }
    function applySearch() {
        documento = search.value.trim();
        page = 1;
        onContextChange({ page, id: '' });
        void load();
    }
    get('filtroPedidos').addEventListener('submit', event => { event.preventDefault(); if (!writing) applySearch(); });
    search.addEventListener('input', () => { if (!search.value.trim() && documento && !writing) applySearch(); });
    for (const id of ['retryFarmaciaStats', 'retryFarmaciaOrders']) get(id).addEventListener('click', () => { if (!writing) void load(); });
    get('farmaciaOrdersClear').addEventListener('click', () => { search.value = ''; applySearch(); search.focus(); });
    for (const [id, delta] of [['ordersPrevious', -1], ['ordersNext', 1]]) get(id).addEventListener('click', () => { page = Math.max(1, page + delta); void load(); });
    get('farmaciaSolicitudCerrar').addEventListener('click', () => detail.close());
    detail.addEventListener('close', () => { if (!detail.open) { detailSequence++; detailId = null; content.replaceChildren(); } });
    get('farmaciaSolicitudCancelar').addEventListener('click', () => confirm.close());
    confirm.addEventListener('cancel', event => { if (writing) event.preventDefault(); });
    confirm.addEventListener('close', () => { if (!confirm.open) selected = null; });
    get('farmaciaSolicitudConfirmar').addEventListener('click', async () => {
        if (writing || !selected) return;
        const order = selected;
        if(order.version&&order.operacion.siguienteEstado==='ENTREGADA'&&!get('farmaciaSolicitudRecepcion').value.trim()){say('Registra la recepción confirmada antes de entregar.',true);get('farmaciaSolicitudRecepcion').focus();return;}
        writing = true; controls(); confirm.close();
        try {
            const body={estadoActual:order.estado,estado:order.operacion.siguienteEstado};
            if(order.version){const key=`${order.id}:${order.version}`;if(!keys.has(key))keys.set(key,crypto.randomUUID());Object.assign(body,{version:order.version,clave:keys.get(key),recepcion:get('farmaciaSolicitudRecepcion').value.trim(),observaciones:get('farmaciaSolicitudObservaciones').value.trim()});}
            await request(`/api/farmacia/pedidos/${order.id}/estado`, { method: 'PATCH', body: JSON.stringify(body) });
            document.dispatchEvent(new Event('farmacia:solicitudes-actualizadas'));
            confirm.close(); const refreshed = await load();
            get('farmaciaMessage').textContent = refreshed ? `Solicitud #${order.id} actualizada.` : `La solicitud #${order.id} se actualizó, pero faltan datos por refrescar. Reintenta la consulta.`;
            if (detail.open && detailId === order.id) await openDetail(order.id);
        } catch (error) {
            confirm.close();
            if (error.status === 409) {
                const refreshed = await load();
                get('farmaciaMessage').textContent = refreshed ? 'El pedido cambió o no cumple las condiciones para avanzar. Lista actualizada.' : 'No se pudo refrescar el pedido. Reintenta la consulta.';
                if (detail.open && detailId === order.id) await openDetail(order.id);
            }
            say(error.message || 'No se pudo actualizar la solicitud.', true);
        } finally { writing = false; controls(); }
    });
    let checkingDetail=false;
    async function refreshDetail() {
        if(!detail.open||!detailId||writing||checkingDetail)return;
        checkingDetail=true;
        const id=detailId, current=detailSequence;
        try{
            const {pedido}=await request(`/api/farmacia/pedidos/${id}`);
            if(!writing&&detail.open&&current===detailSequence&&detailVersion(pedido)!==detail.dataset.version)
                await openDetail(id,pedido);
        }catch(error){
            if(current===detailSequence&&detail.open&&[403,404].includes(error.status)){
                clearPreview();
                content.replaceChildren(node('p',error.message));
            }
        }finally{checkingDetail=false;}
    }
    get('refreshFarmacia').addEventListener('click', () => {
        if(!writing)void load().then(loaded=>{if(loaded)void refreshDetail();});
    });
    if (operation) root.addEventListener('farmacia:solicitudes-actualizadas', () => {
        if(!busy&&!writing&&!confirm.open&&!formulaViewer.open&&!target.querySelector('[data-formula-loading], [data-formula-editor]:focus-within')){
            if(detail.open)void refreshDetail();
            else void load();
        }
    });
    if (operation) {
        const refresh = () => {
            if (root.hidden || busy || writing || confirm.open || formulaViewer.open ||
                target.querySelector('[data-formula-loading], [data-formula-editor]:focus-within')) return;
            if (detail.open) void refreshDetail();
            else void load({ background: true });
        };
        window.setInterval(refresh, 15000);
        root.addEventListener('visibilitychange', refresh);
    }
    void load().then(loaded => {
        if (loaded && initialContext.id) return openDetail(initialContext.id);
    });
    return { refresh: load };
}
