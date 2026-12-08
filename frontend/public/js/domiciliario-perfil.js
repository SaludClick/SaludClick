import { actualizarUsuarioSesion, getCurrentUser, logout } from "./auth.js";
import { apiFetch } from "./api.js";

const ruta = "/api/dispensacion/mi-perfil";

export function montarPerfil(section) {
    const datos = section.querySelector("#perfilDatos");
    const solicitud = section.querySelector("#perfilCorreoSolicitud");
    const confirmacion = section.querySelector("#perfilCorreoConfirmacion");
    const password = section.querySelector("#perfilPassword");
    const tarjetas = section.querySelector("#perfilTarjetas");
    const aviso = section.querySelector("#perfilEstado");
    const correoAviso = section.querySelector("#perfilCorreoEstado");
    const retry = section.querySelector("#recargarPerfil");
    const indicador = section.querySelector("#perfilPasswordIndicador");
    let perfil, consultando;
    let reingreso = false;

    function mostrar(account) {
        perfil = account;
        for (const name of ["nombre", "apellido", "telefono", "correo"]) datos.elements[name].value = account[name] || "";
        datos.elements.estado.value = account.estado === "ACTIVO" ? "Activa" : account.estado;
        password.hidden = !account.password_local;
        section.querySelector("#perfilSinPassword").hidden = account.password_local;
        solicitud.querySelector("[data-password-local]").hidden = !account.password_local;
        solicitud.elements.actual.disabled = !account.password_local;
        solicitud.elements.actual.required = account.password_local;
        tarjetas.hidden = false;
    }

    async function cargar() {
        if (perfil || consultando || reingreso) return;
        consultando = true;
        retry.hidden = true;
        aviso.textContent = "Consultando tu perfil…";
        try {
            const { datos: account } = await apiFetch(ruta, { signal: AbortSignal.timeout(15000) });
            mostrar(account);
            aviso.textContent = "";
        } catch (error) {
            aviso.textContent = error.message;
            retry.hidden = false;
        } finally { consultando = false; }
    }

    function vincular(form, path, method, status, success) {
        form.addEventListener("submit", async event => {
            event.preventDefault();
            if (reingreso || form.getAttribute("aria-busy") === "true") return;
            const body = Object.fromEntries(new FormData(form));
            if (form === datos) {
                delete body.correo;
                delete body.estado;
            }
            const controls = [...form.querySelectorAll("button, input")].filter(control => !control.disabled);
            controls.forEach(control => { control.disabled = true; });
            form.setAttribute("aria-busy", "true");
            status.textContent = "Procesando…";
            try {
                const { datos: response } = await apiFetch(ruta + path, {
                    method, body: JSON.stringify(body), signal: AbortSignal.timeout(20000)
                });
                success(response, status);
            } catch (error) {
                status.textContent = error.message;
            } finally {
                form.removeAttribute("aria-busy");
                if (!reingreso) controls.forEach(control => { control.disabled = false; });
            }
        });
    }

    function pedirReingreso(response) {
        reingreso = true;
        tarjetas.hidden = true;
        aviso.textContent = response.mensaje;
        const entrar = section.querySelector("#perfilReingresar");
        entrar.hidden = false;
        entrar.focus();
    }

    retry.addEventListener("click", cargar);
    datos.querySelector("[data-cancelar-perfil]").addEventListener("click", () => {
        mostrar(perfil);
        datos.querySelector('[role="status"]').textContent = "Cambios descartados.";
    });
    vincular(datos, "", "PUT", datos.querySelector('[role="status"]'), (account, status) => {
        mostrar(account);
        actualizarUsuarioSesion({ ...getCurrentUser(), nombre: account.nombre, apellido: account.apellido });
        const sidebar = document.querySelector("#roleSidebar .sc-cuenta-texto strong");
        if (sidebar) sidebar.textContent = [account.nombre, account.apellido].join(" ");
        status.textContent = "Información personal actualizada.";
    });
    vincular(solicitud, "/correo", "POST", correoAviso, (response, status) => {
        solicitud.elements.actual.value = "";
        status.textContent = response.mensaje;
    });
    vincular(confirmacion, "/correo/confirmar", "POST", correoAviso, pedirReingreso);
    vincular(password, "/password", "POST", section.querySelector("#perfilPasswordEstado"), response => {
        password.reset();
        pedirReingreso(response);
    });
    section.querySelector("#perfilReingresar").addEventListener("click", logout);

    for (const toggle of password.querySelectorAll("[data-password-toggle]")) {
        const input = document.getElementById(toggle.getAttribute("aria-controls"));
        const label = toggle.getAttribute("aria-label").replace(/^Mostrar /, "");
        function mostrarPassword(visible) {
            input.type = visible ? "text" : "password";
            toggle.textContent = visible ? "Ocultar" : "Mostrar";
            toggle.setAttribute("aria-label", toggle.textContent + " " + label);
        }
        toggle.addEventListener("click", () => mostrarPassword(input.type === "password"));
        password.addEventListener("reset", () => mostrarPassword(false));
    }
    password.addEventListener("input", () => {
        const { nueva, confirmacion: repetida } = password.elements;
        const length = nueva.value.length >= 12 && new TextEncoder().encode(nueva.value).length <= 72;
        indicador.textContent = !nueva.value ? "" : !length ? "La longitud aún no cumple los requisitos." :
            repetida.value && repetida.value !== nueva.value ? "Las contraseñas nuevas no coinciden." : "La longitud cumple los requisitos.";
    });
    password.addEventListener("reset", () => {
        indicador.textContent = "";
        section.querySelector("#perfilPasswordEstado").textContent = "";
    });
    return cargar;
}
