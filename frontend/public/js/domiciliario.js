import { checkAuthGuard } from "./auth.js";
import { apiFetch } from "./api.js";
import { montarPerfil } from "./domiciliario-perfil.js";

const byId = id => document.getElementById(id);
const element = (tag, content, className) => {
    const node = document.createElement(tag);
    if (content) node.textContent = content;
    if (className) node.className = className;
    return node;
};
const button = (label, action, className) => {
    const node = element("button", label, className);
    node.type = "button";
    node.addEventListener("click", action);
    return node;
};
const pedidoUrl = visita => "/api/dispensacion/solicitudes/" + visita.solicitud_id;

if (checkAuthGuard()) {
    const estado = byId("visitasEstado");
    const lista = byId("visitas");
    const refresh = byId("actualizarVisitas");
    const filtros = byId("filtrosHistorial");
    const dialog = byId("capturaEntrega");
    const video = dialog.querySelector("video");
    const preview = dialog.querySelector("img");
    const form = byId("enviarCaptura");
    const send = form.querySelector('[type="submit"]');
    const openCamera = byId("abrirCamara");
    const take = byId("tomarFoto");
    const repeat = byId("repetirFoto");
    const cancel = byId("cancelarCaptura");
    const captureStatus = byId("capturaEstado");
    const proof = byId("verComprobante");
    const proofContent = proof.querySelector("div");
    const proofStatus = proof.querySelector('[role="status"]');
    const standalone = byId("evidenciaIndependiente");
    const standaloneFile = standalone.elements.evidencia;
    const standalonePreview = byId("previsualizarIndependiente");
    const standaloneSend = standalone.querySelector('[type="submit"]');
    const standaloneStatus = standalone.querySelector('[role="status"]');
    const cargarPerfil = montarPerfil(byId("perfil"));
    let page = 1;
    let historyFilters = new URLSearchParams();
    let stream, cameraRequest, session, photo, proofUrl, proofRequest;
    let sending = false;
    let standaloneKey;

    const validStandalone = file => file?.size > 0 && file.size <= 5242880 && /\.(pdf|jpe?g|png)$/i.test(file.name);
    standaloneFile.addEventListener("change", () => {
        standaloneKey = undefined;
        const file = standaloneFile.files[0];
        standalonePreview.disabled = standaloneSend.disabled = !validStandalone(file);
        standaloneStatus.textContent = standaloneSend.disabled && file ? "Elige un PDF, JPG o PNG de hasta 5 MB." : "";
    });
    standalonePreview.addEventListener("click", () => {
        const file = standaloneFile.files[0];
        if (!validStandalone(file)) return;
        const mime = /\.pdf$/i.test(file.name) ? "application/pdf" : /\.png$/i.test(file.name) ? "image/png" : "image/jpeg";
        const url = URL.createObjectURL(new Blob([file], { type: mime }));
        window.open(url, "_blank", "noopener,noreferrer");
        setTimeout(() => URL.revokeObjectURL(url), 60000);
    });
    standalone.addEventListener("submit", async event => {
        event.preventDefault();
        const file = standaloneFile.files[0];
        if (standaloneSend.disabled || !validStandalone(file)) return;
        standaloneFile.disabled = standalonePreview.disabled = standaloneSend.disabled = true;
        standaloneStatus.textContent = "Enviando evidencia…";
        try {
            const contenido = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result).split(",")[1]);
                reader.onerror = () => reject(new Error("No se pudo leer el archivo."));
                reader.readAsDataURL(file);
            });
            standaloneKey ||= crypto.randomUUID();
            const { datos } = await apiFetch("/api/dispensacion/evidencias-sin-pedido", {
                method: "POST", headers: { "Idempotency-Key": standaloneKey },
                signal: AbortSignal.timeout(30000), body: JSON.stringify({ nombre: file.name, contenido })
            });
            if (datos?.sin_pedido !== true) throw new Error("El servidor no confirmó la evidencia independiente.");
            standalone.reset();
            standaloneKey = undefined;
            standaloneStatus.textContent = "Evidencia sin pedido asociado enviada.";
        } catch (error) {
            standaloneStatus.textContent = error.message;
        } finally {
            standaloneFile.disabled = false;
            standalonePreview.disabled = standaloneSend.disabled = !validStandalone(standaloneFile.files[0]);
        }
    });

    function mostrarSeccion() {
        const sections = [...lista.querySelectorAll(".courier-view")];
        const requested = location.hash.slice(1);
        const selected = sections.find(section => section.id === requested) || sections[0];
        if (session && selected.id !== session.seccion) cerrarCaptura();
        if (selected.id === "perfil") void cargarPerfil();
        for (const section of sections) section.hidden = section !== selected;
        for (const link of document.querySelectorAll("#roleSidebar nav a")) {
            if (link.hash === "#" + selected.id) link.setAttribute("aria-current", "page");
            else link.removeAttribute("aria-current");
        }
    }

    async function operar(visita, accion, extra, key) {
        const request = new AbortController();
        const timeout = setTimeout(() => request.abort(), 30000);
        try {
            return await apiFetch(pedidoUrl(visita) + "/etapas/" + accion, {
                method: "POST",
                headers: { "Idempotency-Key": key },
                signal: request.signal,
                body: JSON.stringify({ visita_id: visita.visita_id, ...extra })
            });
        } finally { clearTimeout(timeout); }
    }

    function accionDeVisita(visita, accion, extra, control) {
        const intent = "saludclick:visita:" + visita.visita_id + ":" + accion + ":" + (extra.resultado || "");
        const key = sessionStorage.getItem(intent) || crypto.randomUUID();
        sessionStorage.setItem(intent, key);
        control.disabled = true;
        return operar(visita, accion, extra, key).then(() => {
            sessionStorage.removeItem(intent);
            if (accion === "INICIAR_VISITA") location.hash = "enCamino";
            return cargar(accion === "INICIAR_VISITA" ? "Entrega iniciada." : "Resultado registrado.");
        }).catch(error => { estado.textContent = error.message; })
            .finally(() => { control.disabled = false; });
    }

    function resultadoAlternativo(visita) {
        const details = element("details");
        const form = element("form", null, "courier-actions");
        const label = element("label", "Motivo");
        const select = element("select");
        select.required = true;
        select.add(new Option("Selecciona el motivo", ""));
        for (const [value, name] of [
            ["AUSENCIA", "Ausencia"], ["RECHAZO", "Rechazo"],
            ["DIRECCION_INCORRECTA", "Dirección incorrecta"], ["DEVOLUCION", "Devolución"]
        ]) select.add(new Option(name, value));
        const submit = element("button", "Registrar resultado");
        label.append(select);
        form.append(label, submit);
        details.append(element("summary", "Registrar visita sin entrega"), form);
        form.addEventListener("submit", event => {
            event.preventDefault();
            void accionDeVisita(visita, "RESULTADO_VISITA", { resultado: select.value }, submit);
        });
        return details;
    }

    function tarjeta(visita) {
        const card = element("article", null, "ad-card courier-card");
        const expired = Date.parse(visita.vence_at) <= Date.now();
        const status = expired ? "Vencida" : visita.iniciada ? "En camino" : "Asignada";
        const badge = element("span", status, "courier-status");
        badge.dataset.status = expired ? "expired" : visita.iniciada ? "travel" : "assigned";
        card.append(element("h2", "Pedido #" + visita.solicitud_id), badge);
        if (visita.destinatario) card.append(element("p", visita.destinatario, "courier-recipient"));
        if (visita.direccion) card.append(element("p", visita.direccion));
        const actions = element("div", null, "courier-actions");
        if (visita.direccion) {
            const map = element("a", "Abrir navegación");
            map.className = "courier-link";
            map.href = "https://www.google.com/maps/dir/?api=1&destination=" + encodeURIComponent(visita.direccion);
            map.referrerPolicy = "no-referrer";
            map.target = "_blank";
            map.rel = "noopener noreferrer";
            actions.append(map);
        }
        if (visita.iniciada) {
            if (!expired && visita.puede_finalizar) {
                actions.append(button("Finalizar entrega", () => prepararCamara(visita), "ad-primary"));
            }
            if (!expired && !visita.puede_finalizar) card.append(element("p", "Pendiente de confirmación del paciente."));
            card.append(actions, resultadoAlternativo(visita));
        } else {
            if (!expired) actions.append(button("Iniciar entrega", event =>
                accionDeVisita(visita, "INICIAR_VISITA", {}, event.currentTarget), "ad-primary"));
            card.append(actions);
        }
        return card;
    }

    function liberarCamara() {
        cameraRequest?.abort();
        cameraRequest = undefined;
        stream?.getTracks().forEach(track => track.stop());
        stream = undefined;
        video.srcObject = null;
        video.hidden = true;
        take.hidden = true;
    }

    function borrarFoto() {
        photo = undefined;
        preview.removeAttribute("src");
        preview.hidden = repeat.hidden = send.disabled = true;
    }

    function mensajeCamara(error) {
        switch (error.name) {
            case "NotAllowedError": return "Permiso de cámara rechazado. Habilítalo en los ajustes del navegador y vuelve a intentar.";
            case "SecurityError": return "El navegador tiene bloqueada la cámara para este sitio. Revisa los permisos y vuelve a intentar.";
            case "NotFoundError": return "El dispositivo no tiene una cámara disponible.";
            case "NotReadableError":
            case "AbortError": return "La cámara no está disponible. Cierra otras aplicaciones que la estén usando.";
            default: return error.message;
        }
    }

    function prepararCamara(visita) {
        if (sending) return;
        const prueba = !visita;
        session = { visita, prueba, seccion: prueba ? "ayuda" : "enCamino" };
        byId("capturaTitulo").textContent = prueba ? "Probar cámara" : "Fotografía de entrega";
        byId("capturaIndicacion").textContent = prueba
            ? "La foto es temporal y se descarta al cerrar esta ventana."
            : "Fotografía solo el paquete. Evita rostros, documentos, fórmulas y etiquetas con datos personales.";
        form.elements.cedula.disabled = prueba;
        form.elements.cedula.closest("label").hidden = prueba;
        send.hidden = prueba;
        cancel.textContent = prueba ? "Cerrar prueba" : "Cancelar";
        dialog.showModal();
        void abrirCamara();
    }

    async function abrirCamara() {
        if (!navigator.mediaDevices?.getUserMedia) {
            captureStatus.textContent = "La cámara requiere un navegador compatible y una conexión HTTPS.";
            return;
        }
        const current = session;
        if (!current || cameraRequest || document.visibilityState === "hidden") return;
        const request = new AbortController();
        cameraRequest = request;
        openCamera.disabled = true;
        openCamera.hidden = false;
        captureStatus.textContent = "Solicitando acceso a la cámara…";
        try {
            let media;
            try {
                media = await navigator.mediaDevices.getUserMedia({
                    audio: false, video: { facingMode: { ideal: "environment" } }
                });
            } catch (error) {
                if (request.signal.aborted || !["OverconstrainedError", "ConstraintNotSatisfiedError"].includes(error.name)) throw error;
                media = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
            }
            if (request.signal.aborted || document.visibilityState === "hidden") {
                media.getTracks().forEach(track => track.stop());
                return;
            }
            stream = media;
            for (const track of media.getVideoTracks()) {
                track.addEventListener("ended", () => {
                    if (stream !== media) return;
                    liberarCamara();
                    openCamera.hidden = openCamera.disabled = false;
                    captureStatus.textContent = "La cámara se desconectó. Vuelve a abrirla para tomar la fotografía.";
                }, { once: true });
            }
            video.muted = true;
            video.srcObject = stream;
            video.hidden = false;
            await video.play();
            if (request.signal.aborted) return;
            if (!current.prueba) {
                captureStatus.textContent = "Preparando la sesión de captura…";
                const timeout = setTimeout(() => request.abort(), 15000);
                try {
                    const { datos } = await apiFetch(pedidoUrl(current.visita) + "/captura", {
                        method: "POST", signal: request.signal,
                        body: JSON.stringify({ visita_id: current.visita.visita_id })
                    });
                    current.token = datos.captura;
                } finally { clearTimeout(timeout); }
                if (request.signal.aborted) return;
            }
            take.hidden = false;
            openCamera.hidden = true;
            captureStatus.textContent = "";
        } catch (error) {
            if (cameraRequest !== request) return;
            const mensaje = stream && error.name === "NotAllowedError"
                ? "No se pudo reproducir la vista de la cámara. Pulsa Abrir cámara para volver a intentar."
                : mensajeCamara(error);
            liberarCamara();
            openCamera.disabled = false;
            captureStatus.textContent = mensaje;
        } finally {
            if (cameraRequest === request) {
                cameraRequest = undefined;
                openCamera.disabled = false;
            }
        }
    }

    function fotografiar() {
        if (!session || !stream || video.readyState < 2 || !video.videoWidth || !video.videoHeight ||
            !stream.getVideoTracks().some(track => track.readyState === "live" && !track.muted)) {
            captureStatus.textContent = "La cámara aún no tiene una imagen disponible. Espera un momento y vuelve a intentar.";
            return;
        }
        const current = session;
        const canvas = document.createElement("canvas");
        const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
        try {
            canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
            const dataUrl = canvas.toDataURL("image/jpeg", 0.9);
            const content = dataUrl.split(",")[1];
            const size = content ? content.length * 3 / 4 - (content.match(/=+$/)?.[0].length || 0) : 0;
            if (!dataUrl.startsWith("data:image/jpeg;base64,") || !size || size > 5 * 1024 * 1024) {
                throw new Error("No se pudo generar una fotografía JPEG de hasta 5 MiB. Vuelve a intentar.");
            }
            liberarCamara();
            preview.src = dataUrl;
            preview.hidden = repeat.hidden = false;
            if (!current.prueba) {
                photo = content;
                send.disabled = false;
                current.key = crypto.randomUUID();
            }
            captureStatus.textContent = "";
        } catch (error) {
            captureStatus.textContent = error.message;
        }
    }

    function cerrarCaptura() {
        session = undefined;
        liberarCamara();
        borrarFoto();
        form.reset();
        openCamera.hidden = openCamera.disabled = false;
        captureStatus.textContent = "";
        dialog.close();
    }

    openCamera.addEventListener("click", abrirCamara);
    byId("probarCamara").addEventListener("click", () => prepararCamara());
    take.addEventListener("click", fotografiar);
    repeat.addEventListener("click", () => {
        borrarFoto();
        void abrirCamara();
    });
    cancel.addEventListener("click", cerrarCaptura);
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden || !session || (!stream && !cameraRequest)) return;
        liberarCamara();
        openCamera.hidden = openCamera.disabled = false;
        captureStatus.textContent = "La cámara se cerró al salir de la aplicación. Pulsa Abrir cámara para continuar.";
    });
    dialog.addEventListener("cancel", event => {
        event.preventDefault();
        if (!sending) cerrarCaptura();
    });
    form.addEventListener("submit", async event => {
        event.preventDefault();
        if (session?.prueba || !photo || sending || !form.elements.cedula.value.trim()) return;
        const current = session;
        sending = send.disabled = repeat.disabled = cancel.disabled = true;
        captureStatus.textContent = "Guardando evidencia…";
        try {
            await operar(current.visita, "RESULTADO_VISITA", {
                resultado: "ENTREGADA", cedula: form.elements.cedula.value.trim(), captura: current.token,
                comprobante: { nombre: "evidencia-entrega.jpg", contenido: photo }
            }, current.key);
            if (session !== current) {
                await cargar("Entrega confirmada.");
                return;
            }
            cerrarCaptura();
            historyFilters = new URLSearchParams();
            filtros.reset();
            page = 1;
            location.hash = "completadas";
            await cargar("Entrega confirmada. La evidencia guardada está disponible en el historial.");
        } catch (error) {
            if (session === current) captureStatus.textContent = error.status === 409 && error.message.includes("sesión de cámara")
                ? "La sesión de cámara venció o ya no es válida. Pulsa Repetir captura para continuar."
                : error.message;
        } finally {
            sending = repeat.disabled = cancel.disabled = false;
            send.disabled = !photo;
        }
    });

    async function mostrarEvidencia(visita) {
        const request = new AbortController();
        proofRequest = request;
        proofStatus.textContent = "Consultando evidencia…";
        proof.showModal();
        try {
            const blob = await apiFetch(pedidoUrl(visita) + "/adjuntos/" + visita.comprobante_id + "?tipo=comprobante",
                { signal: request.signal }, "blob");
            if (proofRequest !== request) return;
            if (!["image/jpeg", "image/png", "application/pdf"].includes(blob.type)) {
                throw new Error("Formato de evidencia no disponible.");
            }
            proofUrl = URL.createObjectURL(blob);
            if (blob.type === "application/pdf") {
                const link = element("a", "Abrir comprobante PDF");
                link.href = proofUrl;
                link.target = "_blank";
                link.rel = "noopener noreferrer";
                proofContent.append(link);
            } else {
                const image = element("img");
                image.alt = "Fotografía de evidencia del pedido " + visita.solicitud_id;
                image.src = proofUrl;
                proofContent.append(image);
            }
            proofStatus.textContent = "";
        } catch (error) {
            if (proofRequest === request) proofStatus.textContent = error.message;
        }
    }

    proof.addEventListener("close", () => {
        proofRequest?.abort();
        proofRequest = undefined;
        if (proofUrl) URL.revokeObjectURL(proofUrl);
        proofUrl = undefined;
        proofContent.replaceChildren();
    });
    window.addEventListener("pagehide", () => {
        if (dialog.open) cerrarCaptura();
        if (proof.open) proof.close();
    });

    function tarjetaCompletada(delivery) {
        const card = element("article", null, "ad-card courier-card");
        const date = element("time", new Date(delivery.fecha).toLocaleString("es-CO"));
        date.dateTime = delivery.fecha;
        const badge = element("span", delivery.estado === "PARCIAL" ? "Parcial" : "Entregada", "courier-status");
        badge.dataset.status = delivery.estado === "PARCIAL" ? "travel" : "complete";
        card.append(element("h2", "Pedido #" + delivery.solicitud_id), badge, date);
        if (delivery.destinatario) card.append(element("p", delivery.destinatario, "courier-recipient"));
        card.append(button("Ver evidencia", () => mostrarEvidencia(delivery)));
        return card;
    }

    function mostrarGrupo(id, cards, emptyMessage) {
        byId(id).replaceChildren(...(cards.length ? cards : [element("p", emptyMessage, "ad-card courier-empty")]));
    }

    let currentLoad;
    async function cargar(message = "") {
        currentLoad?.abort();
        const request = new AbortController();
        currentLoad = request;
        refresh.disabled = true;
        lista.setAttribute("aria-busy", "true");
        estado.textContent = message || "Consultando tus entregas…";
        const timeout = setTimeout(() => request.abort(), 15000);
        try {
            const query = new URLSearchParams(historyFilters);
            query.set("resumen", "1");
            query.set("pagina", page);
            const { datos } = await apiFetch("/api/dispensacion/mis-visitas?" + query,
                { signal: request.signal });
            if (currentLoad !== request) return;
            for (const metric of lista.querySelectorAll("[data-visitas-metrica]")) {
                metric.textContent = datos.resumen[metric.dataset.visitasMetrica] ?? "—";
            }
            mostrarGrupo("visitasAsignadas", datos.visitas.filter(visita => !visita.iniciada).map(tarjeta), "No tienes entregas asignadas.");
            mostrarGrupo("visitasEnCamino", datos.visitas.filter(visita => visita.iniciada).map(tarjeta), "No tienes entregas en camino.");
            mostrarGrupo("visitasCompletadas", datos.completadas.map(tarjetaCompletada), "No hay entregas que coincidan con la búsqueda.");
            byId("paginasHistorial").hidden = datos.paginas < 2 && page === 1;
            byId("paginaActual").textContent = "Página " + page + " de " + Math.max(datos.paginas, 1);
            byId("paginaAnterior").disabled = page === 1;
            byId("paginaSiguiente").disabled = page >= datos.paginas;
            lista.hidden = false;
            estado.textContent = message;
        } catch (error) {
            if (currentLoad !== request) return;
            if (error.status === 403) lista.hidden = true;
            estado.textContent = [message, error.message].filter(Boolean).join(" ");
        } finally {
            clearTimeout(timeout);
            if (currentLoad === request) {
                lista.setAttribute("aria-busy", "false");
                refresh.disabled = false;
            }
        }
    }

    filtros.addEventListener("submit", event => {
        event.preventDefault();
        historyFilters = new URLSearchParams(new FormData(filtros));
        historyFilters.set("buscar", historyFilters.get("buscar").trim());
        page = 1;
        void cargar();
    });
    byId("paginaAnterior").addEventListener("click", () => { page--; void cargar(); });
    byId("paginaSiguiente").addEventListener("click", () => { page++; void cargar(); });
    refresh.addEventListener("click", () => cargar());
    addEventListener("hashchange", mostrarSeccion);
    mostrarSeccion();
    void cargar();
}
