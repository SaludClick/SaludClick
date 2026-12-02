import { checkAuthGuard, logout } from "./auth.js";
import { apiFetch } from "./api.js";

const resultados = [
    ["ENTREGADA", "Entregada"], ["AUSENCIA", "Ausencia"], ["RECHAZO", "Rechazo"],
    ["DIRECCION_INCORRECTA", "Dirección incorrecta"], ["DEVOLUCION", "Devolución"]
];

const evidenciaValida = file => file?.size>0 && file.size<=5242880 && /\.(?:pdf|jpe?g|png)$/i.test(file.name);
const evidenciaInvalida = "Selecciona un PDF, JPG, JPEG o PNG de hasta 5 MB.";

function leerEvidencia(file) {
    return new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve({nombre:file.name,contenido:String(reader.result).split(",")[1]});
        reader.onerror=()=>reject(new Error("No se pudo leer el comprobante."));
        reader.readAsDataURL(file);
    });
}

function verEvidencia(file) {
    if(!evidenciaValida(file))return;
    const type=/\.pdf$/i.test(file.name)?"application/pdf":/\.png$/i.test(file.name)?"image/png":"image/jpeg";
    const url=URL.createObjectURL(new Blob([file],{type}));
    window.open(url,"_blank","noopener,noreferrer");
    setTimeout(()=>URL.revokeObjectURL(url),60000);
}

