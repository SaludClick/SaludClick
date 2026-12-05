import { pacienteAutorizado } from './paciente-panel.js';
import { getCurrentUser } from './auth.js';
import { apiFetch } from './api.js';
import { documentTypes, formulaBlob, previewDocument } from './paciente-documentos.js';

if (pacienteAutorizado()) {
    if (location.hash === '#estadoPedido') location.replace('/pages/seguimiento.html');
    const byId = id => document.getElementById(id);
    const form = byId('nuevaSolicitudFormula');
    const file = byId('archivoSolicitudFormula');
    const existing = byId('formulaExistente');
    const target = byId('tramite');
    const submit = byId('enviarFormula');
    const consent = byId('consentimientoFormula');
    const result = byId('resultadoSolicitudFormula');
    const tracking = byId('solicitudSeguimiento');
    const preview = byId('verSeleccion');
    const selectedFormula = new URLSearchParams(location.search).get('formula');
    const attemptKey = 'saludclick.solicitud.pdf.' + getCurrentUser()?.id;
    let orders = [];
    let ready = false;
    let busy = false;
    let formulaLoadError = '';

    function choices() {
        const useExisting = Boolean(existing.value);
        const archiveImage = !useExisting && file.files[0] && file.files[0].type !== 'application/pdf';
        const previous = target.value;
        const eligible = orders.filter(order => useExisting ? !order.solo_formula : order.permite_adjuntar_formula);
        const options = eligible.map(order => new Option('Solicitud #' + order.id, order.id));
        target.replaceChildren(new Option('Selecciona una solicitud', ''), ...(useExisting ? [] : [new Option('Nueva solicitud', 'nueva')]), ...options);
        if ([...target.options].some(option => option.value === previous)) target.value = previous;
        byId('tramiteLabel').hidden = Boolean(archiveImage) || (!useExisting && !eligible.length);
        target.required = !byId('tramiteLabel').hidden;
        file.disabled = busy || useExisting;
        file.required = !useExisting;
        byId('archivoLabel').hidden = useExisting;
        byId('consentimientoLabel').hidden = Boolean(archiveImage);
        byId('textoConsentimiento').textContent = useExisting
            ? 'Autorizo a la farmacia asignada a consultar esta fórmula en la solicitud seleccionada.'
            : 'Autorizo a la farmacia asignada a consultar y descargar el PDF para tramitar mi solicitud.';
        consent.required = !archiveImage;
        byId('descargaLabel').hidden = !useExisting;
        preview.hidden = !useExisting && !file.files.length;
        const selected = file.files[0];
        byId('archivoAccion').textContent = selected ? 'Sustituir archivo' : 'Seleccionar archivo';
        byId('archivoNombre').textContent = selected?.name || 'Ningún archivo seleccionado';
        submit.textContent = useExisting ? 'Vincular fórmula' : archiveImage ? 'Guardar en Mis fórmulas' : 'Enviar solicitud';
        submit.disabled = busy || !ready || (useExisting && !eligible.length);
        if (useExisting && !eligible.length) result.textContent = 'No hay pedidos compatibles con la vinculación de una fórmula existente. Para iniciar una solicitud, adjunta un PDF.';
    }

    async function load() {
        result.dataset.state = 'loading';
        ready = false;
        choices();
        result.textContent = 'Cargando solicitudes y fórmulas…';
        const [orderResult, formulaResult] = await Promise.allSettled([apiFetch('/api/pedidos'), apiFetch('/api/formulas')]);
        if (orderResult.status === 'rejected') {
            result.dataset.state = 'error';
            result.textContent = orderResult.reason.message;
            return;
        }
        orders = orderResult.value.pedidos;
        if (!Array.isArray(orders)) {
            result.dataset.state = 'error';
            result.textContent = 'No se pudieron comprobar las solicitudes disponibles.';
            return;
        }
        if (formulaResult.status === 'fulfilled' && formulaResult.value.adjuntarASolicitud) {
            const formulas = formulaResult.value.formulas;
            existing.replaceChildren(new Option('Seleccionar archivo nuevo', ''), ...formulas.map(item => new Option(item.nombre, item.id)));
            if (formulas.some(item => String(item.id) === selectedFormula)) existing.value = selectedFormula;
            byId('formulaExistenteLabel').hidden = !formulas.length;
        }
        formulaLoadError = formulaResult.status === 'rejected' ? 'No se pudieron consultar tus fórmulas guardadas.' : '';
        result.dataset.state = formulaLoadError ? 'error' : '';
        ready = true;
        result.textContent = formulaLoadError;
        choices();
    }

    function validateDocument(selected) {
        if (!selected || !documentTypes.has(selected.type) || !selected.size || selected.size > 5 * 1024 * 1024) {
            throw new Error('Selecciona un PDF, JPG, PNG o WEBP con contenido de hasta 5 MB.');
        }
    }

    function dataUrl(selected) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(new Error('No se pudo leer el archivo.'));
            reader.readAsDataURL(selected);
        });
    }

    async function keyFor(selected, destination) {
        const digest = await crypto.subtle.digest('SHA-256', await selected.arrayBuffer());
        const fingerprint = JSON.stringify([selected.name, destination, Array.from(new Uint8Array(digest))]);
        let saved;
        try { saved = JSON.parse(sessionStorage.getItem(attemptKey)); } catch { /* Session storage may be unavailable. */ }
        if (saved?.fingerprint === fingerprint && /^[\da-f-]{36}$/i.test(saved.key)) return saved.key;
        const key = crypto.randomUUID();
        try { sessionStorage.setItem(attemptKey, JSON.stringify({ fingerprint, key })); } catch { /* Keep the current attempt in memory. */ }
        return key;
    }

    let pending;
    preview.addEventListener('click', async () => {
        try {
            if (existing.value) await previewDocument(() => formulaBlob(existing.value));
            else {
                const selected = file.files[0];
                validateDocument(selected);
                await previewDocument(() => selected);
            }
        } catch (error) { result.dataset.state = 'error'; result.textContent = error.message; }
    });

    for (const control of [file, existing, target]) control.addEventListener('change', () => {
        result.dataset.state = formulaLoadError ? 'error' : '';
        result.textContent = formulaLoadError;
        tracking.hidden = true;
        if (control === existing) {
            consent.checked = false;
            byId('autorizarDescarga').checked = false;
        }
        if (control !== target) choices();
    });

    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (busy || !ready || !form.reportValidity()) return;
        busy = true;
        const formulaId = Number(existing.value);
        const selected = file.files[0];
        const destination = target.required ? (target.value === 'nueva' ? null : Number(target.value)) : undefined;
        const archive = !formulaId && selected?.type !== 'application/pdf';
        const allowDownload = byId('autorizarDescarga').checked;
        const controls = [...form.elements];
        controls.forEach(control => { control.disabled = true; });
        form.setAttribute('aria-busy', 'true');
        result.dataset.state = 'loading';
        result.textContent = 'Procesando…';
        tracking.hidden = true;
        try {
            let id;
            if (formulaId) {
                const confirmation = await apiFetch('/api/formulas/' + formulaId + '/solicitud/' + destination, {
                    method: 'POST', body: JSON.stringify({ permiteDescarga: allowDownload })
                });
                if (confirmation.datos?.vinculada !== true && confirmation.vinculada !== true) throw new Error('El servidor no confirmó la vinculación.');
                id = destination;
                result.textContent = 'Fórmula vinculada a la solicitud #' + id + '.';
            } else {
                validateDocument(selected);
                const encoded = await dataUrl(selected);
                if (archive) {
                    const saved = await apiFetch('/api/formulas', {method: 'POST', body: JSON.stringify({nombre: selected.name, archivo: encoded})});
                    if (saved.ok !== true || !Number.isSafeInteger(saved.formula?.id)) throw new Error('El servidor no confirmó el registro del documento. Revisa Mis fórmulas antes de reintentar.');
                    result.textContent = 'Documento guardado en Mis fórmulas médicas. Para iniciar una solicitud necesitas un PDF.';
                } else {
                    if (!pending || pending.file !== selected || pending.destination !== destination) {
                        pending = {file: selected, destination, key: await keyFor(selected, destination)};
                    }
                    const receipt = await apiFetch('/api/pedidos', {
                        method: 'POST', headers: {'Idempotency-Key': pending.key},
                        body: JSON.stringify({formulaPdf: {nombre: selected.name, contenido: encoded.split(',')[1]}, solicitudId: destination})
                    });
                    if (receipt.ok !== true || receipt.soloFormula !== true || receipt.asignacionPendiente !== false ||
                        !Number.isSafeInteger(receipt.solicitudId) || receipt.solicitudId < 1) {
                        throw new Error('El servidor no confirmó el registro y la asignación. Puedes reintentar este mismo envío.');
                    }
                    id = receipt.solicitudId;
                    result.textContent = 'Fórmula enviada. Solicitud #' + id + '.';
                    pending = undefined;
                    try { sessionStorage.removeItem(attemptKey); } catch { /* The request is already confirmed. */ }
                }
            }
            if (id) {
                tracking.href = '/pages/seguimiento.html?pedido=' + id + '#pedido-' + id;
                tracking.hidden = false;
                orders = orders.map(order => order.id === id ? {...order, permite_adjuntar_formula: false} : order);
            }
            form.reset();
            result.dataset.state = 'success';
        } catch (error) {
            result.dataset.state = 'error';
            result.textContent = error.message;
        } finally {
            busy = false;
            controls.forEach(control => { control.disabled = false; });
            form.removeAttribute('aria-busy');
            choices();
        }
    });
    void load();
}
