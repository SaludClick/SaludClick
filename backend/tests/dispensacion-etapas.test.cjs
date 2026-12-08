const assert = require("node:assert/strict");
const { test } = require("node:test");
const { randomUUID, createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { once } = require("node:events");
const { fork } = require("node:child_process");
const { PGlite } = require("@electric-sql/pglite");
const { Pool } = require("pg");
const express = require("express");
const jwt = require("jsonwebtoken");
const { PDFDocument } = require("pdf-lib");
const { createDispensacion } = require("../src/services/dispensacion.service");
const { createRouter } = require("../src/routes/dispensacion.routes");

test("la matriz aprobada controla convenios, etapas, visita y constancias", async () => {
    process.env.JWT_SECRET = "dispensacion-isolated-test";
    const port = process.env.DISPENSACION_TEST_PORT;
    assert.ok(!port || (/^[1-9]\d{3,4}$/.test(port) && Number(port) <= 65535));
    const native = port && new Pool({
        host: "127.0.0.1", port: Number(port), user: "saludclick_test",
        database: "saludclick_dispensacion_test", max: 4
    });
    if (native) {
        const { rows: [target] } = await native.query("SELECT current_database() AS db, inet_server_addr()::text AS host");
        assert.deepEqual(target, { db: "saludclick_dispensacion_test", host: "127.0.0.1/32" });
    }
    const db = native ? { query: native.query.bind(native), exec: native.query.bind(native), close: () => native.end() } : new PGlite();
    const operations = createDispensacion(native || { connect: async () => ({ query: db.query.bind(db), release() {} }) });
    try {
        await db.exec(`
            CREATE TYPE "EstadoUsuario" AS ENUM ('ACTIVO','INACTIVO');
            CREATE TABLE usuarios (id int PRIMARY KEY, rol_id int, estado "EstadoUsuario" DEFAULT 'ACTIVO', nombre text, apellido text, cedula text, tipo_documento text,
                correo text, password text, correo_verificado_at timestamptz, alta_diferenciada boolean DEFAULT false);
            CREATE TABLE ips_entidades (id varchar(80) PRIMARY KEY, nombre text, nit text, activa boolean);
            CREATE TABLE eps_entidades (id text PRIMARY KEY, activa boolean);
            CREATE TABLE ips_eps (ips_id text, eps_id text, activa boolean, PRIMARY KEY(ips_id,eps_id));
            CREATE TABLE ips_accesos (usuario_id int PRIMARY KEY, ips_id varchar(80), activo boolean);
            CREATE TABLE eps_accesos (usuario_id int PRIMARY KEY, eps_id text, activo boolean);
            CREATE TABLE farmacia_sesiones (usuario_id int PRIMARY KEY, revocadas_at timestamptz);
            CREATE TABLE solicitudes (id int PRIMARY KEY, usuario_id int, estado text, tipo_entrega text,direccion text);
            CREATE TABLE detalle_solicitud (solicitud_id int, medicamento_id int, cantidad int);
            CREATE TABLE medicamentos (id int PRIMARY KEY, stock int, nombre text, requiere_formula boolean, estado text);
            CREATE TABLE farmacia_asignaciones (solicitud_id int, activa boolean, farmacia_id int);
            CREATE TABLE farmacia_solicitud_eventos (clave uuid,created_at timestamptz,solicitud_id int,estado text,farmacia_id int,cantidades jsonb);
            CREATE TABLE farmacia_formulas_autorizadas (solicitud_id int,autorizado_por int,formula_id int,activa boolean,permite_descarga boolean);
            CREATE TABLE formulas_medicas (id int,usuario_id int,estado text,tipo_mime text,nombre_original text);
            CREATE TABLE afiliado_cuentas_origen (usuario_id int PRIMARY KEY, eps_id text, verificado_at timestamptz DEFAULT now());
            INSERT INTO usuarios (id,rol_id) VALUES (1,1),(2,2),(3,3),(4,4),(5,5),(6,4),(7,3),(8,2),(9,5);
            UPDATE usuarios SET nombre='Paciente',apellido='Ficticio',cedula='10000001',tipo_documento='CC' WHERE id=2;
            UPDATE usuarios SET nombre='Domiciliario',apellido='Prueba' WHERE id=5;
            UPDATE usuarios SET estado='INACTIVO', alta_diferenciada=true, correo_verificado_at=now() WHERE id=5;
            UPDATE usuarios SET correo_verificado_at=now() WHERE id=8;
            INSERT INTO eps_entidades VALUES ('EPS-x',true);
            INSERT INTO afiliado_cuentas_origen VALUES (2,'EPS-x');
            INSERT INTO solicitudes VALUES (10,2,'PENDIENTE','DOMICILIO','Dirección ficticia'), (11,2,'PENDIENTE','RECOGER',null);
            INSERT INTO detalle_solicitud VALUES (10,23,9),(11,23,4);
            INSERT INTO medicamentos VALUES (23,3,'Medicamento ficticio',false,'DISPONIBLE');
        `);
        for (const migration of ["20261117180000_farmacia_inventario_propio", "20261123235000_revocacion_sesiones",
            "20261124000000_dispensacion_etapas", "20261124010000_stock_dispensacion", "20261125000000_adjuntos_visita",
            "20261128010000_solicitud_solo_formula", "20261128020000_dispensacion_autorizacion_pdf"]) {
            await db.exec(readFileSync(resolve(__dirname, "../prisma/migrations", migration, "migration.sql"), "utf8"));
        }
        const stock = async () => (await db.query("SELECT stock FROM medicamentos WHERE id=23")).rows[0];
        const actor = async id => (await db.query("SELECT id,rol_id,session_version AS sv FROM usuarios WHERE id=$1", [id])).rows[0];
        const grant = async (id, target, perfil, activo = true) =>
            operations.habilitarFarmacia(await actor(id), target, { perfil, activo });
        const clinic = async (id, target, perfil, extra = {}) =>
            operations.habilitarIps(await actor(id), "IPS-x", target, { perfil, activo: true, ...extra });
        const step = async (id, order, action, data = {}, key = randomUUID()) =>
            operations.procesar(await actor(id), order, action, key, data);
        const future = new Date(Date.now() + 600000).toISOString();
        const plan = { cantidades: { 23: 9 }, etapas: [{ 23: 4 }, { 23: 5 }], vence_at: future };
        await operations.configurarIps(await actor(1), "IPS-x", {
            nombre: "Prestador ficticio", nit: "999", activa: true, eps_id: "EPS-x", convenio_activo: true
        });
        await clinic(1, 4, "RESPONSABLE");
        await assert.rejects(clinic(4, 4, "CLINICO", { revision: "credencial ficticia" }), { status: 403 });
        await clinic(4, 6, "OPERATIVO");
        await assert.rejects(step(6, 10, "AUTORIZAR", plan), { status: 403 });
        await clinic(4, 6, "CLINICO", { revision: "credencial ficticia" });
        await grant(1, 3, "RESPONSABLE");
        await grant(1, 7, "RESPONSABLE");
        await grant(3, 5, "DOMICILIARIO");
        const roster = await operations.domiciliariosFarmacia(await actor(3));
        assert.deepEqual(roster.vinculados.map(item => item.id), [5]);
        assert.deepEqual(roster.disponibles.map(item => item.id), [9]);
        await assert.rejects(operations.domiciliariosFarmacia(await actor(5)), { status: 403 });
        await assert.rejects(grant(7, 5, "DOMICILIARIO"), { status: 409 });
        await assert.rejects(step(1, 10, "AUTORIZAR", plan), { status: 403 });
        await assert.rejects(step(6, 10, "AUTORIZAR", { ...plan, vence_at: "2000-01-01T00:00:00Z" }), { status: 409 });
        await step(6, 10, "AUTORIZAR", plan);
        assert.deepEqual(await step(1, 10, "ASIGNAR", { farmacia_id: 3 }),
            { solicitud_id: 10, estado: "ASIGNADA", farmacia_id: 3 });
        await assert.rejects(db.exec("UPDATE solicitudes SET estado='ENTREGADA' WHERE id=10"), { code: "23514" });
        await assert.rejects(db.exec("INSERT INTO farmacia_asignaciones(solicitud_id,activa) VALUES (10,true)"), { code: "23514" });
        await assert.rejects(step(7, 10, "PREPARAR", { cantidades: { 23: 4 } }), { status: 403 });
        await assert.rejects(step(3, 10, "PREPARAR", { cantidades: { 23: 5 } }), { status: 409 });
        const preparar = () => step(3, 10, "PREPARAR", { cantidades: { 23: 4 } });
        const asignar = () => step(3, 10, "ASIGNAR_VISITA", { domiciliario_id: 5 });
        await assert.rejects(preparar(), /existencias disponibles suficientes/);
        assert.deepEqual(await stock(), { stock: 3 });
        await db.exec("UPDATE medicamentos SET stock=9 WHERE id=23");
        await preparar();
        assert.deepEqual(await stock(), { stock: 5 });
        let { visita_id } = await asignar();
        const visits = await operations.misVisitas(await actor(5));
        assert.ok(!Object.hasOwn(visits[0], "medicamentos"));
        await step(5, 10, "INICIAR_VISITA", { visita_id });
        const document = await PDFDocument.create();
        document.addPage();
        const pdf = Buffer.from(await document.save());
        const adjunto = { visita_id, nombre: "visita.pdf", contenido: pdf.toString("base64") };
        const courier = await actor(5);
        const patient = await actor(2);
        const otherPatient = await actor(8);
        await assert.rejects(operations.adjuntarVisita(courier, 10, { ...adjunto, contenido: "AAAA" }), { status: 400 });
        const archivo = await operations.adjuntarVisita(courier, 10, adjunto);
        assert.deepEqual(await operations.adjuntarVisita(courier, 10, adjunto), archivo);
        assert.equal((await operations.misVisitas(courier))[0].adjuntos, 1);
        assert.equal((await operations.adjuntosPaciente(patient, 10))[0].id, archivo.id);
        assert.deepEqual(await operations.adjuntosPaciente(patient, 10, archivo.id), pdf);
        await assert.rejects(operations.adjuntosPaciente(otherPatient, 10, archivo.id), { status: 404 });
        await step(5, 10, "RESULTADO_VISITA", { visita_id, resultado: "AUSENCIA" });
        assert.deepEqual(await stock(), { stock: 9 });
        await preparar();
        ({ visita_id } = await asignar());
        await step(5, 10, "INICIAR_VISITA", { visita_id });
        await assert.rejects(step(5, 10, "RESULTADO_VISITA", { visita_id, resultado: "ENTREGADA" }), { status: 409 });
        await assert.rejects(operations.documentos(await actor(8), 10, false), { status: 404 });
        await step(2, 10, "AUTORIZAR_RECEPTOR", { visita_id, receptor_id: 8 });
        const { version } = await operations.documentos(await actor(8), 10, false);
        const signature = { visita_id, version, tratamiento: true, recepcion: true };
        const signatureKey = randomUUID();
        const signed = await step(8, 10, "FIRMAR", signature, signatureKey);
        assert.deepEqual(signed, { solicitud_id: 10, estado: "EN_REPARTO", visita_id });
        await step(8, 10, "FIRMAR", signature, signatureKey);
        const deliveryKey = randomUUID();
        const photo = await require("sharp")({ create: { width: 2, height: 2, channels: 3, background: "green" } }).jpeg().toBuffer();
        const { captura } = await operations.iniciarCaptura(courier, 10, { visita_id });
        await grant(3, 9, "DOMICILIARIO");
        await assert.rejects(operations.iniciarCaptura(await actor(9), 10, { visita_id }), { status: 404 });
        await assert.rejects(operations.iniciarCaptura(patient, 10, { visita_id }), { status: 403 });
        const delivery = { visita_id, resultado: "ENTREGADA", cedula: "10000001", captura,
            comprobante: { nombre: "foto.jpg", contenido: photo.toString("base64") } };
        await assert.rejects(step(5, 10, "RESULTADO_VISITA", { ...delivery, captura: undefined }), { status: 409 });
        await assert.rejects(step(5, 10, "RESULTADO_VISITA", { ...delivery, captura: captura + "x" }), { status: 409 });
        const expired = jwt.sign({ ...jwt.decode(captura), exp: Math.floor(Date.now() / 1000) - 1 }, process.env.JWT_SECRET);
        await assert.rejects(step(5, 10, "RESULTADO_VISITA", { ...delivery, captura: expired }), { status: 409 });
        await assert.rejects(step(5, 10, "RESULTADO_VISITA", { ...delivery,
            comprobante: { nombre: "foto.jpg", contenido: adjunto.contenido } }), { status: 400 });
        await assert.rejects(step(5, 10, "RESULTADO_VISITA", { ...delivery,
            comprobante: { nombre: adjunto.nombre, contenido: adjunto.contenido } }), { status: 409 });
        await db.exec(`
            CREATE FUNCTION fallar_foto_prueba() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN RAISE EXCEPTION 'fallo ficticio al confirmar fotografía'; END
            $$;
            CREATE TRIGGER fallar_foto_prueba BEFORE INSERT ON dispensacion_eventos
            FOR EACH ROW WHEN (NEW.accion='RESULTADO_VISITA') EXECUTE FUNCTION fallar_foto_prueba();
        `);
        await assert.rejects(step(5, 10, "RESULTADO_VISITA", delivery, deliveryKey), /fallo ficticio/);
        assert.equal((await db.query("SELECT count(*)::int AS total FROM dispensacion_adjuntos WHERE visita_id=$1", [visita_id])).rows[0].total, 0);
        assert.equal((await operations.misVisitas(courier))[0].puede_finalizar, true);
        await db.exec("DROP TRIGGER fallar_foto_prueba ON dispensacion_eventos");
        if (native) {
            const attempts = await Promise.allSettled([
                step(5, 10, "RESULTADO_VISITA", delivery, deliveryKey),
                step(5, 10, "RESULTADO_VISITA", delivery)
            ]);
            const winner = attempts.findIndex(attempt => attempt.status === "fulfilled");
            assert.equal(attempts.filter(attempt => attempt.status === "fulfilled").length, 1);
            assert.equal(attempts[1 - winner].reason.status, 409);
            if (winner === 1) await assert.rejects(step(5, 10, "RESULTADO_VISITA", delivery, deliveryKey), { status: 409 });
        } else await step(5, 10, "RESULTADO_VISITA", delivery, deliveryKey);
        const history = await operations.historialEntregas(await actor(3), {});
        const received = history.entregas.find(item => item.solicitud_id === 10 && item.comprobante);
        assert.ok(received);
        assert.equal(received.nombre, "Paciente");
        assert.equal(received.cedula, "10000001");
        assert.deepEqual(received.medicamentos, [{ nombre: "Medicamento ficticio", cantidad: 4 }]);
        assert.equal(received.domiciliario, "Domiciliario Prueba");
        assert.ok(Number.isFinite(Date.parse(received.fecha)));
        const pharmacyFiles = await operations.comprobantesPedido(await actor(3), 10);
        assert.equal(pharmacyFiles.length, 1);
        assert.deepEqual(Buffer.from((await operations.comprobantesPedido(await actor(3), 10, pharmacyFiles[0].id)).contenido), photo);
        const ipsHistory = await operations.historialEntregas(await actor(6), {});
        assert.ok(ipsHistory.entregas.some(item => item.solicitud_id === 10 && item.comprobante));
        const ipsFiles = await operations.comprobantesPedido(await actor(6), 10);
        assert.equal(ipsFiles.length, 1);
        assert.deepEqual(Buffer.from((await operations.comprobantesPedido(await actor(6), 10, ipsFiles[0].id)).contenido), photo);
        const summary = await operations.misVisitas(courier, true, { buscar: "Ficticio", estado: "PARCIAL" });
        assert.equal(summary.completadas[0].comprobante_id, pharmacyFiles[0].id);
        assert.equal(summary.paginas, 1);
        assert.deepEqual((await operations.misVisitas(courier, true, { estado: "ENTREGADA" })).completadas, []);
        await assert.rejects(operations.comprobantesPedido(await actor(9), 10, pharmacyFiles[0].id), { status: 404 });
        await assert.rejects(operations.iniciarCaptura(courier, 10, { visita_id }), { status: 404 });
        await assert.rejects(operations.adjuntarVisita(courier, 10, { ...adjunto, visita_id }), { status: 404 });
        await grant(3, 9, "DOMICILIARIO", false);
        const actualKey = (await db.query("SELECT clave FROM dispensacion_eventos WHERE solicitud_id=10 AND accion='RESULTADO_VISITA' ORDER BY fecha DESC LIMIT 1")).rows[0].clave;
        await step(5, 10, "RESULTADO_VISITA", delivery, actualKey);
        await step(5, 10, "RESULTADO_VISITA", { ...delivery, captura: expired }, actualKey);
        const writes = await db.query(`SELECT
            (SELECT count(*)::int FROM dispensacion_adjuntos WHERE visita_id=$1) AS fotos,
            (SELECT count(*)::int FROM dispensacion_eventos WHERE solicitud_id=10
                AND accion='RESULTADO_VISITA' AND entrada->>'resultado'='ENTREGADA') AS cierres,
            (SELECT count(*)::int FROM farmacia_stock_eventos WHERE solicitud_id=10) AS movimientos_legados`, [visita_id]);
        assert.deepEqual(writes.rows[0], { fotos: 1, cierres: 1, movimientos_legados: 0 });
        assert.deepEqual(await stock(), { stock: 5 });
        await assert.rejects(step(5, 10, "RESULTADO_VISITA", { visita_id, resultado: "DEVOLUCION" }, deliveryKey), { status: 409 });
        const saved = (await db.query("SELECT estado,saldo,etapa_indice,saldo_etapa FROM dispensaciones_etapas WHERE solicitud_id=10")).rows[0];
        assert.deepEqual(saved, { estado: "PARCIAL", saldo: { 23: 5 }, etapa_indice: 1, saldo_etapa: { 23: 5 } });
        const copies = await operations.documentos(await actor(2), 10, true);
        assert.equal(copies.length, 2);
        for (const copy of copies) {
            assert.equal(createHash("sha256").update(copy.documento).digest("hex"), copy.sha256);
            assert.equal(JSON.parse(copy.documento).calidad, "RECEPTOR_AUTORIZADO");
        }
        await step(3, 10, "PREPARAR", { cantidades: { 23: 5 } });
        ({ visita_id } = await asignar());
        await step(5, 10, "INICIAR_VISITA", { visita_id });
        await step(2, 10, "FIRMAR", { ...signature, visita_id });
        await operations.adjuntarVisita(await actor(5), 10, { ...adjunto, visita_id });
        const reconciliacion = { visita_id, referencia: "verificación ficticia de recepción" };
        await assert.rejects(step(5, 10, "CONCILIAR_VISITA", reconciliacion), { status: 403 });
        await assert.rejects(step(7, 10, "CONCILIAR_VISITA", reconciliacion), { status: 403 });
        await assert.rejects(step(3, 10, "CONCILIAR_VISITA", reconciliacion), { status: 409 });
        await assert.rejects(step(5, 10, "RESULTADO_VISITA", { visita_id, resultado: "DEVOLUCION" }), { status: 409 });
        const revoked = await actor(5);
        await grant(3, 5, "DOMICILIARIO", false);
        await assert.rejects(operations.misVisitas(revoked), { status: 401 });
        const reconciliationKey = randomUUID();
        await db.exec(`
            CREATE FUNCTION fallar_cierre_prueba() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN RAISE EXCEPTION 'fallo ficticio de bitácora'; END
            $$;
            CREATE TRIGGER fallar_cierre_prueba BEFORE INSERT ON dispensacion_eventos
            FOR EACH ROW WHEN (NEW.accion='CONCILIAR_VISITA') EXECUTE FUNCTION fallar_cierre_prueba();
        `);
        await assert.rejects(step(3, 10, "CONCILIAR_VISITA", reconciliacion, reconciliationKey), /fallo ficticio/);
        assert.deepEqual(await stock(), { stock: 0 });
        assert.equal((await db.query("SELECT estado FROM dispensaciones_etapas WHERE solicitud_id=10")).rows[0].estado, "EN_REPARTO");
        assert.equal((await db.query("SELECT id FROM farmacia_stock_eventos WHERE clave=$1", [reconciliationKey])).rows.length, 0);
        await db.exec("DROP TRIGGER fallar_cierre_prueba ON dispensacion_eventos");
        const result = await step(3, 10, "CONCILIAR_VISITA", reconciliacion, reconciliationKey);
        assert.equal(result.estado, "ENTREGADA");
        assert.deepEqual(Buffer.from((await operations.comprobantesPedido(await actor(3), 10, result.comprobante_id)).contenido), pdf);
        assert.deepEqual(result.saldo, { 23: 0 });
        assert.deepEqual(await step(3, 10, "CONCILIAR_VISITA", reconciliacion, reconciliationKey),
            JSON.parse(JSON.stringify(result)));
        const audited = (await db.query("SELECT actor_id, entrada FROM dispensacion_eventos WHERE clave=$1", [reconciliationKey])).rows[0];
        assert.deepEqual(audited, { actor_id: 3, entrada: reconciliacion });
        assert.equal((await operations.documentos(await actor(2), 10, true)).length, 4);
        assert.deepEqual(await stock(), { stock: 0 });
        const deliveries = await db.query(`SELECT actor_id,resultado FROM dispensacion_eventos WHERE solicitud_id=10 AND accion IN ('RESULTADO_VISITA','CONCILIAR_VISITA') AND resultado ? 'entrega' ORDER BY fecha`);
        assert.equal(deliveries.rows.length, 2);
        assert.equal(deliveries.rows[0].resultado.entrega.medicamentos[0].cantidad, 4);
        assert.equal(deliveries.rows[1].resultado.entrega.medicamentos[0].cantidad, 5);
        await db.exec("INSERT INTO farmacia_existencias (farmacia_id,medicamento_id,cantidad) VALUES (3,23,0)");
        await db.query(`INSERT INTO farmacia_stock_eventos (farmacia_id,medicamento_id,solicitud_id,actor_id,tipo,cantidad,clave,huella,referencia)
            VALUES (3,23,11,3,'ENTREGA',1,$1,$2,'Movimiento histórico ficticio')`, [randomUUID(), "0".repeat(64)]);
        await assert.rejects(step(6, 11, "AUTORIZAR", { cantidades: { 23: 1 }, vence_at: future }), /movimientos históricos/);
        await grant(3, 5, "DOMICILIARIO");
        assert.equal((await operations.misVisitas(await actor(5))).length, 0);

        const app = express();
        app.use(express.json());
        app.use("/desactivada", createRouter({ service: operations, enabled: () => false }));
        app.use("/dispensacion", createRouter({ service: operations, enabled: () => true }));
        const server = app.listen(0, "127.0.0.1");
        try {
            await once(server, "listening");
            const base = `http://127.0.0.1:${server.address().port}`;
            process.env.JWT_SECRET = "dispensacion-isolated-test";
            const token = jwt.sign(await actor(5), process.env.JWT_SECRET, { expiresIn: "5m" });
            const headers = { Authorization: `Bearer ${token}` };
            const pharmacyToken = jwt.sign(await actor(3), process.env.JWT_SECRET, { expiresIn: "5m" });
            const rosterResponse = await fetch(`${base}/dispensacion/farmacia/domiciliarios`, {
                headers: { Authorization: `Bearer ${pharmacyToken}` }
            });
            assert.equal(rosterResponse.status, 200);
            assert.deepEqual((await rosterResponse.json()).datos.disponibles.map(item => item.id), [9]);
            assert.equal((await fetch(`${base}/desactivada/mis-visitas`, { headers })).status, 404);
            assert.equal((await fetch(`${base}/dispensacion/mis-visitas`)).status, 401);
            assert.deepEqual(await (await fetch(`${base}/dispensacion/mis-visitas`, { headers })).json(), { ok: true, datos: [] });
            assert.equal((await fetch(`${base}/dispensacion/solicitudes/10`, { headers })).status, 404);
            const proof = `${base}/dispensacion/solicitudes/10/adjuntos/${pharmacyFiles[0].id}`;
            for (const userId of [1, 2, 3, 5, 6, 7]) {
                const access = { Authorization: "Bearer " + jwt.sign(await actor(userId), process.env.JWT_SECRET, { expiresIn: "5m" }) };
                const response = await fetch(proof + "?tipo=comprobante", { headers: access });
                assert.equal(response.status, { 1: 403, 2: 403, 3: 200, 5: 200, 6: 200, 7: 404 }[userId]);
                assert.equal(response.headers.get("cache-control"), "no-store");
                if (response.ok) {
                    assert.equal(response.headers.get("content-type"), "image/jpeg");
                    assert.deepEqual(Buffer.from(await response.arrayBuffer()), photo);
                } else await response.body.cancel();
            }
            const patientToken = jwt.sign(await actor(2), process.env.JWT_SECRET, { expiresIn: "5m" });
            assert.equal((await fetch(proof, { headers: { Authorization: "Bearer " + patientToken } })).status, 404);
            for (const method of ["PUT", "PATCH", "DELETE"]) {
                assert.equal((await fetch(proof + "?tipo=comprobante", { method, headers })).status, 404);
            }
        } finally {
            await new Promise(resolve => {
                server.close(resolve);
                server.closeAllConnections();
            });
        }

        if (!native) return;
        const restartToken = jwt.sign(await actor(5), process.env.JWT_SECRET, { expiresIn: "5m" });
        const restarted = [];
        for (let boot = 0; boot < 2; boot++) {
            const child = fork(resolve(__dirname, "support/dispensacion-restart.cjs"), [port]);
            const exited = once(child, "exit");
            try {
                const [address] = await Promise.race([
                    once(child, "message", { signal: AbortSignal.timeout(15000) }),
                    exited.then(([code]) => { throw new Error("El backend aislado terminó al iniciar: " + code); })
                ]);
                const url = `http://127.0.0.1:${address.port}/solicitudes/10/adjuntos/${pharmacyFiles[0].id}?tipo=comprobante`;
                const response = await fetch(url, {
                    headers: { Authorization: "Bearer " + restartToken }, signal: AbortSignal.timeout(5000)
                });
                assert.equal(response.status, 200);
                assert.deepEqual(Buffer.from(await response.arrayBuffer()), photo);
                restarted.push(address.pid);
            } finally {
                if (child.connected) child.send("stop");
                const [code] = await exited;
                assert.equal(code, 0);
            }
        }
        assert.notEqual(restarted[0], restarted[1]);
    } finally {
        await db.close();
    }
});
