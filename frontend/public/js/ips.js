import { checkAuthGuard, logout } from "./auth.js";
import { apiFetch } from "./api.js";

function iniciarConsultaIps(section) {
    const form = section.querySelector("form");
    const status = section.querySelector('[role="status"]');
    const table = section.querySelector("tbody");
    const pagination = section.querySelector("nav");
    const previous = pagination?.querySelector("[data-ips-anterior]");
    const next = pagination?.querySelector("[data-ips-siguiente]");
    const fields = [...section.querySelectorAll("[data-ips-campo]")].map(th => th.dataset.ipsCampo);
    const affiliate = section.dataset.ipsConsulta === "afiliados";
    const details = affiliate ? section.querySelector("dialog") : null;
    const pageLabel = affiliate ? section.querySelector("[data-ips-pagina]") : null;
    const date = new Intl.DateTimeFormat("es-CO", { dateStyle: "short", timeStyle: "short", timeZone: "America/Bogota" });
    let filters = new URLSearchParams();
    let page = 1;
    let pending;
    let detailRequest;

    if (details) details.addEventListener("close", () => detailRequest?.abort());

    async function showDetails(id) {
        detailRequest?.abort();
        const request = new AbortController();
        detailRequest = request;
        const note = details.querySelector('[role="status"]');
        const list = details.querySelector("dl");
        list.replaceChildren();
        note.textContent = "Consultando…";
        details.showModal();
        try {
            const params = new URLSearchParams({ ficha: id });
            const { datos } = await apiFetch("/api/ips/consulta/afiliados?" + params, { signal: request.signal });
            if (request.signal.aborted) return;
            for (const [field, label] of Object.entries({
                paciente: "Afiliado", tipo_documento: "Tipo de documento", cedula: "Documento",
                fecha_nacimiento: "Fecha de nacimiento", telefono: "Teléfono", correo: "Correo",
                direccion: "Dirección", ciudad: "Ciudad", regimen: "Régimen",
                eps: "EPS", estado: "Estado", cuenta: "Cuenta"
            })) {
                const term = document.createElement("dt");
                const value = document.createElement("dd");
                term.textContent = label;
                value.textContent = datos.ficha[field] || "—";
                list.append(term, value);
            }
            note.textContent = "";
        } catch (error) {
            if (!request.signal.aborted) note.textContent = error.message;
        }
    }

    function updateFilter(select, options, selected) {
        select.replaceChildren(select.options[0], ...options.map(([value, label]) => new Option(label, value)));
        select.value = selected || "";
    }

    async function load(target = page) {
        pending?.abort();
        const request = new AbortController();
        pending = request;
        status.textContent = "Consultando…";
        if (pagination) pagination.hidden = true;
        table.replaceChildren();
        try {
            const params = new URLSearchParams(filters);
            params.set("pagina", target);
            const { datos } = await apiFetch(`/api/ips/consulta/${section.dataset.ipsConsulta}?${params}`, { signal: request.signal });
            if (pending !== request) return;
            for (const row of datos.filas) {
                const tr = table.insertRow();
                for (const field of fields) {
                    const cell = tr.insertCell();
                    if (field === "ficha") {
                        const button = document.createElement("button");
                        button.type = "button";
                        button.textContent = "Ver ficha";
                        button.addEventListener("click", () => void showDetails(row.id));
                        cell.append(button);
                        continue;
                    }
                    let value = row[field];
                    if (section.dataset.ipsConsulta === "farmacias") {
                        if (field === "eps" && value === "EPS VidaPlena") value = "IPS VidaPlena";
                        if (field === "ciudad" && row.farmacia === "Farmacia VidaSalud") value = "Medellín";
                    }
                    cell.textContent = value != null && field === "fecha" ? date.format(new Date(value)) : (value ?? "—");
                }
            }
            page = affiliate ? datos.pagina : target;
            if (affiliate) {
                updateFilter(form.elements.eps, datos.eps.map(row => [row.id, row.nombre]), filters.get("eps"));
                updateFilter(form.elements.estado, datos.estados.map(state => [state, state]), filters.get("estado"));
                pageLabel.textContent = `Página ${page} de ${datos.paginas}`;
            }
            if (pagination) {
                previous.disabled = page === 1;
                next.disabled = !datos.siguiente;
                pagination.hidden = previous.disabled && next.disabled;
            }
            status.textContent = affiliate ? `Total de afiliados: ${datos.total}`
                : datos.filas.length ? "" : "No hay resultados para esta consulta.";
        } catch (error) {
            if (pending === request) status.textContent = error.message;
        }
    }

    form?.addEventListener("submit", event => {
        event.preventDefault();
        filters = new URLSearchParams(new FormData(form));
        void load(1);
    });
    previous?.addEventListener("click", () => void load(page - 1));
    next?.addEventListener("click", () => void load(page + 1));
    return {
        load,
        clear() {
            pending?.abort();
            pending = undefined;
            detailRequest?.abort();
            if (details?.open) details.close();
            table.replaceChildren();
            status.textContent = "";
            if (pagination) pagination.hidden = true;
        }
    };
}

