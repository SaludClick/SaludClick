import { checkAuthGuard, getCurrentUser } from './auth.js';
import { paginaInicio, rolUsuario, ROLES } from './roles.js';

const routes = [
    ['dashboard', 'Inicio', 'house'],
    ['pedidos', 'Cargar fórmulas médicas', 'file-medical'],
    ['formulas', 'Mis fórmulas médicas', 'folder-open'],
    ['seguimiento', 'Seguimiento de pedidos', 'truck'],
    ['historial', 'Historial de pedidos', 'clock-rotate-left'],
    ['medicamentos', 'Medicamentos', 'capsules'],
    ['perfil', 'Mi perfil', 'user'],
    ['ayuda-paciente', 'Centro de ayuda', 'headset']
];

export function pacienteAutorizado() {
    if (!checkAuthGuard()) return false;
    const user = getCurrentUser();
    if (rolUsuario(user) === ROLES.USUARIO) return true;
    location.replace(paginaInicio(user));
    return false;
}

export function montarPanelPaciente(main) {
    if (!main || !pacienteAutorizado()) return;
    const active = document.body.dataset.patientPage;
    const shell = document.createElement('div');
    shell.className = 'ad-shell';
    shell.dataset.panelMenu = 'paciente';
    shell.innerHTML = `
      <aside class="ad-sidebar" id="patientSidebar" aria-label="Navegación del paciente" inert>
        <button class="admin-menu-toggle panel-menu-close" type="button" data-panel-close aria-label="Cerrar menú"><span class="panel-menu-icon" aria-hidden="true"></span></button>
        <a href="/pages/dashboard.html" class="ad-brand"><i class="fa-solid fa-heart-pulse" aria-hidden="true"></i> SaludClick<small>Paciente</small></a>
        <nav aria-label="Secciones del paciente">
          ${routes.map(([route, label, icon]) => `<a href="/pages/${route}.html"${route === active ? ' aria-current="page"' : ''}><i class="fa-solid fa-${icon}" aria-hidden="true"></i> ${label}</a>`).join('')}
        </nav>
      </aside>
      <div class="panel-menu-backdrop" data-panel-backdrop aria-hidden="true"></div>`;
    const header = document.createElement('header');
    header.className = 'ad-topbar';
    header.innerHTML = `
      <div class="panel-menu-heading">
        <button class="admin-menu-toggle" type="button" aria-label="Abrir menú" aria-controls="patientSidebar" aria-expanded="false"><span class="panel-menu-icon" aria-hidden="true"></span></button>
        <strong>SaludClick · Paciente</strong>
      </div>
      <div class="ad-actions"><a class="ad-button" href="/pages/perfil.html"><i class="fa-solid fa-circle-user" aria-hidden="true"></i> <span id="nombreUsuarioTop"></span></a></div>`;
    main.before(shell);
    shell.append(main);
    main.prepend(header);
    header.querySelector('#nombreUsuarioTop').textContent = active === 'dashboard' ? 'Usuario' : getCurrentUser()?.nombre || 'Usuario';
    const sidebar = shell.querySelector('#patientSidebar');
    sidebar.querySelector('nav').addEventListener('click', event => {
        if (shell.dataset.panelModal === 'true' && event.target.closest('a') &&
            event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
            sidebar.querySelector('[data-panel-close]').click();
        }
    });
    main.hidden = false;
    void import('./panel-menu.js');
    if (!['dashboard','pedidos','formulas','historial','medicamentos'].includes(active)) {
        window.addEventListener('pageshow', pacienteAutorizado);
        window.addEventListener('storage', pacienteAutorizado);
    }
}

montarPanelPaciente(document.querySelector('body[data-patient-page] > main'));
