import { apiFetch } from './api.js';
import { imagenPredeterminada, imagenSegura } from './medicamento-imagen.js';
import {descargarProtegido} from './farmacia-descargas.js';

const availability = { DISPONIBLE: 'Disponible', AGOTADO: 'Agotado', INACTIVO: 'Inactivo', INCONSISTENTE: 'Inconsistencia: revisión requerida', DESCONOCIDA: 'Estado desconocido' };
const formula = { REQUIERE: 'Requiere fórmula: validación autorizada pendiente', NO_REQUIERE: 'No requiere fórmula', DESCONOCIDO: 'Requisito desconocido: dispensación bloqueada' };
const missing = value => value === null || value === undefined || value === '' ? 'Sin registrar' : String(value);
const publicacion = estado => ['DISPONIBLE', 'AGOTADO'].includes(estado) ? 'Publicado' : 'Sin publicar';
function disponibilidadCatalogo(med) {
    if (!Number.isInteger(med.stock) || med.stock < 0) return 'No disponible';
    if (med.stock === 0) return 'No disponible';
    const minimo = med.stock_minimo ?? 0;
    return med.stock <= minimo ? 'Stock bajo' : 'Disponible';
}
const stockText = value => value < 0 ? `Inválido (${value}): no utilizable` : String(value);
export function initFarmaciaExistencias(tipo, { root = document, request = apiFetch, initialContext = {}, onContextChange = () => {} } = {}) {
    const section = root.querySelector(`[data-existencias="${tipo}"]`);
    if (!section) return null;
    const part = key => section.querySelector(`[data-existencias-part="${key}"]`);
    const catalogo = tipo === 'catalogo', propio=!catalogo&&root.getElementById('farmaciaApp')?.dataset.inventarioPropio==='true', endpoint = `/api/farmacia/${catalogo ? 'medicamentos' : propio?'existencias':'inventario'}`;
    if (propio) part('alcance').textContent = 'Existencias de tu farmacia';
    const list = part('lista'), status = part('estado'), dialog = part('detalle'), content = part('contenido');
    let page = initialContext.inventoryPage || 1, pages = 0, sequence = 0, detailSequence = 0, busy = false;
    const search = part('buscar'), availabilityFilter = part('disponibilidad');
    if (!catalogo) {
        search.value = initialContext.search || '';
        availabilityFilter.value = initialContext.availability || 'todas';
        if (!availabilityFilter.value) availabilityFilter.value = 'todas';
    }
    const formulaFilter = part('formula');
    if (formulaFilter) formulaFilter.value = initialContext.formula || 'todas';
    const node = (tag, text, className) => { const el = root.createElement(tag); el.textContent = text; if(className)el.className=className; return el; };
    const say = (text, error = false) => { status.textContent = text; status.setAttribute('role', error ? 'alert' : 'status'); };
    function controls() {
        part('anterior').disabled = busy || page <= 1;
        part('siguiente').disabled = busy || page >= pages;
    }
    function summary(inventory, requests) {
        if (catalogo) return;
        const info = { ...inventory, ...requests };
        for (const el of section.querySelectorAll('[data-existencias-count]')) {
            const value = info?.[el.dataset.existenciasCount];
            el.textContent = Number.isInteger(value) ? String(value) : '—';
        }
        part('integridad').textContent = inventory && (inventory.inconsistentes || inventory.desconocidos) ? `${inventory.inconsistentes} registros inconsistentes y ${inventory.desconocidos} con estado desconocido.` : '';
        part('indicadores-status').textContent = !inventory || !requests
            ? 'No se pudieron consultar todos los indicadores de la Farmacia.'
            : requests.solicitudesEnCamino === null ? 'El indicador de solicitudes en camino no está disponible en este entorno.' : '';
    }
    async function inventoryIndicators(current) {
        if (propio) return {
            medicamentosDisponibles: current.resumen?.disponibles,
            unidadesDisponibles: current.resumen?.unidades,
            stockBajo: current.resumen?.bajos,
            agotados: current.resumen?.agotados
        };
        const permission = await request('/api/farmacia/medicamentos/permisos');
        const ids = [...new Set((permission.ambitos || []).map(item => Number(item.medicamento_id)).filter(Number.isSafeInteger))];
        const medicamentos = [];
        for (let i = 0; i < ids.length; i += 8) {
            const batch = await Promise.all(ids.slice(i, i + 8).map(id => request(`/api/farmacia/medicamentos/${id}`)));
            medicamentos.push(...batch.map(item => item.medicamento));
        }
        const habilitados = medicamentos.filter(med => med.estado !== 'INACTIVO');
        const disponibles = habilitados.filter(med => med.estado === 'DISPONIBLE' && med.stock > (med.stock_minimo ?? 0));
        return {
            medicamentosDisponibles: disponibles.length,
            unidadesDisponibles: habilitados.filter(med => med.stock > 0 && med.estado === 'DISPONIBLE').reduce((sum, med) => sum + med.stock, 0),
            stockBajo: habilitados.filter(med => med.estado === 'DISPONIBLE' && med.stock > 0 && med.stock <= (med.stock_minimo ?? 0)).length,
            agotados: habilitados.filter(med => med.stock === 0 && ['DISPONIBLE', 'AGOTADO'].includes(med.estado)).length
        };
    }
    async function requestIndicators() {
        const count = async estado => {
            const query = new URLSearchParams({ estado, pagina: '1', tamano: '1' });
            const result = await request(`/api/farmacia/pedidos?${query}`);
            return result.paginacion.total;
        };
        const [total, pendientes, atendidas, preparando, listas, entregadas, canceladas] = await Promise.all(
            ['todas', 'PENDIENTE', 'APROBADA', 'PREPARANDO', 'LISTA', 'ENTREGADA', 'CANCELADA'].map(count)
        );
        const now = new Date();
        const hasta = now.toISOString().slice(0, 10);
        now.setUTCDate(now.getUTCDate() - 1095);
        const desde = now.toISOString().slice(0, 10);
        let enCamino = null;
        try {
            const query = new URLSearchParams({ desde, hasta });
            const stats = await request(`/api/farmacia/dashboard/estadisticas?${query}`);
            if (stats.disponible) enCamino = stats.operacion?.despachosActivos ?? null;
        } catch { /* El endpoint puede estar desactivado en esta instalación. */ }
        return {
            solicitudesRecibidas: total,
            solicitudesPendientes: pendientes,
            solicitudesAtendidas: atendidas,
            solicitudesPreparacion: preparando + listas,
            solicitudesEnCamino: enCamino,
            solicitudesEntregadas: entregadas,
            solicitudesCanceladas: canceladas
        };
    }
    async function detail(id) {
        const current = ++detailSequence;
        content.replaceChildren(node('p', 'Cargando detalle…')); content.setAttribute('aria-busy', 'true');
        if (!dialog.open) dialog.showModal();
        try {
            const { medicamento: med } = await request(`${endpoint}/${id}`);
            if (current !== detailSequence || !dialog.open) return;
            content.replaceChildren(node('h3', med.nombre));
            const data = node('dl', '');
            const fields = catalogo ? [
                ['Categoría', med.categoria?.nombre], ['Presentación', med.presentacion],
                ['Descripción', med.descripcion],
                ['Cantidad', med.stock], ['Stock mínimo', med.stock_minimo ?? 0],
                ['Publicación', publicacion(med.estado)], ['Disponibilidad', disponibilidadCatalogo(med)]
            ] : [
                ['Identificador', med.id], ['Categoría', med.categoria?.nombre], ['Presentación', med.presentacion],
                ['Descripción', med.descripcion], ['Nombre genérico', med.nombre_generico], ['Principio activo', med.principio_activo],
                ['Concentración', med.concentracion], ['Forma farmacéutica', med.forma_farmaceutica], ['Vía de administración', med.via_administracion],
                ['Cantidad',stockText(med.stock)],['Stock mínimo',med.stock_minimo??0],['Existencias reservadas',med.reservado??'—'],['Disponibilidad de existencias',med.estadoInventario??availability[med.disponibilidad]],['Estado de catálogo',med.estado],['Fórmula',formula[med.requisitoFormula]],
                ['Registro sanitario', med.registro_sanitario], ['Estado registro INVIMA', med.estado_registro_invima],
                ['Catálogo verificado', med.catalogo_verificado ? 'Sí' : 'No'], ['CUM', med.cum], ['IUM', med.ium],
                ['Titular del registro', med.titular_registro], ['Modalidad de comercialización', med.modalidad_comercializacion]
            ];
            for (const [label, value] of fields) data.append(node('dt', label), node('dd', missing(value)));
            content.append(data);
            if(propio){const ledger=node('dl','');for(const [label,value] of [['Existencias físicas',med.fisico],['Unidades reservadas',med.reservado],['Unidades entregadas históricas',med.entregados]])ledger.append(node('dt',label),node('dd',missing(value)));content.append(ledger);}
            if (!catalogo && med.requisitoFormula !== 'NO_REQUIERE') content.append(node('p', 'La dispensación permanece bloqueada hasta disponer de validación farmacéutica autorizada.'));
            if (!catalogo && med.disponibilidad === 'INCONSISTENTE') { const alert = node('p', 'Existencias inconsistentes: no utilizarlas hasta su revisión autorizada.'); alert.setAttribute('role', 'alert'); content.append(alert); }
        } catch (error) {
            if (current === detailSequence && dialog.open) { const alert = node('p', error.message || 'No se pudo cargar el detalle.'); alert.setAttribute('role', 'alert'); content.replaceChildren(alert); }
        } finally { if (current === detailSequence) content.setAttribute('aria-busy', 'false'); }
    }
    async function load() {
        const current = ++sequence;
        busy = true; controls(); list.setAttribute('aria-busy', 'true'); say('Cargando información…');
        try {
            const query = new URLSearchParams({ pagina: String(page) });
            if (!catalogo) {
                query.set('tamano', '10');
                query.set('buscar', search.value.trim());
                query.set('disponibilidad', availabilityFilter.value);
            }
            if (formulaFilter) query.set('formula',formulaFilter.value);
            const result = await request(`${endpoint}?${query}`);
            if (current !== sequence) return;
            if (!catalogo) {
                const [inventoryStats, requestStats] = await Promise.all([
                    inventoryIndicators(result).catch(() => null), requestIndicators().catch(() => null)
                ]);
                if (current !== sequence) return;
                summary(inventoryStats, requestStats);
            }
            pages = result.paginacion.paginas;
            if (page > Math.max(1, pages)) { page = Math.max(1, pages); return await load(); }
            onContextChange({ inventoryPage: page, search: search?.value.trim() ?? '', availability: availabilityFilter?.value ?? 'todas', formula: formulaFilter?.value??'todas' });
            list.replaceChildren();
            const headings = [...section.querySelectorAll('thead th')];
            for (const med of result.medicamentos) {
                const row = node('tr', '');
                const values = catalogo ? [med.nombre, missing(med.presentacion), stockText(med.stock), String(med.stock_minimo??0), publicacion(med.estado), disponibilidadCatalogo(med)]
                    : [med.nombre, Number.isInteger(med.stock) ? stockText(med.stock) : '—', String(med.stock_minimo??0), Number.isInteger(med.reservado) ? String(med.reservado) : '—', med.estadoInventario ?? (med.stockBajo ? 'Stock bajo' : availability[med.disponibilidad])];
                for (const [index, value] of values.entries()) { const cell = node('td', value); cell.dataset.label = headings[index].textContent; row.append(cell); }
                if (catalogo) {
                    const image = root.createElement('img');
                    image.alt = '';
                    image.className = 'farmacia-med-image';
                    image.loading = 'lazy';
                    image.referrerPolicy = 'no-referrer';
                    image.addEventListener('error', () => { image.src = imagenPredeterminada; }, { once: true });
                    image.src = imagenSegura(med.imagen);
                    const name = node('span', med.nombre, 'farmacia-catalogo-identidad');
                    name.prepend(image);
                    row.firstElementChild.replaceChildren(name);
                } else {
                    const identity = node('div', '');
                    identity.append(
                        node('span', med.nombre, 'inventory-name'),
                        node('small', [med.codigo_fuente || med.id, med.presentacion].filter(Boolean).join(' · '), 'inventory-meta')
                    );
                    row.firstElementChild.replaceChildren(identity);
                    const state = node('span', values[4], 'inventory-state');
                    state.dataset.stockState = med.stockBajo ? 'bajo' : med.disponibilidad;
                    row.children[4].replaceChildren(state);
                }
                const cell = node('td', ''), button = node('button', 'Ver detalle'); button.type = 'button'; button.dataset.medicationId = String(med.id);
                button.setAttribute('aria-label', `Ver detalle de ${med.nombre}`); button.addEventListener('click', () => void detail(med.id)); cell.append(button); row.append(cell); list.append(row);
                cell.dataset.label = catalogo ? 'Acciones' : 'Detalle';
                if (catalogo) {
                    cell.classList.add('farmacia-catalogo-acciones');
                    const buttons = node('div', '', 'farmacia-catalogo-botones');
                    cell.append(buttons);
                    buttons.append(button);
                    document.dispatchEvent(new CustomEvent('farmacia:medicamento-acciones', { detail: { med, container: buttons } }));
                }
            }
            part('pagina').textContent = `${result.paginacion.total} registros · Página ${page} de ${Math.max(1, pages)}`;
            if (catalogo) {
                part('paginacion').hidden = pages <= 1;
                say(result.medicamentos.length ? '' : 'No hay medicamentos registrados.');
            } else say(result.medicamentos.length ? '' : 'No se encontraron medicamentos para estos filtros.');
        } catch (error) {
            if (current === sequence) { list.replaceChildren(); pages = 0; if (catalogo) part('paginacion').hidden = true; if (!catalogo) summary(null, null); part('pagina').textContent = ''; say(error.message || 'No se pudo cargar la información.', true); }
        } finally { if (current === sequence) { busy = false; list.setAttribute('aria-busy', 'false'); controls(); } }
    }
    part('form')?.addEventListener('submit', event => { event.preventDefault(); page = 1; void load(); });
    part('limpiar')?.addEventListener('click', () => { part('buscar').value = ''; part('disponibilidad').value = 'todas'; if(formulaFilter)formulaFilter.value='todas'; page = 1; void load(); });
    for (const [key, delta] of [['anterior', -1], ['siguiente', 1]]) part(key).addEventListener('click', () => { if (!busy) { page = Math.max(1, page + delta); void load(); } });
    part('cerrar').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => { if (!dialog.open) { detailSequence++; content.replaceChildren(); } });
    root.getElementById('refreshFarmacia').addEventListener('click', () => void load());
    if(!catalogo)part('excel')?.addEventListener('click',async()=>{
        const button=part('excel'),message=part('excel-status');button.disabled=true;message.hidden=false;message.setAttribute('role','status');message.textContent='Generando reporte de todos los resultados…';
        try{const query=new URLSearchParams({buscar:part('buscar').value.trim(),disponibilidad:part('disponibilidad').value,formula:part('formula').value});await descargarProtegido(`${endpoint}/reporte.xlsx?${query}`,`Inventario_SaludClick_${new Date().toISOString().slice(0,10)}.xlsx`);message.textContent=propio?'Reporte Excel descargado. Alcance: existencias propias.':'Reporte Excel descargado. Alcance: catálogo global.';}
        catch(e){message.textContent=e.message;message.setAttribute('role','alert');}finally{button.disabled=false;}
    });
    void load();
    if (!catalogo) window.setInterval(() => { if (!document.hidden && !busy) void load(); }, 60_000);
    if (initialContext.id) void detail(initialContext.id);
    return { refresh: load };
}
