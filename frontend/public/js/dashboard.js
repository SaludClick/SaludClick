import { checkAuthGuard, getCurrentUser, getToken, actualizarUsuarioSesion } from "./auth.js";
import { apiFetch } from "./api.js";
import { pedidoEtiqueta, progress } from "./paciente-pedidos.js";

if (checkAuthGuard()) document.addEventListener("DOMContentLoaded", () => {
    const summary = document.querySelector(".dashboard-stats");
    const status = document.getElementById("dashboardEstado");
    const identity = document.querySelector(".dashboard-user");
    const identityStatus = document.getElementById("dashboardIdentidadEstado");
    const fields = ["totalPedidos", "totalFormulas", "pedidosActivos"];
    const names = ["nombreUsuarioTop"];
    const tracking = document.getElementById("patientTracking");
    const trackingStatus = document.getElementById("patientTrackingStatus");
    function showLatestOrder(orders) {
        tracking.replaceChildren();
        const order = orders[0];
        trackingStatus.textContent = order ? "" : "Todavía no tienes pedidos para seguir.";
        if (!order) return;
        const title = document.createElement("p");
        title.textContent = `Pedido #${order.id} · ${pedidoEtiqueta(order)}`;
        tracking.append(title);
        const stages = progress(order, { dashboard: true });
        const stage = stages?.querySelector('[aria-current="step"]')?.textContent;
        if (stage && order.estado_dispensacion === "EN_REPARTO") title.textContent = `Pedido #${order.id} · ${stage}`;
        if (stages) tracking.append(stages);
    }
    let generation = 0;
    let controller;

    function text(id, value) {
        const element = document.getElementById(id);
        if (element) element.textContent = value;
    }
    function state(value, message) {
        if (status) {
            status.dataset.state = value;
            status.textContent = message;
            status.setAttribute("role", value === "error" || value === "expired" ? "alert" : "status");
        }
        summary?.setAttribute("aria-busy", String(value === "loading"));
    }
    function clear() {
        tracking.replaceChildren();
        tracking.setAttribute("aria-busy", "true");
        trackingStatus.textContent = "Consultando tus pedidos…";
        for (const id of fields) text(id, "—");
        for (const id of names) text(id, "Usuario");
        text("bienvenida", "Hola");
        identity?.setAttribute("aria-busy", "true");
        if (identityStatus) identityStatus.hidden = true;
    }
    function expired() {
        clear();
        tracking.setAttribute("aria-busy", "false");
        trackingStatus.textContent = "Inicia sesión para consultar tus pedidos.";
        identity?.setAttribute("aria-busy", "false");
        if (identityStatus) {
            identityStatus.textContent = "Sesión expirada";
            identityStatus.hidden = false;
        }
        state("expired", "Tu sesión expiró. Inicia sesión nuevamente.");
    }
    async function load(background = false) {
        const request = ++generation;
        controller?.abort();
        controller = new AbortController();
        if (!background) clear();
        const token = getToken();
        const user = getCurrentUser();
        if (!token) {
            expired();
            checkAuthGuard();
            return;
        }
        if (!checkAuthGuard()) return;
        if (!background) state("loading", "Cargando información...");
        const sessionId = user?.id;
        const current = () => request === generation && token === getToken() && sessionId === getCurrentUser()?.id;
        const [profile, statistics, orders] = await Promise.allSettled([
            apiFetch("/api/auth/profile", { signal: controller.signal }),
            apiFetch("/api/dashboard/me", { signal: controller.signal }),
            apiFetch("/api/pedidos", { signal: controller.signal })
        ]);
        if (request !== generation) return;
        if (!getToken()) {
            expired();
            return;
        }
        if (!current()) {
            clear();
            tracking.setAttribute("aria-busy", "false");
            trackingStatus.textContent = "La sesión cambió. Vuelve a cargar tus pedidos.";
            identity?.setAttribute("aria-busy", "false");
            state("error", "La sesión cambió. Vuelve a cargar tu información.");
            return;
        }
        let invalidIdentity = false;
        if (profile.status === "fulfilled") {
            const verified = profile.value.usuario;
            const id = Number(verified?.id);
            invalidIdentity = !Number.isSafeInteger(id) || id < 1 ||
                Number(verified?.rol_id ?? verified?.rol) !== 2 ||
                (sessionId != null && Number(sessionId) !== id) ||
                typeof verified?.nombre !== "string" || !verified.nombre.trim();
            if (!invalidIdentity) {
                actualizarUsuarioSesion({ ...user, ...verified });
                for (const field of names) text(field, verified.nombre);
                const firstName = verified.nombre.trim().split(/\s+/u)[0].toLocaleLowerCase("es");
                const displayName = firstName.replace(/(^|[-’'])(\p{L})/gu, (_, separator, letter) =>
                    separator + letter.toLocaleUpperCase("es"));
                text("bienvenida", "¡Hola, " + displayName + "!");
                if (identityStatus) identityStatus.textContent = "";
            }
        }
        if (profile.status === "rejected" || invalidIdentity) {
            if (identityStatus) identityStatus.textContent = "No se pudo verificar tu identidad. Vuelve a cargar la página.";
        }
        if (identityStatus) identityStatus.hidden = false;
        identity?.setAttribute("aria-busy", "false");
        tracking.setAttribute("aria-busy", "false");
        if (!invalidIdentity && orders.status === "fulfilled" && Array.isArray(orders.value.pedidos)) {
            showLatestOrder([...orders.value.pedidos].sort((a, b) => new Date(b.fecha) - new Date(a.fecha) || b.id - a.id));
        } else {
            if (invalidIdentity || orders.reason?.status === 403) tracking.replaceChildren();
            trackingStatus.textContent = "No se pudo verificar el seguimiento de tus pedidos.";
        }
        if (invalidIdentity) {
            state("error", "No se pudo verificar que la información corresponda a tu sesión.");
            return;
        }
        if (statistics.status === "rejected") {
            state("error", "No se pudo cargar tu resumen. " + statistics.reason.message);
            return;
        }
        const data = statistics.value.estadisticas;
        const counts = [data?.pedidos, data?.formulas, data?.pedidosActivos];
        if (!counts.every(value => Number.isSafeInteger(value) && value >= 0)) {
            state("error", "El servidor no devolvió un resumen válido. Vuelve a cargar la página.");
            return;
        }
        fields.forEach((id, index) => text(id, String(counts[index])));
        const empty = counts.every(value => value === 0);
        if (profile.status === "rejected") {
            state("error", "Resumen cargado, pero no se pudo verificar tu identidad. Vuelve a cargar la página.");
            return;
        }
        state(empty ? "empty" : "loaded", empty ? "Todavía no tienes pedidos ni fórmulas registradas." : counts[2] === 0 ? "No tienes pedidos activos." : "");
    }
    load();
    window.setInterval(() => { if (!document.hidden) void load(true); }, 15000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) void load(true); });
    window.addEventListener("pageshow", event => { if (event.persisted) load(); });
    window.addEventListener("storage", event => {
        if (event.key === null || ["saludclick_token", "saludclick_user"].includes(event.key)) load();
    });
    window.addEventListener("pagehide", () => {
        generation++;
        controller?.abort();
        clear();
    });
});
