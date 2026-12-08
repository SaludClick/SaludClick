const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const https = require("node:https");
const express = require("express");
const { abrirEdge } = require("./support/afiliados-edge.cjs");
const { cameraScript } = require("./support/courier-camera.cjs");

test("el domiciliario finaliza con cámara simulada después de la constancia del paciente", { timeout: 90000 }, async () => {
    const visita_id = randomUUID();
    const calls = [];
    let start = false;
    let confirmed = false;
    let done = false;
    let retry = false;
    let sentPhoto;
    let captureRequests = 0;
    let profile = { id: 5, rol_id: 5, estado: "ACTIVO", nombre: "Ana", apellido: "Prueba",
        correo: "ana@example.test", telefono: "+57 123456", password_local: true };
    const comprobante_id = randomUUID();
    const app = express();
    const tlsDir = process.env.COURIER_TEST_TLS_DIR;
    if (tlsDir) app.use(require("../src/config/security-headers"));
    app.use(express.json());
    app.get("/api/dispensacion/mis-visitas", (req, res) => {
        assert.equal(req.headers.authorization, "Bearer courier-test");
        res.json({ ok: true, datos: { visitas: done ? [] : [{
            solicitud_id: 10, visita_id, iniciada: start, direccion: "Dirección ficticia",
            vence_at: new Date(Date.now() + 600000).toISOString(), puede_finalizar: confirmed
        }], resumen: { asignadas: Number(!start), en_camino: Number(start && !done), completadas: Number(done) },
        completadas: done ? [{ solicitud_id: 10, comprobante_id, estado: "ENTREGADA", fecha: new Date().toISOString() }] : [], paginas: Number(done) } });
    });
    app.get("/api/dispensacion/solicitudes/10/adjuntos", (_req, res) => {
        res.json({ ok: true, datos: [] });
    });
    app.get("/api/dispensacion/solicitudes/10/adjuntos/:archivo", (req, res) => {
        assert.equal(req.params.archivo, comprobante_id);
        assert.equal(req.headers.authorization, "Bearer courier-test");
        res.type("jpeg").send(Buffer.from(sentPhoto, "base64"));
    });
    app.post("/api/dispensacion/solicitudes/10/captura", (_, res) => {
        captureRequests++;
        res.json({ ok: true, datos: { captura: "sesion-simulada" } });
    });
    app.get("/api/dispensacion/mi-perfil", (_req, res) => res.json({ ok: true, datos: profile }));
    app.put("/api/dispensacion/mi-perfil", (req, res) => {
        assert.deepEqual(Object.keys(req.body).sort(), ["apellido", "nombre", "telefono"]);
        profile = { ...profile, ...req.body };
        res.json({ ok: true, datos: profile });
    });
    app.get("/api/dispensacion/solicitudes/10/documentos", (_req, res) => {
        res.json({ ok: true, datos: { version: "BORRADOR-0.1", visita_id, titular: true,
            cantidades: { 23: 4 }, textos: { TRATAMIENTO: "Tratamiento de prueba", RECEPCION: "Recepción de prueba" } } });
    });
    app.get("/api/dispensacion/solicitudes/10/constancias", (_req, res) => {
        const documento = JSON.stringify({ visita_id });
        res.json({ ok: true, datos: confirmed ? [{ tipo: "RECEPCION", version: "BORRADOR-0.1", documento }] : [] });
    });
    app.post("/api/dispensacion/solicitudes/10/etapas/:action", (req, res) => {
        const action = req.params.action;
        calls.push({ action, key: req.get("Idempotency-Key"), visita: req.body.visita_id, token: req.headers.authorization });
        if (action === "INICIAR_VISITA") start = true;
        if (action === "FIRMAR") confirmed = req.body.tratamiento === true && req.body.recepcion === true;
        if (action === "RESULTADO_VISITA") {
            assert.equal(req.body.captura, "sesion-simulada");
            assert.equal(req.body.cedula, "123456");
            assert.equal(req.body.comprobante.nombre, "evidencia-entrega.jpg");
            assert.ok(req.body.comprobante.contenido.startsWith("/9j/"));
            if (!retry) {
                retry = true;
                return res.status(503).json({ ok: false, mensaje: "Fallo simulado de almacenamiento" });
            }
            if (done) assert.equal(req.body.comprobante.contenido, sentPhoto);
            sentPhoto = req.body.comprobante.contenido;
            done = req.body.resultado === "ENTREGADA";
        }
        res.json({ ok: true, datos: {} });
    });
    app.use(express.static(resolve(__dirname, "../../frontend/dist")));
    const server = tlsDir ? https.createServer({
        key: readFileSync(resolve(tlsDir, "key.pem")),
        cert: readFileSync(resolve(tlsDir, "cert.pem"))
    }, app).listen(0, "127.0.0.1") : app.listen(0, "127.0.0.1");
    let browser;
    try {
        await once(server, "listening");
        browser = await abrirEdge();
        const { send, evaluate, until } = browser;
        const origin = `${tlsDir ? "https" : "http"}://127.0.0.1:${server.address().port}`;
        if (tlsDir) {
            await send("Security.setIgnoreCertificateErrors", { ignore: true });
            await send("Fetch.enable", { patterns: [{ urlPattern: "https://*" }] });
            browser.onEvent("Fetch.requestPaused", ({ requestId, request }) => {
                const method = new URL(request.url).origin === origin ? "Fetch.continueRequest" : "Fetch.failRequest";
                void send(method, { requestId, ...(method === "Fetch.failRequest" && { errorReason: "BlockedByClient" }) }).catch(() => {});
            });
        } else await send("Network.setBlockedURLs", { urls: ["https://*"] });
        await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await send("Page.addScriptToEvaluateOnNewDocument", { source: `
            const courier = location.pathname === '/pages/domiciliario.html';
            sessionStorage.setItem('saludclick_token', courier ? 'courier-test' : 'patient-test');
            sessionStorage.setItem('saludclick_user', JSON.stringify({ id: courier ? 5 : 2, rol: courier ? 5 : 2 }));
            window.cameraDenied = true;
            if (courier) { ${cameraScript} }
        ` });
        const open = path => send("Page.navigate", { url: origin + path });
        await open("/pages/domiciliario.html#asignadas");
        await until(() => evaluate("!!document.querySelector('#visitasAsignadas article button')"));
        assert.equal(await evaluate("document.querySelector('#visitasAsignadas article p').textContent"), "Dirección ficticia");
        await evaluate("document.querySelector('#visitasAsignadas article button').click()");
        await until(() => evaluate("document.querySelector('#enCamino').hidden === false"));
        assert.equal(await evaluate("!!document.querySelector('#enCamino .ad-primary')"), false);
        await open("/pages/constancia-entrega.html?solicitud=10");
        await until(() => evaluate("document.querySelector('#confirmarEntrega')?.hidden === false"));
        await evaluate(`document.querySelectorAll('#confirmarEntrega input').forEach(input => { input.checked = true; });
            document.querySelector('#confirmarEntrega').requestSubmit();`);
        await until(() => evaluate("document.querySelector('#copiasEntrega')?.hidden === false"));
        await open("/pages/domiciliario.html#enCamino");
        await until(() => evaluate("!!document.querySelector('#enCamino .ad-primary')"));
        for (const theme of ["dark", "light"]) {
            await evaluate(`if (document.documentElement.dataset.theme !== '${theme}') document.querySelector('.saludclick-theme').click()`);
            assert.equal(await evaluate("document.documentElement.dataset.theme"), theme);
            for (const width of [320, 390, 768, 1024, 1440]) {
                await send("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: width <= 768 });
                assert.equal(await evaluate("window.innerWidth"), width);
                for (const section of ["inicio", "asignadas", "enCamino", "completadas", "perfil", "ayuda"]) {
                    await evaluate(`location.hash = '${section}'`);
                    await until(() => evaluate(`document.querySelector('.courier-view:not([hidden])')?.id === '${section}'`));
                    if (section === "perfil") {
                        await until(() => evaluate("!document.querySelector('#perfilTarjetas').hidden"));
                        assert.equal(await evaluate("getComputedStyle(document.querySelector('#perfilDatos')).gridTemplateColumns.split(' ').length"),
                            width >= 768 ? 2 : 1);
                    }
                    assert.equal(await evaluate("document.documentElement.scrollWidth <= window.innerWidth"), true, theme + " " + width + " " + section);
                }
            }
        }
        assert.equal(await evaluate("localStorage.getItem('saludclick_theme_domiciliario') === document.documentElement.dataset.theme"), true);
        assert.equal(await evaluate("localStorage.getItem('saludclick_theme')"), null);
        await evaluate("location.hash = 'perfil'");
        await until(() => evaluate("!document.querySelector('#perfil').hidden"));
        await evaluate(`{
            const form = document.querySelector('#perfilDatos');
            form.elements.nombre.value = 'Ana María';
            form.requestSubmit();
        }`);
        await until(() => evaluate("document.querySelector('#roleSidebar .sc-cuenta-texto strong').textContent === 'Ana María Prueba'"));
        await evaluate("document.querySelector('[data-password-toggle]').click()");
        assert.equal(await evaluate("document.querySelector('#courier-password-actual').type"), "text");
        await evaluate("document.querySelector('#perfilPassword').reset()");
        assert.equal(await evaluate("document.querySelector('#courier-password-actual').type"), "password");
        await evaluate("location.hash = 'ayuda'");
        await until(() => evaluate("!document.querySelector('#ayuda').hidden"));
        await evaluate("window.cameraDenied = false; window.cameraFallback = true; window.cameraPortrait = true; document.querySelector('#probarCamara').click()");
        await until(() => evaluate("!document.querySelector('#tomarFoto').hidden && document.querySelector('video').videoWidth > 0"));
        assert.equal(await evaluate("window.isSecureContext && window.cameraFallbackUsed && document.querySelector('video').autoplay && document.querySelector('video').playsInline && document.querySelector('video').muted"), true);
        await evaluate(`{
            Object.defineProperty(document, 'hidden', { configurable: true, value: true });
            document.dispatchEvent(new Event('visibilitychange'));
            delete document.hidden;
        }`);
        assert.equal(await evaluate("window.cameraTracks.every(track => track.readyState === 'ended') && !document.querySelector('#abrirCamara').hidden"), true);
        await evaluate("document.querySelector('#abrirCamara').click()");
        await until(() => evaluate("!document.querySelector('#tomarFoto').hidden && document.querySelector('video').videoWidth > 0"));
        await evaluate("document.querySelector('#tomarFoto').click()");
        await until(() => evaluate("document.querySelector('#capturaEntrega img').naturalHeight === 320"));
        assert.equal(await evaluate("document.querySelector('#capturaEntrega img').naturalWidth"), 240);
        await evaluate("window.cameraFallback = false; window.cameraPortrait = false; document.querySelector('#repetirFoto').click()");
        await until(() => evaluate("!document.querySelector('#tomarFoto').hidden && document.querySelector('video').videoWidth === 320"));
        await evaluate("document.querySelector('#tomarFoto').click()");
        await until(() => evaluate("document.querySelector('#capturaEntrega img').naturalWidth === 320"));
        assert.equal(await evaluate("document.querySelector('#capturaEntrega img').naturalHeight"), 240);
        assert.equal(await evaluate("document.querySelector('#enviarCaptura [type=submit]').hidden && !document.querySelector('#capturaEntrega img').hidden"), true);
        assert.equal(await evaluate("window.cameraTracks.every(track => track.readyState === 'ended')"), true);
        assert.equal(captureRequests, 0);
        await evaluate("location.hash = 'enCamino'");
        await until(() => evaluate("!document.querySelector('#enCamino').hidden"));
        assert.equal(await evaluate("!document.querySelector('#capturaEntrega').open && !document.querySelector('#capturaEntrega img').hasAttribute('src')"), true);
        await evaluate("window.cameraDenied = true; document.querySelector('#enCamino .ad-primary').click()");
        await until(() => evaluate("document.querySelector('#capturaEstado').textContent.includes('rechazado')"));
        assert.equal(await evaluate("document.querySelectorAll('#capturaEntrega input[type=file]').length"), 0);
        await evaluate("window.cameraDenied = false; window.cameraError = 'NotFoundError'; document.querySelector('#abrirCamara').click()");
        await until(() => evaluate("document.querySelector('#capturaEstado').textContent.includes('no tiene una cámara')"));
        await evaluate("window.cameraError = 'NotReadableError'; document.querySelector('#abrirCamara').click()");
        await until(() => evaluate("document.querySelector('#capturaEstado').textContent.includes('no está disponible')"));
        await evaluate("window.cameraError = ''; document.querySelector('#abrirCamara').click()");
        await until(() => evaluate("!document.querySelector('#tomarFoto').hidden && document.querySelector('video').videoWidth > 0"));
        await evaluate("document.querySelector('#cancelarCaptura').click()");
        assert.equal(await evaluate("window.cameraTracks.every(track => track.readyState === 'ended')"), true);
        await evaluate("document.querySelector('#enCamino .ad-primary').click()");
        await until(() => evaluate("!document.querySelector('#tomarFoto').hidden && document.querySelector('video').videoWidth > 0"));
        await evaluate("document.querySelector('#tomarFoto').click()");
        assert.equal(await evaluate("window.cameraTracks.every(track => track.readyState === 'ended')"), true);
        await evaluate("document.querySelector('#repetirFoto').click()");
        await until(() => evaluate("!document.querySelector('#tomarFoto').hidden && document.querySelector('video').videoWidth > 0"));
        await send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
        await evaluate(`document.querySelector('#tomarFoto').click();
            document.querySelector('#enviarCaptura').elements.cedula.value = '123456';
            document.querySelector('#enviarCaptura').requestSubmit();`);
        await until(() => evaluate("document.querySelector('#capturaEstado').textContent.includes('conectar')"));
        assert.equal(await evaluate("document.querySelector('#capturaEntrega').open && !document.querySelector('#capturaEntrega img').hidden"), true);
        assert.equal(done, false);
        assert.equal(calls.filter(call => call.action === "RESULTADO_VISITA").length, 0);
        await send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
        await evaluate("document.querySelector('#enviarCaptura').requestSubmit()");
        await until(() => evaluate("document.querySelector('#capturaEstado').textContent.includes('Fallo simulado')"));
        await evaluate(`{
            const originalFetch = window.fetch;
            window.fetch = async (url, ...options) => {
                const response = await originalFetch(url, ...options);
                if (new URL(url).pathname.endsWith('/RESULTADO_VISITA')) {
                    window.fetch = originalFetch;
                    if (!response.ok) throw new Error('Fallo inesperado en el servidor simulado');
                    throw new TypeError('Simulación de respuesta perdida después del cierre');
                }
                return response;
            };
            document.querySelector('#enviarCaptura').requestSubmit();
        }`);
        await until(() => evaluate("document.querySelector('#capturaEstado').textContent.includes('conectar')"));
        assert.equal(done, true);
        await evaluate("document.querySelector('#enviarCaptura').requestSubmit()");
        await until(() => evaluate("!!document.querySelector('#visitasCompletadas button')"));
        await evaluate("document.querySelector('#visitasCompletadas button').click()");
        await until(() => evaluate("document.querySelector('#verComprobante img')?.naturalWidth > 0"));
        assert.deepEqual(calls.map(({ action, token }) => [action, token]), [
            ["INICIAR_VISITA", "Bearer courier-test"], ["FIRMAR", "Bearer patient-test"],
            ["RESULTADO_VISITA", "Bearer courier-test"], ["RESULTADO_VISITA", "Bearer courier-test"],
            ["RESULTADO_VISITA", "Bearer courier-test"]
        ]);
        assert.equal(calls[2].key, calls[3].key);
        assert.equal(calls[3].key, calls[4].key);
        assert.ok(calls.every(call => call.visita === visita_id && call.key?.length === 36));
    } finally {
        await browser?.cerrar();
        await new Promise(resolve => {
            server.close(resolve);
            server.closeAllConnections();
        });
    }
});
