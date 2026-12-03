import { checkAuthGuard, getCurrentUser, getToken, actualizarUsuarioSesion, logout } from "./auth.js";
import { apiFetch } from "./api.js";
import { estadoSolicitudFormula } from "./pedido-temporal.js";

if (checkAuthGuard()) document.addEventListener("DOMContentLoaded", () => {
    const summary = document.querySelector(".dashboard-stats");
    const status = document.getElementById("dashboardEstado");
    const identity = document.querySelector(".dashboard-user");
    const identityStatus = document.getElementById("dashboardIdentidadEstado");
    const fields = ["totalPedidos", "totalFormulas", "pedidosActivos"];
    const names = ["nombreUsuarioTop"];
    const tracking = document.getElementById("patientTracking");
    const trackingStatus = document.getElementById("patientTrackingStatus");
    const stages = ["Recibido", "Preparado", "Enviado", "Entregado"];
    document.getElementById("logout").addEventListener("click", logout);

    function showLatestOrder(orders) {
        const order = orders[0];
        trackingStatus.textContent = order ? "" : "Todavía no tienes pedidos para seguir.";
        if (!order) return;
        const legacy = { PENDIENTE: "Recibido", APROBADA: "Recibido", PREPARANDO: "En preparación",
            LISTA: "Preparado", ENTREGADA: "Entregado", CANCELADA: "Cancelado" };
        const status = order.solo_formula ? estadoSolicitudFormula(order.estado_dispensacion) : legacy[order.estado];
        const title = document.createElement("p");
        title.textContent = `Pedido #${order.id} · ${status || "Estado por confirmar"}`;
        tracking.append(title);
        const index = stages.indexOf(status);
        if (index < 0) return;
        const progress = document.createElement("ol");
        progress.className = "role-progress";
        progress.setAttribute("aria-label", "Etapas del pedido");
        stages.forEach((stage, position) => {
            const step = document.createElement("li");
            step.textContent = stage;
            step.toggleAttribute("data-reached", position <= index);
            if (position === index) step.setAttribute("aria-current", "step");
            progress.append(step);
        });
        tracking.append(progress);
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
        text("bienvenida", "Bienvenido");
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
    async function load() {
        const request = ++generation;
        controller?.abort();
        controller = new AbortController();
        clear();
        const token = getToken();
        const user = getCurrentUser();
        if (!token) {
            expired();
            checkAuthGuard();
            return;
        }
        if (!checkAuthGuard()) return;
        state("loading", "Cargando información...");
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
                text("bienvenida", "¡Bienvenido, " + verified.nombre + "!");
                if (identityStatus) identityStatus.textContent = "Sesión iniciada como";
            }
        }
        if (profile.status === "rejected" || invalidIdentity) {
            if (identityStatus) identityStatus.textContent = "No se pudo verificar tu identidad. Vuelve a cargar la página.";
        }
        if (identityStatus) identityStatus.hidden = false;
        identity?.setAttribute("aria-busy", "false");
        tracking.setAttribute("aria-busy", "false");
        if (profile.status === "fulfilled" && !invalidIdentity && orders.status === "fulfilled" && Array.isArray(orders.value.pedidos)) {
            showLatestOrder([...orders.value.pedidos].sort((a, b) => new Date(b.fecha) - new Date(a.fecha) || b.id - a.id));
        } else {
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
        state(empty ? "empty" : "loaded", empty ? "Todavía no tienes pedidos ni fórmulas registradas." : "");
    }
    load();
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
