import { montarCuentaLateral, montarLateralAuxiliar } from './cuenta-lateral.js';

const route = location.pathname;

if (route === '/pages/soporte.html') {
    montarCuentaLateral(document.getElementById('adminSidebar'), document.getElementById('adminLogout'));
} else if (route === '/pages/chat-farmacia.html') {
    const chat = document.querySelector('astro-island');
    if (chat) {
        const mount = () => {
            const anchor = chat.querySelector('[data-cuenta-chat]');
            if (!anchor) return false;
            montarLateralAuxiliar(anchor, null, true);
            return true;
        };
        if (!mount()) {
            const observer = new MutationObserver(() => { if (mount()) observer.disconnect(); });
            observer.observe(chat, { childList: true, subtree: true });
        }
    }
} else if (!document.querySelector('[data-panel-menu]')) {
    const nav = document.querySelector('header.navbar .nav-container');
    const heading = document.querySelector('main .ad-heading, main h1, main');
    montarLateralAuxiliar(nav || heading, document.getElementById('logout'), Boolean(nav));
}