function iniciarInicio() {
    const home = document.getElementById("ipsInicio");
    const history = document.getElementById("historialEntregas");
    const inventario = document.getElementById("ips-inventario");
    const consultas = new Map([...document.querySelectorAll("[data-ips-consulta]")].filter(section => section.dataset.ipsConsulta !== "inventario")
        .map(section => [section, iniciarConsultaIps(section)]));
    const sections = [home, document.getElementById("ipsAutorizaciones"), document.getElementById("ipsSeguimiento"), history, ...consultas.keys(), inventario];
    const links = [...document.querySelectorAll("#roleSidebar nav a")];
    const metrics = document.getElementById("ipsResumen");
    const completed = metrics.querySelector('[data-ips-metrica="entregas"]');
    const notice = document.getElementById("ipsResumenAviso");
    const activity = document.getElementById("ipsActividad");
    const status = document.getElementById("ipsActividadEstado");
    const events = { authorizations: [], deliveries: [] };
    const errors = { authorizations: "", deliveries: "" };
    const date = new Intl.DateTimeFormat("es-CO", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Bogota" });
    let deliveriesLoading = false;
    let authorizationLoading = true;
    let access = false;
    const inventoryForm = inventario.querySelector("#ipsInventarioFiltros");
    const inventoryStatus = inventario.querySelector("#ipsInventarioEstado");
    async function loadInventory() {
        if (!access || inventario.hidden) return;
        const params = new URLSearchParams(new FormData(inventoryForm));
        try {
            const { datos } = await apiFetch(`/api/ips/inventario?${params}`);
            for (const [key, value] of Object.entries(datos)) {
                const target = inventario.querySelector(`[data-inventario-indicador="${key}"]`);
                if (target) target.textContent = value;
            }
            inventario.querySelector("#ipsInventarioGrafico").replaceChildren(...datos.estados.map(row => {
                const line = document.createElement("p"); line.textContent = `${row.estado}: ${row.total}`; return line;
            }));
            inventoryStatus.textContent = "";
        } catch (error) { inventoryStatus.textContent = error.message; }
    }
    inventoryForm.addEventListener("submit", event => { event.preventDefault(); void loadInventory(); });
    setInterval(loadInventory, 60000);

    function render() {
        const loading = deliveriesLoading || authorizationLoading;
        metrics.setAttribute("aria-busy", String(loading));
        notice.textContent = Object.values(errors).filter(Boolean).join(" ");
        const recent = Object.values(events).flat().sort((a, b) => new Date(b.fecha) - new Date(a.fecha)).slice(0, 6);
        activity.replaceChildren(...recent.map(event => {
            const item = document.createElement("li");
            const time = document.createElement("time");
            time.dateTime = event.fecha;
            time.textContent = date.format(new Date(event.fecha));
            item.append(event.title, time);
            return item;
        }));
        status.textContent = loading ? "Consultando actividad…" : recent.length ? ""
            : notice.textContent ? "La actividad disponible es insuficiente para mostrar resultados." : "Aún no hay actividad reciente.";
    }

    async function loadDeliveries() {
        if (deliveriesLoading) return;
        deliveriesLoading = true;
        render();
        try {
            const { datos } = await apiFetch("/api/dispensacion/entregas?pagina=1");
            if (!access) return;
            completed.textContent = datos.total;
            events.deliveries = datos.entregas.map(row => ({
                title: `Entrega confirmada · Solicitud #${row.solicitud_id}`, fecha: row.fecha
            }));
            errors.deliveries = "";
        } catch (error) {
            completed.textContent = "—";
            events.deliveries = [];
            errors.deliveries = `Entregas: ${error.message}`;
        } finally {
            deliveriesLoading = false;
            render();
        }
    }

    function navigate(focus = false) {
        const active = sections.find(section => `#${section.id}` === location.hash) || home;
        for (const section of sections) section.hidden = section !== active;
        for (const link of links) {
            if (link.pathname === location.pathname && (link.hash || `#${home.id}`) === `#${active.id}`) link.setAttribute("aria-current", "page");
            else link.removeAttribute("aria-current");
        }
        if (access && active === home) void loadDeliveries();
        if (access && active === inventario) void loadInventory();
        if (access) void consultas.get(active)?.load();
        if (focus) {
            active.focus({ preventScroll: true });
            active.scrollIntoView({ block: "start" });
        }
    }

    history.tabIndex = -1;
    for (const link of links) {
        if (link.pathname !== location.pathname || !link.hash) continue;
        link.addEventListener("click", event => {
            if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            const target = sections.find(section => `#${section.id}` === link.hash);
            if (!target) return;
            event.preventDefault();
            if (location.hash !== link.hash) location.hash = link.hash;
            else navigate(true);
        });
    }
    window.addEventListener("hashchange", () => navigate(true));
    navigate();
    return {
        setAccess(allowed) {
            access = allowed;
            if (!allowed) {
                for (const consulta of consultas.values()) consulta.clear();
                completed.textContent = "—";
                events.deliveries = [];
                errors.deliveries = "";
            }
            navigate();
        },
        authorizations(data, error) {
            authorizationLoading = false;
            errors.authorizations = error ? `Autorizaciones: ${error.message}` : "";
            for (const metric of metrics.querySelectorAll('[data-ips-metrica]:not([data-ips-metrica="entregas"])')) {
                metric.textContent = data?.resumen?.[metric.dataset.ipsMetrica] ?? "—";
            }
            events.authorizations = (data?.historial || []).map(row => ({
                title: `Autorización enviada · Solicitud #${row.solicitud_id}`, fecha: row.autorizacion_fecha
            }));
            render();
        }
    };
}

function iniciarAutorizaciones(home) {
    const section=document.getElementById("ipsAutorizaciones");
    const search=document.getElementById("ipsBuscarPaciente");
    const form=document.getElementById("ipsEnviarAutorizacion");
    const notice=document.getElementById("ipsAutorizacionAviso");
    const table=document.getElementById("ipsHistorialAutorizaciones");
    const older=document.getElementById("ipsMasAutorizaciones");
    const searchFields = document.getElementById("ipsBusquedaCampos");
    const sendFields = document.getElementById("ipsEnvioCampos");
    const patient = document.getElementById("ipsPacienteEncontrado");
    const select = form.elements.solicitud;
    const pdfName = document.getElementById("ipsPdfNombre");
    document.getElementById("ipsCargarPdf").addEventListener("click", () => form.elements.pdf.click());
    form.elements.pdf.addEventListener("change", () => {
        pdfName.textContent = form.elements.pdf.files[0]?.name || "Máximo 5 MB";
    });
    let page, attempt, busy=false, historyPaged=false;
    let options = [];
    let selectedPatient;
    let accessVersion = 0;

    function showPatient(row) {
        patient.hidden = !row;
        document.getElementById("ipsPacienteNombre").textContent = row ? `${row.nombre} ${row.apellido}` : "";
        document.getElementById("ipsPacienteDocumento").textContent = row
            ? [row.tipo_documento, row.cedula].filter(Boolean).join(" ")
            : "";
    }

    function resetSelection() {
        options = [];
        selectedPatient = undefined;
        form.reset();
        pdfName.textContent = "Máximo 5 MB";
        select.replaceChildren(new Option("Selecciona la solicitud", ""));
        sendFields.disabled = true;
        showPatient();
        attempt = undefined;
    }

    async function loadPending(version, before, anchor) {
        const query=before ? "?antes="+encodeURIComponent(before) : "";
        const {datos}=await apiFetch("/api/dispensacion/autorizaciones/pendientes"+query);
        if (version !== accessVersion || (anchor && anchor.parentNode!==table)) return;
        for (const record of datos.filas) {
            const row=document.createElement("tr");
            for (const value of [new Date(record.fecha).toLocaleString("es-CO"),
                `${record.paciente} · ${record.tipo_documento} ${record.cedula}`, "Pendiente de fórmula",
                record.farmacia,record.responsable,record.nombre]) row.insertCell().textContent=value;
            table.insertBefore(row,anchor??null);
        }
        if(datos.siguiente){
            const row=document.createElement("tr"), cell=row.insertCell(), button=document.createElement("button");
            cell.colSpan=6;
            button.type="button";
            button.textContent="Más autorizaciones pendientes";
            button.addEventListener("click",()=>void run(()=>loadPending(version,datos.siguiente,row)));
            cell.append(button);
            table.insertBefore(row,anchor??null);
        }
        anchor?.remove();
    }

    async function load({buscar="",antes}={}) {
        const version = accessVersion;
        const params=new URLSearchParams();
        if(buscar)params.set("buscar",buscar);
        if(antes)params.set("antes",antes);
        else if(!buscar)params.set("resumen","1");
        const {datos}=await apiFetch("/api/dispensacion/autorizaciones?"+params);
        if (version !== accessVersion) return false;
        if (datos.resumen) home.authorizations(datos);
        if(!antes)table.replaceChildren();
        if (!antes && !buscar) await loadPending(version);
        if (version !== accessVersion) return false;
        if (!antes && !table.rows.length && !datos.historial.length) {
            const empty = table.insertRow().insertCell();
            empty.colSpan = 6;
            empty.textContent = "Aún no hay autorizaciones enviadas.";
        }
        for(const row of datos.historial){
            const tr=table.insertRow();
            for(const value of [new Date(row.autorizacion_fecha).toLocaleString("es-CO"),
                `${row.paciente} · ${row.tipo_documento||""} ${row.cedula||""}`,`#${row.solicitud_id}`,row.farmacia,row.responsable]){
                tr.insertCell().textContent=value;
            }
            const action=tr.insertCell();
            if(row.estado==="DOCUMENTADA"){
                const link=document.createElement("a");
                link.href=`/pages/dispensacion.html?solicitud=${row.solicitud_id}`;
                link.textContent="Revisar medicamentos";
                action.append(link);
            }else action.textContent=({AUTORIZADA:"Autorización aceptada",ASIGNADA:"Medicamentos seleccionados",PREPARADA:"Preparada",EN_REPARTO:"En reparto",ENTREGADA:"Entregada",PARCIAL:"Entrega parcial",RECHAZADA:"Rechazada",CANCELADA:"Cancelada"})[row.estado]||"Validada";
        }
        page=datos.siguiente;
        historyPaged = Boolean(antes);
        older.hidden=!page;
        if (buscar) {
            if (datos.pacientes.length > 1) {
                notice.textContent = "Hay más de un paciente con esta cédula. Verifica la afiliación antes de continuar.";
                return true;
            }
            selectedPatient = datos.pacientes[0];
            options = datos.opciones.filter(row => row.afiliado_id === selectedPatient?.id);
            if (selectedPatient && !options.length) select.add(new Option("Enviar directamente a la farmacia asignada por la EPS", "directa"));
            for (const row of options) {
                select.add(new Option(`#${row.id} · ${row.farmacia}`, row.id));
            }
            if (selectedPatient && !options.length) select.value = "directa";
            showPatient(selectedPatient);
            sendFields.disabled = !selectedPatient;
            notice.textContent = selectedPatient
                ? (options.length ? "Selecciona la solicitud que corresponde al PDF, adjúntalo y establece su vigencia." : "Adjunta el PDF y establece su vigencia.")
                : "No hay un paciente con afiliación verificada para esta cédula.";
        }
        return true;
    }
    async function run(task) {
        if (busy) return;
        busy = true;
        section.setAttribute("aria-busy", "true");
        for (const button of section.querySelectorAll("button")) button.disabled = true;
        try { await task(); }
        catch (error) { notice.textContent = error.message; }
        finally {
            busy = false;
            section.setAttribute("aria-busy", "false");
            for (const button of section.querySelectorAll("button")) button.disabled = false;
        }
    }
    search.addEventListener("submit", event => {
        event.preventDefault();
        if (searchFields.disabled || busy) return;
        resetSelection();
        const buscar = search.elements.buscar.value.trim();
        if (!/^[A-Za-z0-9-]+$/.test(buscar)) {
            notice.textContent = "Introduce el número de documento del afiliado.";
            return;
        }
        notice.textContent = "Buscando solicitudes…";
        void run(() => load({ buscar }));
    });
    select.addEventListener("change", () => {
        showPatient(options.find(row => String(row.id) === select.value) || selectedPatient);
    });
    older.addEventListener("click",()=>void run(()=>load({antes:page})));
    form.addEventListener("change",()=>{attempt=undefined;});
    form.addEventListener("submit",event=>{
        event.preventDefault();
        if (sendFields.disabled) return;
        void run(async()=>{
            const file=form.elements.pdf.files[0];
            if(!file||!file.size||file.size>5242880||!/\.pdf$/i.test(file.name))throw new Error("Selecciona un PDF de hasta 5 MB.");
            const solicitud=form.elements.solicitud.value;
            const directa=solicitud==="directa";
            const option=options.find(row=>String(row.id)===solicitud && row.afiliado_id===selectedPatient?.id);
            if (!selectedPatient || (!directa && !option)) {
                throw new Error("Selecciona la solicitud que corresponde a este paciente.");
            }
            const vence_at=new Date(form.elements.vence_at.value).toISOString();
            attempt ||= {key:crypto.randomUUID()};
            const contenido=await new Promise((resolve,reject)=>{
                const reader=new FileReader();
                reader.onload=()=>resolve(String(reader.result).split(",")[1]);
                reader.onerror=()=>reject(new Error("No se pudo leer el PDF."));
                reader.readAsDataURL(file);
            });
            const endpoint=directa ? "/api/dispensacion/autorizaciones"
                : `/api/dispensacion/solicitudes/${solicitud}/etapas/ENVIAR_AUTORIZACION`;
            const receipt = await apiFetch(endpoint,{
                method:"POST",headers:{"Idempotency-Key":attempt.key},
                body:JSON.stringify({nombre:file.name,contenido,vence_at,
                    ...(directa?{afiliado_id:selectedPatient.id}:{paciente_id:option.paciente_id})})
            });
            const registered=directa?receipt.datos?.autorizacion_id:receipt.datos?.solicitud_id;
            if (receipt?.ok !== true || (directa?!registered:registered!==Number(solicitud)) ||
                receipt.datos?.estado !== "DOCUMENTADA") {
                throw new Error("El servidor no confirmó el registro de la autorización. Puedes reintentar el envío.");
            }
            resetSelection();
            notice.textContent=directa?"Autorización enviada a la farmacia asignada. Quedó pendiente de la fórmula."
                :`Autorización de la solicitud #${registered} enviada a la farmacia asignada.`;
            try { await load(); }
            catch { notice.textContent += " El historial se actualizará al consultar de nuevo."; }
        });
    });
    function refresh() {
        return run(async () => {
            try {
                if (await load()) {
                    if (searchFields.disabled) notice.textContent = "";
                    searchFields.disabled = false;
                }
            } catch (error) {
                home.authorizations(null, error);
                if ([403, 404].includes(error.status)) {
                    searchFields.disabled = true;
                    resetSelection();
                    table.replaceChildren();
                    older.hidden = true;
                }
                throw error;
            }
        });
    }
    window.setInterval(() => {
        if (!document.hidden && section.getClientRects().length && !searchFields.disabled && !busy && !historyPaged) {
            void refresh();
        }
    }, 15000);
    return {
        refresh,
        suspend() {
            accessVersion++;
            searchFields.disabled = true;
            resetSelection();
            table.replaceChildren();
            older.hidden = true;
        }
    };
}

if (checkAuthGuard()) {
    const home = iniciarInicio();
    const estado = document.getElementById("ipsEstado");
    document.getElementById("btnLogout").addEventListener("click", logout);
    const entity = document.getElementById("ipsEntidad");
    const follow = document.getElementById("ipsAbrirSeguimiento");
    const followNotice = document.getElementById("ipsSeguimientoAviso");
    const authorizationNotice = document.getElementById("ipsAutorizacionAviso");
    let authorizations;
    let checking = false;
    let membership;

    async function refreshAccess() {
        if (checking || !checkAuthGuard()) return;
        checking = true;
        try {
            const { ips } = await apiFetch("/api/ips/verificar-acceso");
            membership = ips.id;
            document.getElementById("ipsNombre").textContent = ips.nombre;
            entity.hidden = false;
            follow.hidden = false;
            followNotice.textContent = "";
            estado.hidden = true;
            home.setAccess(true);
            authorizations ||= iniciarAutorizaciones(home);
            void authorizations.refresh();
        } catch (error) {
            if (membership && ![401, 403].includes(error.status)) {
                estado.hidden = false;
                estado.textContent = error.message;
                return;
            }
            membership = undefined;
            entity.hidden = true;
            follow.hidden = true;
            estado.hidden = false;
            estado.textContent = error.message;
            followNotice.textContent = error.message;
            authorizationNotice.textContent = error.message;
            authorizations?.suspend();
            home.setAccess(false);
            home.authorizations(null, error);
        } finally {
            checking = false;
        }
    }

    window.addEventListener("hashchange", () => {
        if (!membership || !location.hash || location.hash === "#ipsInicio") void refreshAccess();
    });
    window.addEventListener("pageshow", event => {
        if (event.persisted) void refreshAccess();
    });
    window.addEventListener("focus", () => void refreshAccess());
    void refreshAccess();
}
