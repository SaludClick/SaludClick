const assert = require("node:assert/strict");
const { once } = require("node:events");
const path = require("node:path");
const express = require("express");
const { test } = require("node:test");
const { abrirEdge } = require("./support/afiliados-edge.cjs");

test("Farmacia: catálogo global, autorización, preparación y envío al domiciliario en navegador", { timeout: 60000 }, async () => {
    const app = express();
    app.use(express.json({ limit: "8mb" }));
    const calls = [];
    const visitaId = require("node:crypto").randomUUID();
    let visitaIniciada = false, entregaCompletada = false, evidenciaRecibida = null;
    const catalog = [{ id: 1, nombre: "Acetaminofén", presentacion: "500 mg", precio: 100, stock: 7, estado: "DISPONIBLE", requiere_formula: true }];
    const order = {
        id: 1, version: 1, estado: "PENDIENTE", estado_dispensacion: null, solo_formula: true,
        tipo_entrega: "DOMICILIO", direccion: "Dirección ficticia", fecha: "2026-11-30T12:00:00Z",
        usuario: { id: 20, nombre: "Paciente", apellido: "Prueba", cedula: "10000001", tipo_documento: "CC" },
        detalles: [],
        formulas: [], autorizacion_nombre: null, autorizacion_vencida: false, operacion: { siguienteEstado: null, bloqueos: [] },
        saldo: { 1: 2 }, saldo_etapa: { 1: 2 }, preparadas: {}, historial: []
    };
    const list = (_req, res) => res.json({ ok: true, pedidos: [{ ...order, operacion: order.operacion }], resumen: { pendientes: 1, preparando: 0, listas: 0, entregadas: 0 }, paginacion: { pagina: 1, tamano: 25, total: 1, paginas: 1 } });
    app.get("/api/farmacia/verificar-acceso", (_req, res) => res.json({ ok: true, operacionHabilitada: true, solicitudesHabilitadas: true, notificacionesHabilitadas: false, inventarioPropioHabilitado: false }));
    app.get("/api/farmacia/eps", (_req, res) => res.json({ ok: true, vinculacion: { estado: "SIN_VINCULO", eps: null, mensaje: "Sin vínculo de prueba" } }));
    app.get("/api/farmacia/pedidos", list);
    app.get("/api/farmacia/pedidos/:id", (_req, res) => { calls.push({kind:"detalle"}); res.json({ ok: true, pedido: { ...order } }); });
    app.patch("/api/farmacia/pedidos/:id/estado", (req, res) => {
        if (!req.body.items.length) {
            calls.push({ kind: "aceptar", body: req.body });
            order.estado_dispensacion = "AUTORIZADA";
            order.autorizacion_aceptada = true;
            order.version += 1;
            return res.json({ ok: true });
        }
        calls.push({ kind: "guardar", body: req.body });
        order.estado_dispensacion = "ASIGNADA";
        order.detalles = req.body.items.map(item => ({ cantidad: item.cantidad, medicamento: catalog.find(m => m.id === item.medicamentoId) }));
        order.saldo = Object.fromEntries(req.body.items.map(item => [item.medicamentoId, item.cantidad]));
        order.saldo_etapa = { ...order.saldo };
        order.version += 1;
        res.json({ ok: true, pedido: { id: order.id, estado: order.estado } });
    });
    app.get("/api/farmacia/medicamentos", (req, res) => {
        const q = String(req.query.buscar || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
        const medicamentos = catalog.filter(item => item.nombre.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().includes(q));
        calls.push({ kind: "catalogo", buscar: req.query.buscar });
        res.json({ ok: true, medicamentos, paginacion: { pagina: 1, tamano: 50, total: medicamentos.length, paginas: 1 } });
    });
    app.all("/api/farmacia/existencias", (_req, res) => { calls.push({ kind: "existencias-propias" }); res.status(500).json({ ok: false, mensaje: "No debe consultarse el inventario propio." }); });
    app.get("/api/dispensacion/farmacia/domiciliarios", (_req, res) => res.json({ ok: true, datos: { vinculados: [{ id: 5, nombre: "Domiciliario Prueba" }] } }));
    app.get("/api/dispensacion/mis-visitas", (req, res) => {
        assert.equal(req.headers.authorization, "Bearer courier-test");
        const visita = { solicitud_id: 1, visita_id: visitaId, iniciada: visitaIniciada, direccion: "Dirección ficticia", paciente: "Paciente Prueba", vence_at: "2027-01-01T12:00:00Z", solo_formula: true, medicamentos: [{ nombre: "Acetaminofén", cantidad: 3 }] };
        res.json({ ok: true, datos: { visitas: entregaCompletada ? [] : [visita], completadas: entregaCompletada ? [{ solicitud_id: 1, fecha: "2026-12-01T12:00:00Z", estado: "ENTREGADA" }] : [], resumen: { asignadas: visitaIniciada || entregaCompletada ? 0 : 1, enCamino: visitaIniciada && !entregaCompletada ? 1 : 0, completadas: entregaCompletada ? 1 : 0 } } });
    });
    app.get("/api/dispensacion/entregas", (_req, res) => res.json({ ok: true, datos: { total: 1, coincidencias: 1, entregas: entregaCompletada ? [{ clave: "prueba-1", solicitud_id: 1, nombre: "Paciente", apellido: "Prueba", tipo_documento: "CC", cedula: "10000001", fecha: "2026-12-01T12:00:00Z", domiciliario: "Domiciliario Prueba", estado: "ENTREGADA", medicamentos: [{ nombre: "Acetaminofén", cantidad: 3 }], comprobante: { id: 77, nombre: evidenciaRecibida?.nombre || "evidencia-prueba.pdf", solicitud_id: 1, fecha: "2026-12-01T12:00:00Z", domiciliario: "Domiciliario Prueba" } }] : [] } }));
    app.get("/api/dispensacion/evidencias-sin-pedido", (_req, res) => res.json({ ok: true, datos: { total: 0, coincidencias: 0, evidencias: [] } }));
    app.get("/api/dispensacion/solicitudes/1/adjuntos/77", (req, res) => { calls.push({ kind: "evidencia-consultada", descarga: req.query.descarga === "1" }); res.type("application/pdf").send(Buffer.from("%PDF-1.4\nprueba ficticia\n%%EOF")); });
    app.post("/api/dispensacion/solicitudes/:id/etapas/:accion", (req, res) => {
        calls.push({ kind: req.params.accion, body: req.body });
        if (req.params.accion === "INICIAR_VISITA") visitaIniciada = true;
        if (req.params.accion === "RESULTADO_VISITA") { entregaCompletada = req.body.resultado === "ENTREGADA"; evidenciaRecibida = req.body.comprobante; }
        if (req.params.accion === "PREPARAR") order.estado_dispensacion = "PREPARADA";
        if (req.params.accion === "ASIGNAR_VISITA") order.estado_dispensacion = "EN_REPARTO";
        order.version += 1;
        res.json({ ok: true, datos: { estado: order.estado_dispensacion } });
    });
    app.get("/api/dispensacion/solicitudes/:id/adjuntos", (_req, res) => res.json({ ok: true, datos: [] }));
    app.use(express.static(path.resolve(__dirname, "../../frontend/dist")));
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    let browser;
    try {
        browser = await abrirEdge();
        const { send, evaluate, until } = browser;
        const origin = `http://127.0.0.1:${server.address().port}`;
        await send("Network.setBlockedURLs", { urls: ["https://*"] });
        await send("Page.addScriptToEvaluateOnNewDocument", { source: `const role=location.pathname==='/pages/domiciliario.html'?5:location.pathname==='/pages/ips.html'?4:3;sessionStorage.setItem('saludclick_token',role===5?'courier-test':role===4?'ips-test':'farmacia-test');sessionStorage.setItem('saludclick_user',JSON.stringify({id:role===5?5:role===4?4:3,nombre:role===5?'Domiciliario':role===4?'IPS':'VidaSalud',rol:role}));` });
        const open = route => send("Page.navigate", { url: origin + route });
        const clickText = text => evaluate(`{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===${JSON.stringify(text)});if(!b)throw Error('No aparece el botón '+${JSON.stringify(text)});b.click()}`);

        await open("/pages/farmacia-solicitudes.html");
        await until(() => evaluate("document.querySelectorAll('.farmacia-order').length===1"));
        await evaluate("document.querySelector('.farmacia-order [data-detail]').click()");
        await until(() => evaluate("document.querySelector('#farmaciaSolicitudDetalleContent h3')"));
        assert.equal(await evaluate("!!document.querySelector('#farmaciaSolicitudDetalleContent input[type=search]')"), false);

        order.estado_dispensacion = "DOCUMENTADA";
        order.autorizacion_nombre = "autorizacion-ips-prueba.pdf";
        order.formulas = [{ id: 31, nombre: "formula-paciente.pdf", tipo_mime: "application/pdf", permite_descarga: true }];
        await evaluate("document.querySelector('#farmaciaSolicitudCerrar').click()");
        await evaluate("document.querySelector('#farmaciaOrdersRefresh').click()");
        await until(() => evaluate("document.querySelector('#farmaciaOrders').getAttribute('aria-busy')==='false'"));
        await evaluate("document.querySelector('.farmacia-order [data-detail]').click()");
        await until(() => evaluate("document.querySelector('#farmaciaSolicitudDetalle')?.open===true && [...document.querySelectorAll('#farmaciaSolicitudDetalleContent button')].some(b=>b.textContent==='Aceptar')"));
        assert.equal(await evaluate("(()=>{const b=[...document.querySelectorAll('#farmaciaSolicitudDetalleContent button')].find(x=>x.textContent==='Aceptar');return b.parentElement.classList.contains('farmacia-formula-actions')})()"), true);
        assert.equal(await evaluate("!!document.querySelector('#farmaciaSolicitudDetalleContent input[type=checkbox]')"), false);
        await until(() => evaluate("![...document.querySelectorAll('#farmaciaSolicitudDetalleContent button')].find(b=>b.textContent==='Aceptar').disabled"));
        await clickText("Aceptar");
        await until(() => calls.some(c=>c.kind==="aceptar"));
        assert.deepEqual(calls.find(c=>c.kind==="aceptar").body.items, []);
        await until(() => evaluate("!!document.querySelector('#farmaciaSolicitudDetalleContent input[type=search]')"));
        await evaluate("(()=>{const x=document.querySelector('#farmaciaSolicitudDetalleContent input[type=search]');x.value='aceta';x.dispatchEvent(new Event('input',{bubbles:true}))})()");
        await until(() => evaluate("[...document.querySelectorAll('#farmaciaSolicitudDetalleContent button')].some(b=>b.getAttribute('aria-label')==='Agregar Acetaminofén')"));
        assert.equal(await evaluate("document.querySelector('#farmaciaSolicitudDetalleContent').textContent.includes('Sin existencias propias')"), false);
        await clickText("Agregar");
        await evaluate("(()=>{const q=document.querySelector('#farmaciaSolicitudDetalleContent input[type=number]');q.value='3';q.dispatchEvent(new Event('input',{bubbles:true}))})()");

        await until(() => evaluate("!!document.querySelector('#farmaciaSolicitudDetalleContent select option[value=\"5\"]')"));
        await evaluate("(()=>{const f=document.querySelector('#farmaciaSolicitudDetalleContent select').form;f.querySelector('input:not([type])').value='Dirección ficticia';const x=f.querySelector('select');x.value='5';x.dispatchEvent(new Event('change',{bubbles:true}))})()");
        await evaluate("[...document.querySelectorAll('#farmaciaSolicitudDetalleContent [data-formula-editor] button')].find(b=>b.textContent==='Enviar pedido').click()");
        await until(() => calls.some(c=>c.kind==="guardar"));
        assert.deepEqual(calls.find(c=>c.kind==="guardar").body.items, [{medicamentoId:1,cantidad:3}]);
        await until(() => evaluate("[...document.querySelectorAll('#farmaciaSolicitudDetalleContent a')].some(a=>a.textContent==='Gestionar envío')"));
        assert.deepEqual(calls.filter(c=>["aceptar","PREPARAR","ASIGNAR_VISITA"].includes(c.kind)).map(c=>c.kind), ["aceptar","PREPARAR","ASIGNAR_VISITA"]);
        assert.deepEqual(calls.find(c=>c.kind==="PREPARAR").body.cantidades, {"1":3});
        assert.equal(calls.find(c=>c.kind==="ASIGNAR_VISITA").body.domiciliario_id, 5);
        assert.equal(calls.some(c=>c.kind==="existencias-propias"), false);
        assert.equal(calls.find(c=>c.kind==="aceptar").body.autorizacionConfirmada, true);

        await open("/pages/domiciliario.html");
        await until(() => evaluate("!!document.querySelector('#visitasAsignadas button')"));
        const assignment = await evaluate("document.querySelector('#visitasAsignadas').textContent");
        assert.doesNotMatch(assignment, /Acetaminofén/);
        assert.doesNotMatch(assignment, /Paciente Prueba/);
        assert.match(assignment, /Dirección ficticia/);
        await clickText("Aceptar pedido e iniciar entrega");
        await until(() => evaluate("document.querySelector('#evidenciaAsignada select')?.options.length===2"));
        await evaluate("(()=>{const f=document.querySelector('#evidenciaAsignada');f.elements.entrega.value=f.elements.entrega.options[1].value;f.elements.entrega.dispatchEvent(new Event('change',{bubbles:true}));const result=document.querySelector('#visitasEnCamino select[data-visita]');result.value='ENTREGADA';result.dispatchEvent(new Event('change',{bubbles:true}));const d=new DataTransfer();d.items.add(new File(['%PDF-1.4\\nprueba ficticia\\n%%EOF'],'evidencia-prueba.pdf',{type:'application/pdf'}));f.elements.evidencia.files=d.files;f.elements.evidencia.dispatchEvent(new Event('change',{bubbles:true}));})()");
        assert.equal(await evaluate("document.querySelector('#evidenciaAsignada button[type=submit]').disabled"), true);
        await evaluate("(()=>{const cedula=document.querySelector('#evidenciaAsignada input[name=cedula]');cedula.value='10000001';cedula.dispatchEvent(new Event('input',{bubbles:true}))})()");
        await evaluate("document.querySelector('#evidenciaAsignada').requestSubmit()");
        await until(() => evaluate("document.querySelector('#evidenciaAsignada [role=status]').textContent.includes('Evidencia enviada')"));
        assert.equal(evidenciaRecibida.nombre, "evidencia-prueba.pdf");
        assert.equal(Buffer.from(evidenciaRecibida.contenido, "base64").toString().includes("prueba ficticia"), true);
        assert.equal(calls.find(c=>c.kind==="RESULTADO_VISITA").body.visita_id, visitaId);

        await open("/pages/farmacia-solicitudes.html");
        await until(() => evaluate("document.querySelector('#historialEntregas [data-entregas-lista] details')?.textContent.includes('evidencia-prueba.pdf')"));
        const history = await evaluate("document.querySelector('#historialEntregas [data-entregas-lista]').textContent");
        assert.match(history, /Paciente Prueba/);
        assert.match(history, /10000001/);
        assert.match(history, /Acetaminofén × 3/);
        assert.match(history, /Domiciliario Prueba/);
        await evaluate("(()=>{const b=[...document.querySelectorAll('#historialEntregas [data-entrega] .delivery-documents button')].find(x=>x.textContent==='Descargar comprobante de entrega');if(!b)throw Error('No aparece la descarga de la evidencia en el historial');b.click()})()");
        await until(() => calls.some(c=>c.kind==="evidencia-consultada" && c.descarga));

        await open("/pages/ips.html");
        await until(() => evaluate("document.querySelector('#historialEntregas details[data-entrega]')?.textContent.includes('evidencia-prueba.pdf')"));
        assert.match(await evaluate("document.querySelector('#historialEntregas [data-entrega]').textContent"), /evidencia-prueba.pdf/);
    } finally {
        await browser?.cerrar();
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
});
