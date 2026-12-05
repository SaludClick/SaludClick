import { getCurrentUser, getToken, logout } from './auth.js';
import { puedeAcceder, rolUsuario } from './roles.js';

const roles = {
    1: ['Administrador', 'user-shield'],
    2: ['Paciente', 'user'],
    3: ['Farmacia', 'prescription-bottle-medical'],
    4: ['IPS', 'hospital'],
    5: ['Domiciliario', 'truck']
};

function cuenta() {
    const user = getCurrentUser();
    return getToken() && roles[rolUsuario(user)] && puedeAcceder(location.pathname, user) ? user : null;
}

export function montarCuentaLateral(sidebar, button) {
    if (!cuenta() || !sidebar || sidebar.querySelector('.sc-cuenta-lateral')) return;
    if (!document.querySelector('link[href="/css/cuenta-lateral.css"]')) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = '/css/cuenta-lateral.css';
        document.head.append(link);
    }
    const previous = sidebar.querySelector(':scope > .admin-sidebar-bottom');
    const existingName = previous?.querySelector('strong[id]');
    const block = document.createElement('div');
    block.className = 'sc-cuenta-lateral';
    block.innerHTML = `<div class="sc-cuenta-identidad">
      <span class="sc-cuenta-avatar"><i class="fa-solid" aria-hidden="true"></i></span>
      <span class="sc-cuenta-texto"><strong></strong><small></small></span>
    </div>`;
    if (existingName) block.querySelector('strong').replaceWith(existingName);
    if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.addEventListener('click', logout);
    }
    button.classList.add('sc-cuenta-salir');
    button.classList.remove('logout-link', 'nav-link', 'admin-logout');
    button.innerHTML = '<i class="fa-solid fa-right-from-bracket" aria-hidden="true"></i><span>Cerrar sesión</span>';
    block.append(button);
    previous?.remove();
    sidebar.append(block);
    sidebar.classList.add('sc-sidebar-con-cuenta');

    function render() {
        const current = cuenta();
        block.hidden = !current;
        if (!current) return;
        const [label, icon] = roles[rolUsuario(current)];
        block.querySelector('strong').textContent = [current.nombre, current.apellido].filter(Boolean).join(' ').trim() || current.correo || '';
        block.querySelector('small').textContent = label;
        block.querySelector('.sc-cuenta-avatar i').className = 'fa-solid fa-' + icon;
    }
    render();
    window.addEventListener('pageshow', render);
    window.addEventListener('storage', render);
    sidebar.addEventListener('focusin', render);
}

export function montarLateralAuxiliar(anchor, button, inline = false) {
    if (!anchor || !cuenta() || document.getElementById('scCuentaLateral')) return;
    const panel = document.createElement('dialog');
    panel.id = 'scCuentaLateral';
    panel.className = 'sc-cuenta-dialog';
    panel.setAttribute('aria-label', 'Menú de cuenta');
    const sidebar = document.createElement('aside');
    sidebar.className = 'sc-cuenta-auxiliar';
    sidebar.innerHTML = `<form method="dialog"><button class="sc-cuenta-toggle" type="submit" aria-label="Cerrar menú de cuenta">×</button></form>
      <span class="sc-cuenta-marca"><i class="fa-solid fa-heart-pulse" aria-hidden="true"></i> SaludClick</span>`;
    panel.append(sidebar);
    button?.remove();
    montarCuentaLateral(sidebar);
    document.body.append(panel);
    const toggle = document.createElement('button');
    toggle.className = 'sc-cuenta-toggle';
    toggle.type = 'button';
    toggle.setAttribute('aria-label', 'Abrir menú de cuenta');
    toggle.setAttribute('aria-controls', panel.id);
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-haspopup', 'dialog');
    toggle.innerHTML = '<span aria-hidden="true">☰</span>';
    if (inline) anchor.append(toggle);
    else anchor.before(toggle);
    toggle.addEventListener('click', () => {
        panel.showModal();
        toggle.setAttribute('aria-expanded', 'true');
    });
    panel.addEventListener('click', event => { if (event.target === panel) panel.close(); });
    panel.addEventListener('close', () => {
        toggle.setAttribute('aria-expanded', 'false');
        toggle.focus();
    });
}

