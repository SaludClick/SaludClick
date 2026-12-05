import { getCurrentUser, getToken } from './auth.js';
import { ROLES, rolUsuario } from './roles.js';
import { montarPanelPaciente } from './paciente-panel.js';
import { montarSeguridadPaciente } from './paciente-password.js';

if (getToken() && rolUsuario(getCurrentUser()) === ROLES.USUARIO) {
    const legacyHeader = document.querySelector('body > header.navbar');
    const legacyIntro = document.querySelector('body > section.hero');
    const legacyProfile = document.querySelector('body > section.servicios');
    const card = legacyProfile?.querySelector('.perfil-card');
    if (card) {
        for (const stylesheet of ['administrative', 'panel-menu', 'role-dashboard', 'paciente-catalogo', 'paciente-panel']) {
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = '/css/' + stylesheet + '.css';
            document.head.append(link);
        }

        const main = document.createElement('main');
        main.className = 'ad-main';
        const title = document.createElement('h1');
        title.textContent = 'Mi perfil';
        card.classList.add('ad-card', 'patient-profile-card');
        card.querySelector('#guardarPerfil')?.classList.add('ad-primary');
        main.append(title, card);
        montarSeguridadPaciente(main);
        legacyProfile.replaceWith(main);
        legacyIntro?.remove();
        legacyHeader?.remove();
        document.querySelector('body > footer.footer')?.remove();
        document.body.classList.remove('dashboard-page');
        document.body.classList.add('ad-workspace', 'role-dashboard', 'patient-dashboard');
        document.body.dataset.patientPage = 'perfil';
        montarPanelPaciente(main);
    }
}
