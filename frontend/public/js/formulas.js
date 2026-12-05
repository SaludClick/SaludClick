import { pacienteAutorizado } from './paciente-panel.js';
import { apiFetch } from './api.js';
import { documentTypes, downloadDocument, formulaBlob } from './paciente-documentos.js';
import { localDate, patientDate } from './paciente-pedidos.js';

if (pacienteAutorizado()) {
    const byId = id => document.getElementById(id);
    const list = byId('listaFormulas');
    const message = byId('formulaMensaje');
    const viewer = byId('visorFormula');
    const preview = byId('visorFormulaContenido');
    const open = byId('visorFormulaAbrir');
    const filters = ['buscarFormula', 'estadoFormula', 'fechaFormula', 'ordenFormula'].map(byId);
    let formulas = [];
    let reuse = false;
    let loading = false;
    let viewing = false;
    let objectUrl;
    let openedSeparately;

    open.addEventListener('click', () => { openedSeparately = true; });
    viewer.addEventListener('close', () => {
        preview.replaceChildren();
        open.removeAttribute('href');
        const url = objectUrl;
        objectUrl = undefined;
        if (openedSeparately) window.setTimeout(() => URL.revokeObjectURL(url), 60000);
        else if (url) URL.revokeObjectURL(url);
    });

    async function view(formula) {
        if (viewing || viewer.open) return;
        viewing = true;
        try {
            const blob = await formulaBlob(formula.id);
            if (!blob.size || !documentTypes.has(blob.type)) {
                throw new Error('El original no es un documento válido para visualizar.');
            }
            const pdf = blob.type === 'application/pdf';
            const element = document.createElement(pdf ? 'iframe' : 'img');
            if (pdf) element.title = formula.nombre;
            else element.alt = formula.nombre;
            objectUrl = URL.createObjectURL(blob);
            openedSeparately = false;
            element.src = objectUrl;
            preview.replaceChildren(element);
            open.href = objectUrl;
            byId('visorFormulaTitulo').textContent = formula.nombre;
            viewer.showModal();
        } finally {
            viewing = false;
        }
    }

    function node(tag, value, cls) {
        const element = document.createElement(tag);
        element.textContent = value;
        if (cls) element.className = cls;
        return element;
    }

    function action(label, run) {
        const button = node('button', label);
        button.type = 'button';
        button.addEventListener('click', async () => {
            button.disabled = true;
            message.textContent = '';
            try { await run(); } catch (error) { message.dataset.state = 'error'; message.textContent = error.message; }
            finally { button.disabled = false; }
        });
        return button;
    }

    function card(formula) {
        const item = node('article', '', 'ad-card patient-record');
        const heading = node('header', '', 'patient-record-heading');
        const icon = node('i', '', 'fa-solid fa-file-medical patient-record-icon');
        icon.setAttribute('aria-hidden', 'true');
        const identity = node('div', '');
        identity.append(node('h2', formula.nombre), node('p', 'Fórmula #' + formula.id, 'patient-record-meta'));
        const status = node('p', formula.estado, 'patient-status');
        status.dataset.status = formula.estado;
        heading.append(icon, identity, status);
        item.append(heading);
        if (patientDate(formula.created_at)) item.append(node('p', 'Cargada · ' + patientDate(formula.created_at), 'patient-record-meta'));
        if (formula.descripcion) item.append(node('p', formula.descripcion));
        const actions = node('div', '', 'ad-actions');
        actions.append(action('Ver documento', () => view(formula)),
            action('Descargar', () => downloadDocument(formula.id, formula.nombre)));
        if (reuse) {
            const link = node('a', 'Usar fórmula existente', 'ad-button');
            link.href = '/pages/pedidos.html?formula=' + formula.id + '#solicitarFormula';
            actions.append(link);
        }
        item.append(actions);
        return item;
    }

    function render() {
        if (loading) return;
        const [search, state, date, order] = filters;
        const query = search.value.trim().replace(/^#/, '').toLocaleLowerCase('es');
        const visible = formulas.filter(formula => (String(formula.id).includes(query) || formula.nombre.toLocaleLowerCase('es').includes(query))
            && (!state.value || formula.estado === state.value) && (!date.value || localDate(formula.created_at) === date.value));
        visible.sort((a, b) => (order.value === 'asc' ? 1 : -1) * ((new Date(a.created_at) - new Date(b.created_at)) || a.id - b.id));
        list.replaceChildren(...visible.map(card));
        message.dataset.state = visible.length ? '' : 'empty';
        message.textContent = visible.length ? '' : formulas.length ? 'No hay fórmulas que coincidan con los filtros.' : 'Aún no tienes fórmulas registradas.';
    }

    async function load() {
        if (loading) return;
        loading = true;
        message.dataset.state = 'loading';
        message.textContent = 'Cargando fórmulas médicas…';
        list.setAttribute('aria-busy', 'true');
        try {
            const response = await apiFetch('/api/formulas');
            if (!Array.isArray(response.formulas)) throw new Error('No se pudieron consultar las fórmulas.');
            formulas = response.formulas;
            reuse = response.adjuntarASolicitud === true;
            const selected = filters[1].value;
            const states = [...new Set(formulas.map(formula => formula.estado))].sort();
            filters[1].replaceChildren(new Option('Todos', ''), ...states.map(state => new Option(state)));
            if (states.includes(selected)) filters[1].value = selected;
            loading = false;
            render();
        } catch (error) { message.dataset.state = 'error'; message.textContent = error.message; }
        finally { loading = false; list.removeAttribute('aria-busy'); }
    }

    for (const filter of filters) filter.addEventListener('input', render);
    byId('recargarFormulas').addEventListener('click', load);
    void load();
}
