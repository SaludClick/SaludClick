import { checkAuthGuard, initAuth, getToken } from './auth.js';
import { apiFetch } from './api.js';
import { imagenSegura, imagenPredeterminada } from './medicamento-imagen.js';

if (checkAuthGuard()) document.addEventListener('DOMContentLoaded', () => {
    initAuth();
    const $ = id => document.getElementById(id);
    const grid = $('catalogoMedicamentos');
    const search = $('buscadorMedicamentos');
    const category = $('filtroCategoriaMedicamentos');
    const notice = $('catalogoEstado');
    let items = [];
    let ready = false;
    let visibleLimit = 24;
    let loading = false;
    const normalize = value => String(value).toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const element = (tag, text, cls) => {
        const node = document.createElement(tag);
        if (text !== undefined) node.textContent = text;
        if (cls) node.className = cls;
        return node;
    };
    function state(value, text) {
        notice.dataset.state = value;
        notice.textContent = text;
        notice.setAttribute('role', value === 'error' ? 'alert' : 'status');
        grid.setAttribute('aria-busy', String(value === 'loading'));
    }
    function card(med) {
        const article = element('article', undefined, 'mc-card');
        article.dataset.categoriaId = med.categoriaId;
        article.dataset.catalogId = med.id;
        const imageBox = element('div', undefined, 'mc-image');
        const img = element('img', undefined, 'mc-medication-image');
        img.src = med.imagen;
        img.alt = med.nombre;
        img.referrerPolicy = 'no-referrer';
        img.loading = 'lazy';
        img.width = 160;
        img.height = 120;
        img.addEventListener('error', () => { img.src = imagenPredeterminada; }, { once: true });
        imageBox.append(img);
        const body = element('div', undefined, 'mc-card-body');
        body.append(element('h3', med.nombre));
        const description = element('p', med.descripcion || med.presentacion || 'Descripción no disponible.', 'mc-description');
        body.append(description);
        const availability = element('p', med.disponible ? 'Disponible' : 'No disponible',
            'mc-availability' + (med.disponible ? '' : ' mc-unavailable'));
        body.append(availability);
        article.append(imageBox, body);
        return article;
    }
    function filter(reset = true) {
        if (!ready) return;
        if (reset) visibleLimit = 24;
        const q = normalize(search.value.trim());
        const filtered = items.filter(med => normalize(med.nombre).includes(q) && (!category.value || String(med.categoriaId) === category.value));
        grid.replaceChildren(...filtered.slice(0, visibleLimit).map(card));
        $('catalogoResultados').textContent = filtered.length + (filtered.length === 1 ? ' medicamento' : ' medicamentos');
        $('verMasMedicamentos').hidden = filtered.length <= visibleLimit;
        state(filtered.length ? 'loaded' : 'empty', filtered.length ? '' : (items.length ? 'No hay medicamentos que coincidan con tu búsqueda.' : 'No hay medicamentos registrados en el catálogo.'));
    }
    async function loadCatalog() {
        if (loading || !checkAuthGuard()) return;
        loading = true;
        ready = false;
        const token = getToken();
        state('loading', 'Cargando catálogo...');
        grid.replaceChildren();
        $('catalogoResultados').textContent = '';
        $('reintentarCatalogo').hidden = true;
        $('verMasMedicamentos').hidden = true;
        try {
            const response = await apiFetch('/api/medicamentos');
            if (token !== getToken()) return;
            if (!Array.isArray(response.medicamentos)) throw new Error('El servidor no devolvió un catálogo válido.');
            items = response.medicamentos.map(med => ({
                id: Number(med.id), nombre: med.nombre, categoriaId: med.categoria_id,
                categoria: typeof med.categoria === 'string' && med.categoria ? med.categoria : 'Sin categoría registrada',
                presentacion: med.presentacion,
                imagen: imagenSegura(med.imagen),
                descripcion: med.descripcion,
                disponible: med.estado === 'DISPONIBLE' && Number(med.stock) > 0
            }));
            if (items.some(med => !Number.isSafeInteger(med.id) || med.id < 1 || typeof med.nombre !== 'string')) throw new Error('El catálogo contiene datos incompletos.');
            category.replaceChildren(new Option('Todas las categorías', ''));
            const categories = [...new Map(items.map(med => [String(med.categoriaId), med.categoria]))];
            categories.sort((a, b) => a[1].localeCompare(b[1], 'es')).forEach(([id, name]) => category.append(new Option(name, id)));
            ready = true;
            filter();
        } catch (error) {
            items = [];
            state('error', 'No fue posible cargar el catálogo. ' + error.message);
            $('reintentarCatalogo').hidden = false;
        } finally { loading = false; }
    }
    search.addEventListener('input', () => filter());
    search.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); filter(); } });
    category.addEventListener('change', () => filter());
    $('buscarMedicamentos').addEventListener('click', () => filter());
    $('limpiarMedicamentos').addEventListener('click', () => {
        search.value = '';
        category.value = '';
        const url = new URL(location.href);
        url.searchParams.delete('buscar');
        history.replaceState(history.state, '', url.pathname + url.search + url.hash);
        filter();
    });
    $('verMasMedicamentos').addEventListener('click', () => { visibleLimit += 24; filter(false); });
    $('reintentarCatalogo').addEventListener('click', loadCatalog);
    window.addEventListener('pageshow', event => { if (event.persisted) loadCatalog(); });
    search.value = new URLSearchParams(location.search).get('buscar') || '';
    loadCatalog();
});
