import { apiFetch } from './api.js';
import { logout } from './auth.js';

export function montarSeguridadPaciente(main) {
    const card = document.createElement('section');
    card.className = 'ad-card patient-profile-card patient-password-card';
    card.setAttribute('aria-labelledby', 'patientPasswordTitle');
    const fields = [
        ['actual', 'Contraseña actual', 'current-password'],
        ['nueva', 'Nueva contraseña', 'new-password'],
        ['confirmacion', 'Confirmar nueva contraseña', 'new-password']
    ];
    card.innerHTML = `
      <div class="profile-header">
        <div class="profile-avatar"><i class="fa-solid fa-shield-halved" aria-hidden="true"></i></div>
        <div class="profile-title"><h2 id="patientPasswordTitle">Seguridad de la cuenta</h2>
          <p>Actualiza tu contraseña para proteger tu cuenta</p></div>
      </div>
      <form autocomplete="on">
        <fieldset><div class="patient-password-fields">
        ${fields.map(([name, label, autocomplete]) => `
          <div>
            <label for="patientPassword-${name}">${label}</label>
            <div class="patient-password-input">
              <input id="patientPassword-${name}" name="${name}" type="password" autocomplete="${autocomplete}" required>
              <button type="button" data-reveal="${name}" aria-label="Mostrar ${label.toLowerCase()}" aria-pressed="false">
                <i class="fa-solid fa-eye" aria-hidden="true"></i>
              </button>
            </div>
          </div>
        `).join('')}
        </div>
        <p id="patientPasswordRequirements">Usa al menos 8 caracteres y un máximo de 72 bytes.</p>
        <div class="patient-password-strength">
          <label for="patientPasswordStrength">Seguridad de la nueva contraseña</label>
          <meter id="patientPasswordStrength" min="0" max="4" low="2" high="3" optimum="4" value="0"></meter>
          <span data-strength></span>
        </div>
        <div class="profile-actions-wrapper">
          <button class="ad-primary" type="submit">Cambiar contraseña</button>
          <button type="reset">Cancelar</button>
        </div></fieldset>
        <p class="patient-password-message" role="status" aria-live="polite"></p>
      </form>`;
    main.append(card);
    const form = card.querySelector('form');
    const fieldset = form.querySelector('fieldset');
    const message = form.querySelector('[role="status"]');
    const buttons = form.querySelectorAll('[data-reveal]');
    const nueva = form.elements.nueva;
    nueva.setAttribute('aria-describedby', 'patientPasswordRequirements');
    const encoder = new TextEncoder();
    let busy = false;

    function strength() {
        const value = nueva.value;
        const meetsLength = value.length >= 8 && encoder.encode(value).length <= 72;
        const varieties = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter(pattern => pattern.test(value)).length;
        const score = !value ? 0 : !meetsLength ? 1 : value.length >= 16 && varieties >= 3 ? 4 : value.length >= 12 || varieties >= 3 ? 3 : 2;
        form.querySelector('meter').value = score;
        form.querySelector('[data-strength]').textContent = ['', 'No cumple la longitud', 'Básica', 'Media', 'Alta'][score];
    }

    function reveal(button, visible) {
        const name = button.dataset.reveal;
        const [, label] = fields.find(field => field[0] === name);
        form.elements[name].type = visible ? 'text' : 'password';
        button.setAttribute('aria-label', (visible ? 'Ocultar ' : 'Mostrar ') + label.toLowerCase());
        button.setAttribute('aria-pressed', String(visible));
        button.querySelector('i').className = 'fa-solid ' + (visible ? 'fa-eye-slash' : 'fa-eye');
    }
    for (const button of buttons) {
        button.addEventListener('click', () => reveal(button, button.getAttribute('aria-pressed') === 'false'));
    }
    nueva.addEventListener('input', strength);
    form.addEventListener('reset', () => {
        for (const button of buttons) reveal(button, false);
        message.textContent = '';
        queueMicrotask(strength);
    });

    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (busy || !form.reportValidity()) return;
        const { actual, nueva, confirmacion } = Object.fromEntries(new FormData(form));
        message.dataset.state = 'error';
        if (nueva.length < 8 || encoder.encode(nueva).length > 72) {
            message.textContent = 'La contraseña nueva debe tener al menos 8 caracteres y un máximo de 72 bytes.';
            return;
        }
        if (nueva !== confirmacion || nueva === actual) {
            message.textContent = nueva !== confirmacion ? 'Las contraseñas nuevas no coinciden.' : 'La contraseña nueva debe ser distinta de la actual.';
            return;
        }
        busy = fieldset.disabled = true;
        message.dataset.state = 'loading';
        message.textContent = 'Cambiando contraseña…';
        let changed = false;
        try {
            const result = await apiFetch('/api/auth/paciente/password', {
                method: 'POST',
                body: JSON.stringify({ actual, nueva, confirmacion })
            });
            if (result?.ok !== true) throw new Error('El servidor no confirmó el cambio.');
            changed = true;
            form.reset();
            message.dataset.state = 'success';
            message.textContent = result.mensaje;
            window.setTimeout(logout, 2000);
        } catch (error) {
            message.dataset.state = 'error';
            message.textContent = error.message;
        } finally {
            if (!changed) busy = fieldset.disabled = false;
        }
    });
}
