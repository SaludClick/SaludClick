import { apiUrl } from './api.js';
import { checkAuthGuard } from './auth.js';
import { imagenPredeterminada, imagenSegura } from './medicamento-imagen.js';

const catalog = document.querySelector('.patient-catalog');

function card(medicine) {
    const article = document.createElement('article');
    const image = document.createElement('img');
    image.alt = '';
    image.loading = 'lazy';
    image.referrerPolicy = 'no-referrer';
    image.addEventListener('error', () => { image.src = imagenPredeterminada; }, { once: true });
    image.src = imagenSegura(medicine.imagen);

    const details = document.createElement('div');
    const name = document.createElement('h2');
    name.textContent = medicine.nombre;
    const presentation = document.createElement('p');
    presentation.className = 'patient-catalog-presentation';
    presentation.textContent = medicine.presentacion || 'Presentación no registrada';
    details.append(name, presentation);
    if (medicine.descripcion) {
        const description = document.createElement('p');
        description.textContent = medicine.descripcion;
        details.append(description);
    }
    article.append(image, details);
    return article;
}

if (catalog && checkAuthGuard()) {
    const form = catalog.querySelector('form');
    const grid = catalog.querySelector('.patient-catalog-grid');
    const status = catalog.querySelector('[role="status"]');
    const pagination = catalog.querySelector('nav');
    const [previous, next] = pagination.querySelectorAll('button');
    let search = '';
    let page = 1;
    let pending;

    async function load(targetPage) {
        pending?.abort();
        const request = pending = new AbortController();
        grid.setAttribute('aria-busy', 'true');
        status.textContent = 'Cargando medicamentos…';
        previous.disabled = next.disabled = true;
        const query = new URLSearchParams({ buscar: search, pagina: targetPage });
        try {
            const response = await fetch(apiUrl('/api/medicamentos/publico?' + query), { signal: request.signal });
            if (!response.ok) throw new Error();
            const result = await response.json();
            if (request !== pending) return;
            page = targetPage;
            grid.replaceChildren(...result.medicamentos.map(card));
            status.textContent = result.medicamentos.length
                ? `Página ${page}`
                : 'No se encontraron medicamentos.';
            pagination.hidden = page === 1 && !result.siguiente;
            previous.disabled = page === 1;
            next.disabled = !result.siguiente;
        } catch {
            if (request !== pending) return;
            grid.replaceChildren();
            pagination.hidden = true;
            status.textContent = 'No se pudo cargar el catálogo. Intenta buscar de nuevo.';
        } finally {
            if (request === pending) grid.setAttribute('aria-busy', 'false');
        }
    }

    form.addEventListener('submit', event => {
        event.preventDefault();
        search = form.elements.buscar.value.trim();
        void load(1);
    });
    previous.addEventListener('click', () => void load(page - 1));
    next.addEventListener('click', () => void load(page + 1));
    void load(1);
}