if (checkAuthGuard()) {
    const estado = document.getElementById("visitasEstado");
    const lista = document.getElementById("visitas");
    const refresh = document.getElementById("actualizarVisitas");
    document.getElementById("btnLogout").addEventListener("click", logout);
    refresh.addEventListener("click", () => cargar());
    async function operar(visita, accion, extra, button, signal, actualizarEnSegundoPlano = false) {
        const intent = `saludclick:visita:${visita.visita_id}:${accion}:${extra.resultado || ""}`;
        const key = sessionStorage.getItem(intent) || crypto.randomUUID();
        sessionStorage.setItem(intent, key);
        button.disabled = true;
        try {
            await apiFetch(`/api/dispensacion/solicitudes/${visita.solicitud_id}/etapas/${accion}`, {
                method: "POST", headers: { "Idempotency-Key": key }, signal,
                body: JSON.stringify({ visita_id: visita.visita_id, ...extra })
            });
            sessionStorage.removeItem(intent);
            const mensaje = accion === "INICIAR_VISITA" ? "Visita iniciada." : extra.resultado==="ENTREGADA"
                ? "Entrega confirmada. Comprobante disponible para la farmacia y la IPS."
                : "Resultado registrado.";
            if (actualizarEnSegundoPlano) void cargar(mensaje);
            else await cargar(mensaje);
            return true;
        } catch (error) {
            if (signal?.aborted) error.message = "El envío superó 30 segundos. Puedes reintentar; se conserva la protección contra duplicados.";
            if (error.status && error.status < 500) sessionStorage.removeItem(intent);
            estado.textContent = error.message;
            return false;
        } finally { button.disabled = false; }
    }

    const evidencia = document.getElementById("evidenciaAsignada");
    const entrega = evidencia.elements.entrega;
    const archivo = evidencia.elements.evidencia;
    const cedula = evidencia.elements.cedula;
    const campoCedula = evidencia.querySelector("[data-cedula-entrega]");
    const adjuntar = evidencia.querySelector("[data-adjuntar]");
    const vistaPrevia = evidencia.querySelector("[data-vista-previa]");
    const enviar = evidencia.querySelector('button[type="submit"]');
    const textoEnviar = enviar.textContent;
    const avisoEvidencia = evidencia.querySelector('[role="status"]');
    let entregasEnCurso = new Map();
    let enviando = false;
    let intentoVisita;
    let intentoSinPedido;

    function actualizarEvidencia() {
        const seleccionada = entregasEnCurso.get(entrega.value);
        const valido = evidenciaValida(archivo.files[0]);
        entrega.disabled = enviando || !entregasEnCurso.size;
        archivo.disabled = adjuntar.disabled = enviando;
        vistaPrevia.disabled = enviando || !valido;
        campoCedula.hidden = !seleccionada;
        cedula.disabled = enviando || !seleccionada;
        cedula.required = Boolean(seleccionada);
        if (!enviando) enviar.textContent = seleccionada ? "Confirmar entrega" : textoEnviar;
        enviar.disabled = enviando || !valido || Boolean(entrega.value && (!seleccionada ||
            !cedula.value.trim() || Date.parse(seleccionada.vence_at) <= Date.now()));
    }

    function listarEntregasEvidencia(visitas) {
        const seleccion = entrega.value;
        entregasEnCurso = new Map(visitas.filter(v => v.iniciada && Date.parse(v.vence_at) > Date.now())
            .map(v => [v.visita_id, v]));
        entrega.replaceChildren(new Option(entregasEnCurso.size ? "Selecciona una entrega iniciada" : "No hay entregas disponibles", ""),
            ...[...entregasEnCurso.values()].map(v => new Option(`Entrega #${v.solicitud_id}`, v.visita_id)));
        entrega.value = entregasEnCurso.has(seleccion) ? seleccion : "";
        actualizarEvidencia();
    }

    adjuntar.addEventListener("click", () => archivo.click());
    vistaPrevia.addEventListener("click", () => verEvidencia(archivo.files[0]));
    entrega.addEventListener("change", () => {
        cedula.value = "";
        actualizarEvidencia();
    });
    cedula.addEventListener("input", actualizarEvidencia);
    archivo.addEventListener("change", () => {
        if (intentoVisita) sessionStorage.removeItem(`saludclick:visita:${intentoVisita}:RESULTADO_VISITA:ENTREGADA`);
        intentoVisita = undefined;
        intentoSinPedido = undefined;
        const file = archivo.files[0];
        if (file && !evidenciaValida(file)) archivo.value = "";
        avisoEvidencia.textContent = archivo.files[0]?.name || (file ? evidenciaInvalida : "");
        actualizarEvidencia();
    });
    evidencia.addEventListener("submit", async event => {
        event.preventDefault();
        actualizarEvidencia();
        if (enviar.disabled) return;
        const visita = entregasEnCurso.get(entrega.value);
        if(!visita){
            enviando=true;
            evidencia.setAttribute("aria-busy","true");
            enviar.textContent="Enviando evidencia…";
            avisoEvidencia.textContent="Enviando evidencia…";
            actualizarEvidencia();
            const controller=new AbortController();
            const timeout=setTimeout(()=>controller.abort(),30000);
            try{
                const comprobante=await leerEvidencia(archivo.files[0]);
                intentoSinPedido ||= crypto.randomUUID();
                const response=await apiFetch("/api/dispensacion/evidencias-sin-pedido",{
                    method:"POST",headers:{"Idempotency-Key":intentoSinPedido},signal:controller.signal,
                    body:JSON.stringify(comprobante)
                });
                if(response?.datos?.sin_pedido!==true)throw new Error("El servidor no confirmó la evidencia independiente.");
                archivo.value="";
                intentoSinPedido=undefined;
                avisoEvidencia.textContent="Evidencia sin pedido asociado enviada a Farmacia e IPS vinculadas.";
            }catch(error){
                avisoEvidencia.textContent=controller.signal.aborted
                    ?"El envío superó 30 segundos. Puedes reintentar sin duplicar la evidencia."
                    :error.message;
            }finally{
                clearTimeout(timeout);
                enviando=false;
                evidencia.removeAttribute("aria-busy");
                enviar.textContent=textoEnviar;
                actualizarEvidencia();
            }
            return;
        }
        const documento = cedula.value.trim();
        enviando = true;
        evidencia.setAttribute("aria-busy", "true");
        enviar.textContent = "Enviando evidencia…";
        avisoEvidencia.textContent = "Enviando evidencia…";
        actualizarEvidencia();
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 30000);
        try {
            const comprobante = await leerEvidencia(archivo.files[0]);
            intentoVisita = visita.visita_id;
            const enviada = await operar(visita, "RESULTADO_VISITA", { resultado: "ENTREGADA", cedula: documento, comprobante }, enviar, controller.signal, true);
            if (enviada) {
                archivo.value = "";
                intentoVisita = undefined;
                cedula.value = "";
                avisoEvidencia.textContent = "Evidencia enviada. Entrega confirmada.";
            } else {
                avisoEvidencia.textContent = estado.textContent;
            }
        } catch (error) {
            avisoEvidencia.textContent = controller.signal.aborted
                ? "El envío superó 30 segundos. Puedes reintentar; se conserva la protección contra duplicados."
                : error.message;
        } finally {
            clearTimeout(timeout);
            enviando = false;
            evidencia.removeAttribute("aria-busy");
            enviar.textContent = textoEnviar;
            actualizarEvidencia();
        }
    });

    function tarjeta(visita) {
        const card = document.createElement("article");
        card.className = "ad-card";
        const heading = document.createElement("h2");
        heading.textContent = `Entrega #${visita.solicitud_id}`;
        const badge = document.createElement("span");
        badge.className = "courier-status";
        badge.textContent = visita.iniciada ? "Visita en curso" : "Por iniciar";
        const address = document.createElement("p");
        address.textContent = visita.direccion;
        card.append(badge, heading, address);
        if (!visita.iniciada) {
            const start = document.createElement("button");
            start.type = "button";
            start.className = "ad-primary";
            start.textContent = "Aceptar pedido e iniciar entrega";
            start.addEventListener("click", () => operar(visita, "INICIAR_VISITA", {}, start));
            card.append(start);
        } else {
            const form = document.createElement("form");
            const label = document.createElement("label");
            label.textContent = "Resultado de visita";
            const select = document.createElement("select");
            select.required = true;
            select.dataset.visita = visita.visita_id;
            select.add(new Option("Selecciona el resultado", ""));
            for (const [value, name] of resultados) select.add(new Option(name, value));
            label.append(select);
            const submit = document.createElement("button");
            submit.type = "submit";
            submit.textContent = "Registrar resultado";
            const proof=document.createElement("section");
            const proofTitle=document.createElement("h3");
            proofTitle.textContent="Evidencia de entrega";
            const attach=document.createElement("button");
            attach.type="button";
            attach.textContent="Adjuntar PDF o fotografía";
            const formats=document.createElement("p");
            formats.textContent="PDF, JPG, JPEG o PNG, máximo 5 MB.";
            const file=document.createElement("input");
            file.type="file";
            file.accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png";
            file.hidden=true;
            attach.addEventListener("click",()=>file.click());
            const name=document.createElement("span");
            name.setAttribute("role","status");
            const actions=document.createElement("div");
            const preview=document.createElement("button");
            preview.type="button";
            preview.textContent="Ver archivo";
            const remove=document.createElement("button");
            remove.type="button";
            remove.textContent="Retirar archivo";
            actions.append(preview,remove);
            const identityLabel = document.createElement("label");
            const identity = document.createElement("input");
            identity.type = "text";
            identity.name = "cedula";
            identity.maxLength = 30;
            identity.autocomplete = "off";
            identityLabel.append("Cédula del paciente", identity);
            proof.append(proofTitle,identityLabel,attach,file,formats,name,actions);
            const showProof=()=>{
                const delivered = select.value === "ENTREGADA";
                proof.hidden = !delivered;
                identity.required = delivered;
                submit.textContent = delivered ? "Confirmar entrega" : "Registrar resultado";
                submit.disabled = delivered && (!identity.value.trim() || !evidenciaValida(file.files[0]));
                actions.hidden=!file.files.length;
            };
            select.addEventListener("change",showProof);
            identity.addEventListener("input",showProof);
            showProof();
            file.addEventListener("change",()=>{
                sessionStorage.removeItem(`saludclick:visita:${visita.visita_id}:RESULTADO_VISITA:ENTREGADA`);
                const chosen=file.files[0];
                if(chosen&&!evidenciaValida(chosen)){
                    file.value="";
                    name.textContent=evidenciaInvalida;
                }else{
                    name.textContent=chosen?`${chosen.name} · Puedes reemplazarlo antes de confirmar.`:"";
                }
                showProof();
            });
            remove.addEventListener("click",()=>{
                file.value="";
                file.dispatchEvent(new Event("change"));
                attach.focus();
            });
            preview.addEventListener("click",()=>verEvidencia(file.files[0]));
            form.addEventListener("submit", async event => {
                event.preventDefault();
                if(submit.disabled)return;
                const extra={resultado:select.value};
                if(extra.resultado!=="ENTREGADA"){
                    await operar(visita,"RESULTADO_VISITA",extra,submit);
                    return;
                }
                const chosen=file.files[0];
                if(!evidenciaValida(chosen)){
                    name.textContent=evidenciaInvalida;
                    return;
                }
                submit.disabled=select.disabled=identity.disabled=file.disabled=attach.disabled=preview.disabled=remove.disabled=true;
                try{
                    extra.cedula=identity.value.trim();
                    extra.comprobante=await leerEvidencia(chosen);
                    await operar(visita,"RESULTADO_VISITA",extra,submit);
                }catch(error){name.textContent=error.message;}
                finally{select.disabled=identity.disabled=file.disabled=attach.disabled=preview.disabled=remove.disabled=false;showProof();}
            });
            form.append(label,proof,submit);
            const hint = document.createElement("p");
            hint.textContent = visita.solo_formula
                ? "Ingresa la cédula del paciente y adjunta el comprobante."
                : "La entrega requiere el comprobante y la confirmación del paciente en su cuenta.";
            card.append(hint,form);
        }
        return card;
    }

    function mostrarGrupo(id, cards, emptyMessage) {
        const group = document.getElementById(id);
        if (cards.length) group.replaceChildren(...cards);
        else {
            const empty = document.createElement("p");
            empty.className = "ad-card";
            empty.textContent = emptyMessage;
            group.replaceChildren(empty);
        }
    }

    function tarjetaCompletada(delivery) {
        const card = document.createElement("article");
        card.className = "ad-card";
        const title = document.createElement("h3");
        title.textContent = `Entrega #${delivery.solicitud_id}`;
        const date = document.createElement("time");
        date.textContent = new Date(delivery.fecha).toLocaleString("es-CO");
        const status = document.createElement("p");
        status.textContent = delivery.estado === "PARCIAL" ? "Entrega parcial confirmada" : "Entrega confirmada";
        card.append(title, date, status);
        return card;
    }

    async function cargar(message = "") {
        refresh.disabled = true;
        lista.setAttribute("aria-busy", "true");
        estado.textContent = "Consultando tus visitas…";
        const previous = new Map([...lista.querySelectorAll("select[data-visita]")].map(select => [select.dataset.visita, select.value]));
        try {
            const { datos } = await apiFetch("/api/dispensacion/mis-visitas?resumen=1");
            for (const metric of lista.querySelectorAll("[data-visitas-metrica]")) {
                metric.textContent = datos.resumen[metric.dataset.visitasMetrica] ?? "—";
            }
            mostrarGrupo("visitasAsignadas", datos.visitas.filter(visita => !visita.iniciada).map(tarjeta),
                datos.visitas.length ? "No tienes pedidos por iniciar."
                    : "No tienes pedidos asignados. Puedes enviar evidencia sin pedido asociado o adjuntarla a una entrega iniciada.");
            mostrarGrupo("visitasEnCamino", datos.visitas.filter(visita => visita.iniciada).map(tarjeta), "No tienes entregas en camino.");
            mostrarGrupo("visitasCompletadas", datos.completadas.map(tarjetaCompletada), "Aún no tienes entregas completadas.");
            listarEntregasEvidencia(datos.visitas);
            lista.hidden = false;
            for (const select of lista.querySelectorAll("select[data-visita]")) {
                select.value = previous.get(select.dataset.visita) || "";
                select.dispatchEvent(new Event("change"));
            }
            estado.textContent = message;
        } catch (error) {
            listarEntregasEvidencia([]);
            if ([401, 403].includes(error.status)) lista.hidden = true;
            estado.textContent = message ? `${message} No se pudo actualizar la lista: ${error.message}` : error.message;
        }
        finally {
            lista.setAttribute("aria-busy", "false");
            refresh.disabled = false;
        }
    }
    void cargar();
}
