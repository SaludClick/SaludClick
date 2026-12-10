const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { once } = require('node:events');
const { Pool } = require('pg');
const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const { PDFDocument } = require('pdf-lib');

test('integración puntual de Vitalix, solicitudes y entrega con PostgreSQL aislado', { timeout: 90000 }, async t => {
    const load = createRequire(require.resolve('@prisma/dev', {
        paths: [path.dirname(require.resolve('prisma/package.json'))]
    }));
    const { PGlite } = load('@electric-sql/pglite');
    const { PGLiteSocketServer } = load('@electric-sql/pglite-socket');
    const memory = await PGlite.create();
    const eps = await PGlite.create();
    const socket = new PGLiteSocketServer({ db: memory, port: 0, host: '127.0.0.1', maxConnections: 1 });
    const epsSocket = new PGLiteSocketServer({ db: eps, port: 0, host: "127.0.0.1", maxConnections: 1 });
    const privateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'saludclick-modulos-'));
    const downloadFolder = path.join(privateRoot, 'descarga');
    let pool, prisma, server, pharmacyBrowser, patientBrowser, evidenceBrowser;
    const cache = (name, exports) => { require.cache[require.resolve(name)] = { exports, loaded: true }; };
    try {
        const migrations = path.join(__dirname, '../prisma/migrations');
        for (const name of fs.readdirSync(migrations, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort()) {
            if (name.startsWith('20261111190000')) {
                await memory.exec("INSERT INTO roles(id,nombre) VALUES(2,'usuario') ON CONFLICT DO NOTHING");
            }
            await memory.exec(fs.readFileSync(path.join(migrations, name, 'migration.sql'), 'utf8'));
        }
        await socket.start();
        pool = new Pool({ connectionString: 'postgresql://postgres@' + socket.getServerConn() + '/postgres', max: 1 });
        prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
        cache('../src/config/database', pool);
        cache('../src/config/prisma', prisma);
        cache('../src/config/formulas-privadas', privateRoot);
        await eps.exec(fs.readFileSync(path.join(migrations, '20261111160000_create_afiliados', 'migration.sql'), 'utf8')
            .replaceAll(' REFERENCES "usuarios"("id") ON DELETE RESTRICT', ''));
        await eps.exec(`INSERT INTO afiliados (id,nombres,apellidos,tipo_documento,documento,fecha_nacimiento,
            telefono,correo,direccion,ciudad,regimen,estado,eps_id)
            VALUES ('persona-aislada','Persona 2','Aislada','CC','10002','1990-01-01','',
                'persona2@example.test','Calle de prueba 123','','Contributivo','activo','aislada')`);
        await epsSocket.start();
        process.env.EPS_DATABASE_URL = 'postgresql://postgres@' + epsSocket.getServerConn() + '/postgres?sslmode=disable';
        process.env.EPS_DATABASE_SCHEMA = 'public';
        const mail = [];
        require('nodemailer').createTransport = () => ({
            sendMail: async message => { mail.push(message); return { accepted: [message.to] }; }
        });
        Object.assign(process.env, {
            JWT_SECRET: randomBytes(32).toString('hex'), FRONTEND_URL: 'https://saludclick.example.test',
            RESEND_API_KEY: '', RESEND_FROM: '', NODE_ENV: 'test',
            FARMACIA_OPERACION_ENABLED: 'true', FARMACIA_INVENTARIO_PROPIO_ENABLED: 'true',
            FARMACIA_NOTIFICACIONES_ENABLED: 'true', DISPENSACION_ETAPAS_ENABLED: 'true'
        });
        await memory.exec(`
            INSERT INTO roles(id,nombre) VALUES(1,'admin'),(2,'PACIENTE'),(3,'farmacia'),(4,'EPS'),(5,'domiciliario')
            ON CONFLICT(id) DO UPDATE SET nombre=EXCLUDED.nombre;
            INSERT INTO usuarios(id,rol_id,estado,nombre,apellido,correo,cedula,tipo_documento,password)
            SELECT id,rol,'ACTIVO','Persona '||id,'Aislada','persona'||id||'@example.test',
                '1000'||id,'CC','fixture' FROM (VALUES (1,1),(2,2),(3,3),(4,4),(5,5),(6,3),(7,4),(8,2),(9,5)) AS a(id,rol);
            SELECT setval(pg_get_serial_sequence('usuarios','id'),100);
            INSERT INTO eps_entidades(id,nombre,nit,correo,telefono,direccion,ciudad,activa)
            VALUES('aislada','Entidad aislada','987','entidad@example.test','','','',true),
                  ('externa','Entidad externa','986','externa@example.test','','','',true);
            INSERT INTO ips_entidades(id,nombre,nit,activa) VALUES('ips-a','IPS A','123',true),('ips-b','IPS B','124',true);
            INSERT INTO ips_eps VALUES('ips-a','aislada',true),('ips-b','aislada',true);
            INSERT INTO ips_accesos(usuario_id,ips_id,activo,clinico) VALUES(4,'ips-a',true,true),(7,'ips-b',true,true);
            INSERT INTO eps_farmacias(eps_id,farmacia_id,activa) VALUES('aislada',3,true),('externa',6,true);
            INSERT INTO afiliado_cuentas_origen(usuario_id,afiliado_id,eps_id,verificado_por)
            VALUES(2,'persona-aislada','aislada',1);
            INSERT INTO farmacia_rutas_eps(eps_id,farmacia_id,autorizado_por) VALUES('aislada',3,1);
            INSERT INTO farmacia_personal_dispensacion(usuario_id,farmacia_id,perfil)
            VALUES(3,3,'RESPONSABLE'),(6,6,'RESPONSABLE'),(9,3,'DOMICILIARIO');
            INSERT INTO categorias(id,nombre) VALUES(1,'Aislada');
            INSERT INTO medicamentos(id,nombre,categoria_id,precio,stock,estado,requiere_formula)
            VALUES(1,'Medicamento ficticio',1,10,9,'DISPONIBLE',true),
                  (2,'Otro medicamento ficticio',1,10,8,'DISPONIBLE',true);
            INSERT INTO farmacia_existencias(farmacia_id,medicamento_id,cantidad) VALUES(3,1,9);
        `);
        server = require('node:http').createServer();
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        process.env.PORT = String(server.address().port);
        const app = require('../src/app');
        const pharmacyEvents=[];
        app.set('farmaciaNotificationEvents', async recipients=>{ pharmacyEvents.push(recipients); });
        server.on('request', app);
        const origin = 'http://127.0.0.1:' + server.address().port + '/api';
        const { generarToken } = require('../src/utils/jwt');
        const tokens = new Map((await memory.query('SELECT * FROM usuarios')).rows.map(user => [user.id, generarToken(user)]));
        const request = async (route, { user, authorization, method = 'GET', body, key, status = 200, binary = false } = {}) => {
            const response = await fetch(origin + route, { method, headers: {
                ...(user ? { Authorization: 'Bearer ' + tokens.get(user) } : {}),
                ...(authorization ? { Authorization: authorization } : {}),
                ...(body ? { 'Content-Type': 'application/json' } : {}),
                ...(key ? { 'Idempotency-Key': key } : {})
            }, ...(body ? { body: JSON.stringify(body) } : {}) });
            if (response.status !== status) assert.fail(method + ' ' + route + ' → ' + response.status + ' ' + await response.text());
            if(binary){
                assert.equal(response.headers.get('cache-control'),'no-store');
                const type=typeof binary === 'string' ? binary :
                    route.includes('/documento-identidad')?'application/octet-stream':'application/pdf';
                assert.equal(response.headers.get('content-type')?.split(';')[0],type);
                return Buffer.from(await response.arrayBuffer());
            }
            return response.json();
        };
        const makePdf = async title => {
            const doc = await PDFDocument.create();
            doc.setTitle(title);
            doc.addPage();
            return Buffer.from(await doc.save());
        };
        const courierSummary = async user => (await request('/dispensacion/mis-visitas?resumen=1', { user })).datos;
        const ipsSummary = async user => (await request('/dispensacion/autorizaciones?resumen=1', { user })).datos.resumen;
        const pharmacySummary = async user => (await request('/farmacia/dashboard/estadisticas', { user })).operacion;
        const pdf = await makePdf('Documento ficticio');
        const file = { nombre: 'ficticio.pdf', contenido: pdf.toString('base64') };
        const visitor = 'Vitalix ' + randomBytes(32).toString('hex');
        await t.test('Vitalix, acceso al PDF y activación', async () => {
            const payload = { contenido: 'Solicitud de activación', idempotency_key: randomUUID(), solicitud_identidad: {
                documento: file, datos: { tipo_alta: 'PACIENTE', nombre: 'Alta', apellido: 'Ficticia',
                    correo: 'alta@example.test', cedula: '10999', tipo_documento: 'CC' }
            } };
            const send = authorization => request('/administrativo/visitante/mensajes', { method: 'POST', authorization, body: payload });
            const sent = await send(visitor);
            assert.equal((await send(visitor)).caso.id, sent.caso.id);
            const summary = (await request('/administrativo/dashboard', { user: 1 })).estadisticas;
            assert.equal(summary.solicitudes.cuentas_pendientes, 1);
            assert.equal(summary.usuarios.ips_activas, 2);
            assert.equal(summary.usuarios.farmacias, 2);
            assert.equal(summary.usuarios.domiciliarios, 2);
            assert.ok(Array.isArray(summary.actividad));
            const route = '/administrativo/atenciones/' + sent.caso.id;
            const detail = await request(route, { user: 1 });
            assert.equal(detail.mensajes.length, 1);
            assert.equal(detail.solicitud_identidad.nombre_pdf, file.nombre);
            assert.ok((await request('/administrativo/notificaciones', { user: 1 })).notificaciones.some(row => row.caso_id === sent.caso.id));
            assert.deepEqual(await request(route + '/documento-identidad', { user: 1, binary: true }), pdf);
            await request(route + '/documento-identidad', { user: 2, status: 403 });
            await request(route + '/documento-identidad', { status: 401 });
            const approved = await request(route, { user: 1, method: 'PATCH', body: { decision: 'APROBADA' } });
            assert.equal(approved.invitacion, 'ACEPTADA');
            assert.equal(approved.solicitud_identidad.validado_por, 1);
            const token = /#token=([a-f0-9]+)/.exec(mail[0].text)?.[1];
            assert.ok(token);
            await request('/auth/restablecer', { method: 'POST', body: { token, password: 'Ficticia-only-2026!' } });
            assert.equal((await memory.query("SELECT estado FROM usuarios WHERE correo='alta@example.test'")).rows[0].estado, 'ACTIVO');
            const visitor2='Vitalix '+randomBytes(32).toString('hex');
            const rejectedCase=await request('/administrativo/visitante/mensajes',{
                method:'POST',authorization:visitor2,body:{...payload,idempotency_key:randomUUID(),
                    solicitud_identidad:{documento:file,datos:{...payload.solicitud_identidad.datos,
                        correo:'revision@example.test',cedula:'10998'}}}
            });
            const rejection='/administrativo/atenciones/'+rejectedCase.caso.id;
            await request(rejection,{user:1,method:'PATCH',status:400,body:{decision:'RECHAZADA'}});
            await request(rejection,{user:1,method:'PATCH',body:{decision:'RECHAZADA',motivo:'Documento ficticio no coincide'}});
            const status=await request('/administrativo/visitante/conversacion',{authorization:visitor2});
            assert.deepEqual(status.solicitud_identidad,{estado:'RECHAZADA',motivo:'Documento ficticio no coincide'});
        });

        await t.test('fórmula, autorización, despacho, entrega, existencias e historial', async () => {
            const roster = async () => (await request('/dispensacion/farmacia/domiciliarios', { user: 3 })).datos;
            assert.ok((await roster()).disponibles.some(courier => courier.id === 5));
            await request('/dispensacion/farmacia/personal/5', {
                user: 3, method: 'PUT', body: { perfil: 'DOMICILIARIO', activo: true }
            });
            assert.ok((await roster()).vinculados.some(courier => courier.id === 5));
            const {rows:[linkedCourier]}=await memory.query('SELECT * FROM usuarios WHERE id=5');
            tokens.set(5, generarToken(linkedCourier));
            const authPdf = await makePdf('Autorización ficticia');
            const proof = await makePdf('Recepción ficticia');
            let key = randomUUID(), browserOrder, open;
            if (process.env.VERIFICAR_UI_FORMULAS === '1') {
                const { abrirEdge } = require('./support/afiliados-edge.cjs');
                const WebSocketClient = require('ws');
                const baseUrl = origin.slice(0, -4);
                open = async (browser, user, route) => {
                    const go = url => browser.send('Page.navigate', { url: baseUrl + url });
                    await go('/api/health');
                    await browser.until(() => browser.evaluate('location.origin === ' + JSON.stringify(baseUrl)));
                    const account = { id: user, nombre: 'Persona ' + user, apellido: 'Aislada', rol_id: user };
                    await browser.evaluate(`sessionStorage.setItem('saludclick_token', ${JSON.stringify(tokens.get(user))});
                        sessionStorage.setItem('saludclick_user', ${JSON.stringify(JSON.stringify(account))});`);
                    await go(route);
                    await browser.until(() => browser.evaluate('location.pathname === ' + JSON.stringify(route)));
                };
                pharmacyBrowser = await abrirEdge({ WebSocketClient });
                const responses = [];
                pharmacyBrowser.onEvent('Network.responseReceived', ({response}) => {
                    if (response.url.startsWith(baseUrl)) responses.push([new URL(response.url).pathname, response.status]);
                });
                await open(pharmacyBrowser, 3, '/pages/farmacia-solicitudes.html');
                await pharmacyBrowser.until(() => pharmacyBrowser.evaluate(
                    "document.getElementById('farmaciaOrdersStatus')?.textContent === 'No hay solicitudes asignadas.'")).catch(async error => {
                    const status = await pharmacyBrowser.evaluate(`[location.pathname, document.readyState,
                        document.getElementById('farmaciaAccessStatus')?.textContent,
                        document.getElementById('farmaciaOrdersStatus')?.textContent]`);
                    const module = await pharmacyBrowser.evaluate("import('/js/farmacia.js').then(() => 'ok', e => e.message)");
                    throw new Error(JSON.stringify({status, module, responses, errors: pharmacyBrowser.errores}), { cause: error });
                });
                patientBrowser = await abrirEdge({ WebSocketClient });
                await open(patientBrowser, 2, '/pages/pedidos.html');
                await patientBrowser.until(() => patientBrowser.evaluate(
                    "document.getElementById('estadoSeguimiento')?.textContent.includes('Todavía no tienes solicitudes')"));
                const sourceFile = path.join(privateRoot, file.nombre);
                fs.writeFileSync(sourceFile, pdf);
                const {root} = await patientBrowser.send('DOM.getDocument');
                const {nodeId} = await patientBrowser.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#archivoSolicitudFormula' });
                await patientBrowser.send('DOM.setFileInputFiles', { nodeId, files: [sourceFile] });
                const stop = patientBrowser.onEvent('Network.requestWillBeSent', ({request: outgoing}) => {
                    if (outgoing.method !== 'POST' || outgoing.url !== origin + '/pedidos') return;
                    key = Object.entries(outgoing.headers).find(([name]) => name.toLowerCase() === 'idempotency-key')?.[1];
                });
                await patientBrowser.evaluate(`document.querySelector('#nuevaSolicitudFormula input[type=checkbox]').click();
                    document.querySelector('#nuevaSolicitudFormula button').click();`);
                await patientBrowser.until(() => patientBrowser.evaluate(
                    "/Fórmula enviada. Solicitud #[1-9]/.test(document.querySelector('#resultadoSolicitudFormula').textContent)")).catch(async error => {
                    const status = await patientBrowser.evaluate(`[location.pathname, document.getElementById('resultadoSolicitudFormula')?.textContent,
                        document.getElementById('archivoSolicitudFormula')?.files[0]?.size,
                        document.querySelector('#nuevaSolicitudFormula input[type=checkbox]')?.checked]`);
                    throw new Error(JSON.stringify({ status, errors: patientBrowser.errores }), { cause: error });
                });
                stop();
                assert.ok(key);
                browserOrder = Number(await patientBrowser.evaluate(
                    "document.querySelector('#resultadoSolicitudFormula').textContent.split('#')[1]"));
                await pharmacyBrowser.until(() => pharmacyBrowser.evaluate(
                    `document.querySelector('.farmacia-order')?.innerText.includes('Solicitud #${browserOrder}')`), 25000);
                const row = await pharmacyBrowser.evaluate("document.querySelector('.farmacia-order').innerText");
                for (const value of ['Persona 2 Aislada', '10002', 'Pendiente de autorización IPS', 'Ver fórmula', 'Descargar PDF']) {
                    assert.ok(row.includes(value), row);
                }
                await pharmacyBrowser.evaluate(
                    "Array.from(document.querySelectorAll('#farmaciaOrders .farmacia-formula-card button')).find(b => b.textContent === 'Ver fórmula').click()");
                await pharmacyBrowser.until(() => pharmacyBrowser.evaluate(
                    "Boolean(document.querySelector('#farmaciaFormulaViewer[open] iframe[src^=blob]'))"));
                await pharmacyBrowser.evaluate("document.getElementById('farmaciaFormulaCerrar').click()");
                fs.mkdirSync(downloadFolder);
                await pharmacyBrowser.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadFolder });
                await pharmacyBrowser.evaluate(
                    "Array.from(document.querySelectorAll('#farmaciaOrders .farmacia-formula-card button')).find(b => b.textContent === 'Descargar PDF').click()");
                const downloaded = path.join(downloadFolder, file.nombre);
                await pharmacyBrowser.until(() => fs.existsSync(downloaded));
                assert.deepEqual(fs.readFileSync(downloaded), pdf);
                await pharmacyBrowser.evaluate("document.querySelector('.farmacia-order [data-detail]').click()");
                await pharmacyBrowser.until(() => pharmacyBrowser.evaluate(
                    "Array.from(document.querySelectorAll('#farmaciaSolicitudDetalle button')).some(b => b.textContent === 'Ver fórmula médica')"));
                assert.equal(await pharmacyBrowser.evaluate(
                    "!!document.querySelector('#farmaciaSolicitudDetalle input[type=search]')"), false);
            }
            await request('/pedidos', { user: 8, method: 'POST', key: randomUUID(), status: 409, body: { formulaPdf: file } });
            assert.deepEqual((await memory.query('SELECT id FROM solicitudes WHERE usuario_id=8')).rows, []);
            const submitOrder = () => request('/pedidos', { user: 2, method: 'POST', key, status: 201, body: { formulaPdf: file } });
            const { solicitudId: id } = await submitOrder();
            assert.equal((await submitOrder()).solicitudId, id);
            if (browserOrder) assert.equal(id, browserOrder);
            const listing = (await request('/farmacia/pedidos?pagina=1&estado=todas', { user: 3 })).pedidos;
            assert.equal(listing[0].id, id);
            assert.equal(listing[0].estado_dispensacion, null);
            assert.deepEqual(listing[0].usuario, { nombre: 'Persona 2', apellido: 'Aislada', tipo_documento: 'CC', cedula: '10002' });
            assert.equal(listing[0].formulas[0].permite_descarga, true);
            assert.deepEqual((await request('/farmacia/pedidos', { user: 6 })).pedidos, []);
            await request('/pedidos', {user:2,method:'POST',key:randomUUID(),status:400,
                body:{formulaPdf:{nombre:file.nombre,contenido:'AAAA'}}});
            const order = '/farmacia/pedidos/' + id;
            const first = (await request(order, { user: 3 })).pedido;
            assert.equal(first.estado, 'PENDIENTE');
            assert.equal(first.usuario.cedula, '10002');
            assert.deepEqual(await request(order + '/formulas/' + first.formulas[0].id, { user: 3, binary: true }), pdf);
            assert.deepEqual(await request(order + '/formulas/' + first.formulas[0].id + '?descarga=1', { user: 3, binary: true }), pdf);
            await memory.query('UPDATE medicamentos SET requiere_formula=NULL WHERE id=1');
            if(process.env.SOLICITUD_HISTORICA==='1'){
                await memory.query("UPDATE solicitudes SET solo_formula=false,estado='APROBADA' WHERE id=$1",[id]);
                await memory.query("INSERT INTO detalle_solicitud(solicitud_id,medicamento_id,cantidad,precio,subtotal) VALUES($1,1,2,10,20),($1,2,3,10,30)", [id]);
            }
            await request(order + '/formulas/' + first.formulas[0].id + '?descarga=1', { user: 6, status: 404 });
            await request(order, { user: 6, status: 404 });
            const base = '/dispensacion/solicitudes/' + id;
            const step = (user, action, body, status = 200, operation = randomUUID()) =>
                request(base + '/etapas/' + action, { user, method: 'POST', body, key: operation, status });
            const deadline = new Date(Math.ceil((Date.now() + 600000) / 60000) * 60000).toISOString();
            const fileAuth = { nombre: 'autorizacion.pdf', contenido: authPdf.toString('base64'), vence_at: deadline };
            assert.deepEqual(await ipsSummary(4), { pacientes: 1, pendientes: 1, enviadas: 0, en_reparto: 0 });
            assert.equal((await pharmacySummary(3)).formulasRecibidas, 1);
            const directAuthorization = { ...fileAuth, afiliado_id: 'persona-aislada' };
            const postAuthorization = status => request('/dispensacion/autorizaciones', {
                user: 4, method: 'POST', key: randomUUID(), status, body: directAuthorization
            });
            const scannerEnv = ['NODE_ENV', 'RENDER', 'PRIVATE_SCAN_URL', 'PRIVATE_SCANNER_WORKER'];
            const originalScannerEnv = scannerEnv.map(name => process.env[name]);
            try {
                process.env.NODE_ENV = 'production';
                process.env.RENDER = 'true';
                delete process.env.PRIVATE_SCAN_URL;
                delete process.env.PRIVATE_SCANNER_WORKER;
                assert.deepEqual(await postAuthorization(503), {
                    ok: false, mensaje: 'No fue posible completar la operación.'
                });
            } finally {
                scannerEnv.forEach((name, index) => {
                    const value = originalScannerEnv[index];
                    if (value === undefined) delete process.env[name];
                    else process.env[name] = value;
                });
            }
            await postAuthorization(409);
            assert.equal((await memory.query(
                'SELECT count(*)::int AS total FROM ips_autorizaciones_afiliado'
            )).rows[0].total, 0);
            await request('/dispensacion/autorizaciones?resumen=1', { user: 5, status: 403 });
            await request('/dispensacion/autorizaciones', {
                user: 4, method: 'POST', key: randomUUID(), status: 409, body: { ...fileAuth, paciente_id: 2 }
            });
            assert.deepEqual((await memory.query('SELECT id FROM solicitudes WHERE usuario_id=2')).rows, [{ id }]);
            await step(2, 'ENVIAR_AUTORIZACION', fileAuth, 403);
            await step(4, 'ENVIAR_AUTORIZACION', { ...fileAuth, paciente_id: 8 }, 409);
            if (browserOrder) {
                await pharmacyBrowser.evaluate("document.getElementById('farmaciaSolicitudCerrar').click()");
                await open(patientBrowser, 4, '/pages/ips.html');
                await patientBrowser.until(() => patientBrowser.evaluate(
                    "document.querySelector('[data-ips-metrica=pacientes]')?.textContent === '1'"));
                const modules = await patientBrowser.evaluate(`Array.from(document.querySelectorAll('#roleSidebar nav a'), link => [link.textContent.trim(), link.getAttribute('href')])`);
                assert.deepEqual(modules, [
                    ['Dashboard', '/pages/ips.html'], ['Afiliados', '#ips-afiliados'],
                    ['Farmacias vinculadas', '#ips-farmacias'], ['Notificaciones', '#ips-notificaciones'],
                    ['Reportes', '#ips-reportes'], ['Perfil IPS', '#ips-perfil'], ['Inventario', '#ips-inventario'],
                    ['Autorizaciones PDF', '#ipsAutorizaciones'], ['Comprobantes y entregas', '#historialEntregas']
                ]);
                for (const href of modules.slice(1).map(([, href]) => href)) {
                    await patientBrowser.evaluate(`document.querySelector('#roleSidebar nav a[href=${JSON.stringify(href)}]').click()`);
                    const sectionId = href.slice(1);
                    await patientBrowser.until(() => patientBrowser.evaluate(
                        `document.getElementById(${JSON.stringify(sectionId)}) && !document.getElementById(${JSON.stringify(sectionId)}).hidden`));
                }
                await patientBrowser.evaluate("document.querySelector('#roleSidebar nav a[href=\"/pages/ips.html\"]').click()");
                await patientBrowser.until(() => patientBrowser.evaluate("!document.getElementById('ipsInicio').hidden"));
                await patientBrowser.evaluate("sessionStorage.setItem('ipsNavigationCheck', '1'); document.querySelector('#ipsInicio a[href=\"#ipsAutorizaciones\"]').click()");
                await patientBrowser.until(() => patientBrowser.evaluate(
                    "document.querySelector('#roleSidebar nav [aria-current=page]').hash === '#ipsAutorizaciones' && !document.getElementById('ipsAutorizaciones').hidden"));
                await patientBrowser.evaluate("document.querySelector('#roleSidebar nav a[href=\"/pages/ips.html\"]').click()");
                await patientBrowser.until(() => patientBrowser.evaluate(
                    "sessionStorage.getItem('ipsNavigationCheck') === '1' && !document.getElementById('ipsInicio').hidden && document.getElementById('ipsAutorizaciones').hidden"));
                await patientBrowser.evaluate("document.querySelector('#roleSidebar nav a[href=\"#historialEntregas\"]').click()");
                await patientBrowser.until(() => patientBrowser.evaluate(
                    "document.querySelector('#roleSidebar nav [aria-current=page]').hash === '#historialEntregas' && !document.getElementById('historialEntregas').hidden"));
                await patientBrowser.evaluate("document.querySelector('#roleSidebar nav a[href=\"/pages/ips.html\"]').click()");
                await patientBrowser.until(() => patientBrowser.evaluate(
                    "sessionStorage.getItem('ipsNavigationCheck') === '1' && !document.getElementById('ipsInicio').hidden && document.querySelector('#roleSidebar nav [aria-current=page]').getAttribute('href') === '/pages/ips.html'"));
                await patientBrowser.evaluate("document.querySelector('#ipsInicio a[href=\"#ipsSeguimiento\"]').click()");
                await patientBrowser.until(() => patientBrowser.evaluate(
                    "sessionStorage.getItem('ipsNavigationCheck') === '1' && !document.getElementById('ipsSeguimiento').hidden && !document.getElementById('ipsAbrirSeguimiento').hidden"));
                await patientBrowser.evaluate("document.querySelector('#roleSidebar nav a[href=\"/pages/ips.html\"]').click()");
                await patientBrowser.until(() => patientBrowser.evaluate(
                    "sessionStorage.getItem('ipsNavigationCheck') === '1' && !document.getElementById('ipsInicio').hidden"));
                await patientBrowser.evaluate("document.querySelector('#ipsInicio a[href=\"#ipsAutorizaciones\"]').click()");
                await patientBrowser.until(() => patientBrowser.evaluate(
                    "document.getElementById('ipsBusquedaCampos')?.disabled === false"));
                assert.equal(await patientBrowser.evaluate(
                    "document.getElementById('ipsAutorizacionesTitulo').innerText"), 'Cargar autorización médica');
                await patientBrowser.evaluate(`(() => {
                    const search = document.getElementById('ipsBuscarPaciente');
                    search.elements.buscar.value = '10002';
                    search.requestSubmit();
                })()`);
                await patientBrowser.until(() => patientBrowser.evaluate(
                    `Boolean(document.querySelector('#ipsEnviarAutorizacion option[value="${id}"]'))`));
                assert.equal(await patientBrowser.evaluate(
                    "document.getElementById('ipsPacienteEncontrado').innerText.replace(/\\s+/g, ' ').trim()"),
                    'Persona 2 Aislada CC 10002');
                assert.equal(await patientBrowser.evaluate(
                    "document.getElementById('ipsCargarPdf').innerText"), 'Cargar archivo PDF');
                assert.equal(await patientBrowser.evaluate(
                    "document.querySelector('#ipsEnviarAutorizacion button[type=submit]').innerText"), 'Enviar a Farmacia');
                const source = path.join(privateRoot, fileAuth.nombre);
                fs.writeFileSync(source, authPdf);
                const {root} = await patientBrowser.send('DOM.getDocument');
                const {nodeId} = await patientBrowser.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#ipsEnviarAutorizacion input[type=file]' });
                await patientBrowser.send('DOM.setFileInputFiles', { nodeId, files: [source] });
                await patientBrowser.evaluate(`(() => {
                    const form = document.getElementById('ipsEnviarAutorizacion');
                    const date = new Date(${JSON.stringify(deadline)});
                    date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
                    form.elements.solicitud.value = '${id}';
                    form.elements.vence_at.value = date.toISOString().slice(0, 16);
                    form.requestSubmit();
                })()`);
                await patientBrowser.until(() => patientBrowser.evaluate(
                    `document.getElementById('ipsAutorizacionAviso').textContent.includes('Autorización de la solicitud #${id} enviada')`));
                await pharmacyBrowser.until(() => pharmacyBrowser.evaluate(
                    `document.querySelector('.farmacia-formula-card[aria-label="Autorización IPS"]')?.innerText.includes('autorizacion.pdf')`), 25000);
                await pharmacyBrowser.evaluate(`Array.from(document.querySelectorAll('.farmacia-formula-card button'))
                    .find(button => button.textContent === 'Ver autorización').click()`);
                await pharmacyBrowser.until(() => pharmacyBrowser.evaluate(
                    `Boolean(document.querySelector('#farmaciaFormulaViewer[open] iframe[title="Autorización IPS"][src^=blob]'))`));
                await pharmacyBrowser.evaluate("document.getElementById('farmaciaFormulaCerrar').click()");
                await pharmacyBrowser.evaluate(`Array.from(document.querySelectorAll('.farmacia-formula-card button'))
                    .find(button => button.textContent === 'Comparar documentos').click()`);
                await pharmacyBrowser.until(() => pharmacyBrowser.evaluate(
                    "document.querySelectorAll('#farmaciaFormulaViewer[open] iframe[src^=blob]').length === 2"));
                await pharmacyBrowser.evaluate("document.getElementById('farmaciaFormulaCerrar').click()");
                await pharmacyBrowser.evaluate(`Array.from(document.querySelectorAll('.farmacia-formula-card[aria-label="Autorización IPS"] button'))
                    .find(button => button.textContent === 'Descargar PDF').click()`);
                const downloaded = path.join(downloadFolder, fileAuth.nombre);
                await pharmacyBrowser.until(() => fs.existsSync(downloaded));
                assert.deepEqual(fs.readFileSync(downloaded), authPdf);
            } else {
                await step(4, 'ENVIAR_AUTORIZACION', { ...fileAuth, paciente_id: 2 });
            }
            assert.deepEqual(await ipsSummary(4), { pacientes: 1, pendientes: 0, enviadas: 1, en_reparto: 0 });
            assert.equal((await ipsSummary(7)).enviadas, 0);
            assert.equal((await pharmacySummary(3)).autorizacionesIps, 1);
            assert.deepEqual(await request(base + '/documentos?tipo=autorizacion', { user: 3, binary: true }), authPdf);
            assert.deepEqual(await request(base + '/documentos?tipo=autorizacion&descarga=1', { user: 3, binary: true }), authPdf);
            await request(base + '/documentos?tipo=autorizacion', { user: 6, status: 403 });
            const patchOrder = (body, status = 200, user = 3) =>
                request(order + '/estado', { user, method: 'PATCH', body, status });
            const before = (await request(order, { user: 3 })).pedido;
            const selection = [{ medicamentoId: 1, cantidad: 2 }, { medicamentoId: 2, cantidad: 3 }];
            const accept = { items: [], version: before.version, autorizacionConfirmada: true };
            await patchOrder({ ...accept, items: selection }, 409);
            await patchOrder(accept, 404, 6);
            if (pharmacyBrowser) {
                const detail = '#farmaciaSolicitudDetalleContent';
                await pharmacyBrowser.evaluate("document.querySelector('.farmacia-order [data-detail]').click()");
                await pharmacyBrowser.until(() => pharmacyBrowser.evaluate(
                    `[...document.querySelectorAll('${detail} button')].some(b=>b.textContent==='Aceptar'&&!b.disabled)`));
                assert.equal(await pharmacyBrowser.evaluate(
                    `!!document.querySelector('${detail} input[type=search], ${detail} input[type=checkbox]')`), false);
                await pharmacyBrowser.evaluate(
                    `[...document.querySelectorAll('${detail} button')].find(b=>b.textContent==='Aceptar').click()`);
                await pharmacyBrowser.until(() => pharmacyBrowser.evaluate(
                    `document.querySelector('${detail}').textContent.includes('Autorización aceptada') && !!document.querySelector('${detail} input[type=search]')`));
            } else await patchOrder(accept);
            await patchOrder(accept);
            const accepted = (await request(order, { user: 3 })).pedido;
            assert.equal(accepted.estado_dispensacion, 'AUTORIZADA');
            assert.equal(accepted.direccion_registrada, 'Calle de prueba 123');
            assert.deepEqual(accepted.detalles, before.detalles);
            if (process.env.SOLICITUD_HISTORICA !== '1')
                assert.equal((await request('/pedidos', { user: 2 })).pedidos.find(p => p.id === id).estado_dispensacion, 'AUTORIZADA');
            const { medicamentos } = await request('/farmacia/medicamentos?buscar=medicamento', { user: 3 });
            assert.deepEqual(medicamentos.map(m => m.id), [1, 2]);
            const items = { ...accept, items: selection, version: accepted.version };
            const cantidades = { 1: 2, 2: 3 };
            await step(3, 'PREPARAR', { cantidades }, 409);
            if (pharmacyBrowser) {
                const editor = '#farmaciaSolicitudDetalleContent';
                await pharmacyBrowser.evaluate(`{
                    const search = document.querySelector('${editor} input[type=search]');
                    search.value = 'medicamento';
                    search.dispatchEvent(new Event('input', { bubbles: true }));
                }`);
                await pharmacyBrowser.until(() => pharmacyBrowser.evaluate(
                    `!!document.querySelector('${editor} button[aria-label="Agregar Medicamento ficticio"]')`));
                await pharmacyBrowser.evaluate(`{
                    document.querySelector('${editor} button[aria-label="Agregar Medicamento ficticio"]').click();
                    const search = document.querySelector('${editor} input[type=search]');
                    search.value = 'Otro';
                    search.dispatchEvent(new Event('input', { bubbles: true }));
                }`);
                await pharmacyBrowser.until(() => pharmacyBrowser.evaluate(
                    `!!document.querySelector('${editor} button[aria-label="Agregar Otro medicamento ficticio"]') &&
                     !document.querySelector('${editor} button[aria-label="Agregado Medicamento ficticio"]')`));
                await pharmacyBrowser.evaluate(`{
                    document.querySelector('${editor} button[aria-label="Agregar Otro medicamento ficticio"]').click();
                    const quantities = [...document.querySelectorAll('${editor} input[type=number]')];
                    if (quantities.length !== 2) throw Error('La segunda búsqueda perdió el medicamento anterior');
                    quantities.forEach((quantity,i)=>{
                        quantity.value = i+2;
                        quantity.dispatchEvent(new Event('input'));
                    });
                }`);
                await pharmacyBrowser.until(() => pharmacyBrowser.evaluate(
                    `document.querySelector('${editor} select option[value="5"]')`));
                await pharmacyBrowser.evaluate(`{
                    const courier=document.querySelector('${editor} select');
                    courier.value='5'; courier.dispatchEvent(new Event('change'));
                    if(document.querySelector('${editor} label input:not([type])').value!=='Calle de prueba 123') throw Error('Dirección registrada no precargada');
                    [...document.querySelectorAll('${editor} button')].find(b=>b.textContent==='Enviar pedido').click();
                }`);
                await pharmacyBrowser.until(async () => (await request(order, { user: 3 })).pedido.estado_dispensacion === 'EN_REPARTO');
            } else {
                await patchOrder({ ...items, items: [{ medicamentoId: 1, cantidad: 10 }] }, 409);
                await patchOrder(items);
                await patchOrder(items, 409);
                await step(3, 'PREPARAR', { cantidades: { 1: 3 } }, 409);
                await step(3, 'PREPARAR', { cantidades });
                assert.equal((await request(order, { user: 3 })).pedido.estado_dispensacion, 'PREPARADA');
                await step(3, 'ASIGNAR_VISITA', { domiciliario_id: 6, direccion: 'Dirección ficticia' }, 403);
                await step(3, 'ASIGNAR_VISITA', { domiciliario_id: 5, direccion: accepted.direccion_registrada });
            }
            assert.equal((await memory.query('SELECT count(*)::int AS total FROM dispensacion_eventos WHERE solicitud_id=$1 AND accion=$2', [id, 'ACEPTAR_AUTORIZACION'])).rows[0].total, 1);
            const stock = async () => (await memory.query('SELECT stock FROM medicamentos ORDER BY id')).rows.map(row => row.stock);
            const patientState = async () => (await request('/pedidos', { user: 2 })).pedidos.find(p => p.id === id).estado_dispensacion;
            const activeOrders = async () => (await request('/farmacia/pedidos?estado=activas', { user: 3 })).pedidos;
            assert.ok((await activeOrders()).some(p => p.id === id));
            assert.deepEqual(await stock(), [7, 5]);
            assert.equal(await patientState(), 'EN_REPARTO');
            assert.deepEqual((await memory.query('SELECT id FROM solicitudes WHERE usuario_id=2')).rows, [{ id }]);
            const visit = (await request('/dispensacion/mis-visitas', { user: 5 })).datos[0];
            const visita_id=visit.visita_id;
            assert.equal((await memory.query('SELECT count(*)::int AS pagos FROM pagos WHERE solicitud_id=$1',[id])).rows[0].pagos,0);
            for (const field of ['paciente','cedula','medicamentos']) assert.ok(!(field in visit));
            assert.equal(visit.direccion, 'Calle de prueba 123');
            const medicamentosEntregados = [
                { nombre: 'Medicamento ficticio', cantidad: 2 }, { nombre: 'Otro medicamento ficticio', cantidad: 3 }
            ];
            assert.deepEqual((await request('/dispensacion/mis-visitas', { user: 9 })).datos, []);
            assert.deepEqual((await courierSummary(5)).resumen, { asignadas: 1, en_camino: 0, completadas: 0 });
            assert.equal((await ipsSummary(4)).en_reparto, 1);
            assert.equal((await pharmacySummary(3)).despachosActivos, 1);
            await step(5, 'INICIAR_VISITA', { visita_id });
            assert.deepEqual((await courierSummary(5)).resumen, { asignadas: 0, en_camino: 1, completadas: 0 });
            await step(5, 'RESULTADO_VISITA', { visita_id, resultado: 'ENTREGADA' }, 409);
            let photo = await require('sharp')({ create: { width: 2, height: 2, channels: 3, background: 'green' } }).jpeg().toBuffer();
            const delivery = { visita_id, resultado: 'ENTREGADA', cedula: '10002',
                comprobante: { nombre: 'comprobante.jpg', contenido: photo.toString('base64') } };
            const wrong = await step(5, 'RESULTADO_VISITA', { ...delivery, cedula: '10008' }, 409);
            assert.equal(wrong.mensaje, 'La cédula no corresponde a este pedido');
            await step(5, 'RESULTADO_VISITA', { ...delivery, comprobante: { nombre: 'invalido.pdf', contenido: 'AAAA' } }, 400);
            assert.equal(await patientState(), 'EN_REPARTO');
            assert.deepEqual(await stock(), [7, 5]);
            if(process.env.SOLICITUD_HISTORICA==='1'){
                await step(5,'RESULTADO_VISITA',delivery,409);
                const {datos:{version}}=await request(base+'/documentos',{user:2});
                await step(2,'FIRMAR',{visita_id,version,tratamiento:true,recepcion:true});
            }
            const evidence = await request('/dispensacion/evidencias-sin-pedido', { user:5, method:'POST', key:randomUUID(),
                body:{nombre:'independiente.pdf',contenido:proof.toString('base64')} });
            assert.equal(evidence.datos.sin_pedido,true);
            assert.equal(await patientState(), 'EN_REPARTO');
            let operation = randomUUID();
            await request(base + '/captura', { user: 9, method: 'POST', body: { visita_id }, status: 404 });
            const allowed = await request(base + '/captura', { user: 5, method: 'POST', body: { visita_id } });
            delivery.captura = allowed.datos.captura;
            await step(5, 'RESULTADO_VISITA', { ...delivery, visita_id: randomUUID() }, 409);
            await memory.exec(`
                CREATE FUNCTION rechazar_foto_auditoria() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN RAISE EXCEPTION 'fallo de almacenamiento simulado'; END
                $$;
                CREATE TRIGGER rechazar_foto_auditoria BEFORE INSERT ON dispensacion_adjuntos
                FOR EACH ROW EXECUTE FUNCTION rechazar_foto_auditoria();
            `);
            try {
                await step(5, 'RESULTADO_VISITA', delivery, 503, operation);
                assert.equal(await patientState(), 'EN_REPARTO');
                assert.equal((await memory.query('SELECT count(*)::int AS total FROM dispensacion_adjuntos')).rows[0].total, 0);
            } finally {
                await memory.exec('DROP TRIGGER rechazar_foto_auditoria ON dispensacion_adjuntos');
            }
            let openEvidencePage;
            if (process.env.VERIFICAR_UI_EVIDENCIA === '1') {
                const { abrirEdge } = require('./support/afiliados-edge.cjs');
                const { cameraScript } = require('./support/courier-camera.cjs');
                const site = origin.slice(0, -4);
                evidenceBrowser = await abrirEdge();
                const { send, evaluate, until } = evidenceBrowser;
                await send('Network.setBlockedURLs', { urls: ['https://*'] });
                await send('Page.addScriptToEvaluateOnNewDocument', { source: `
                    const pageRoles = {'/pages/domiciliario.html':5, '/pages/farmacia-solicitudes.html':3, '/pages/ips.html':4,
                        '/pages/constancia-entrega.html':2, '/pages/historial.html':2};
                    const user = pageRoles[location.pathname];
                    if (user) {
                        sessionStorage.setItem('saludclick_token', ${JSON.stringify(Object.fromEntries(tokens))}[user]);
                        sessionStorage.setItem('saludclick_user', JSON.stringify({id:user, rol:user}));
                        if (user === 5) { ${cameraScript} }
                    }
                ` });
                openEvidencePage = async route => {
                    await send('Page.navigate', { url: site + route });
                    await until(() => evaluate(`location.href === ${JSON.stringify(site + route)}`));
                };
                await openEvidencePage('/pages/domiciliario.html#enCamino');
                await until(() => evaluate("!!document.querySelector('#enCamino .ad-primary')"));
                await evaluate("document.querySelector('#enCamino .ad-primary').click()");
                await until(() => evaluate("!document.querySelector('#tomarFoto').hidden"));
                await evaluate("document.querySelector('#tomarFoto').click()");
                const captured = await evaluate("document.querySelector('#capturaEntrega img').src.split(',')[1]");
                photo = Buffer.from(captured, 'base64');
                assert.ok(photo.length > 0);
                delivery.comprobante = { nombre: 'evidencia-entrega.jpg', contenido: captured };
                await evaluate(`{
                    const form = document.querySelector('#enviarCaptura');
                    form.elements.cedula.value = '10002';
                    form.requestSubmit();
                }`);
                await until(() => evaluate("location.hash === '#completadas' && !!document.querySelector('#visitasCompletadas button')"));
                await evaluate("document.querySelector('#visitasCompletadas button').click()");
                await until(() => evaluate("document.querySelector('#verComprobante img')?.naturalWidth > 0"));
                const { rows: [event] } = await memory.query(`SELECT clave FROM dispensacion_eventos
                    WHERE solicitud_id=$1 AND accion='RESULTADO_VISITA' AND entrada->>'resultado'='ENTREGADA'`, [id]);
                operation = event.clave;
            }
            const closed = await step(5, 'RESULTADO_VISITA', delivery, 200, operation);
            assert.equal(closed.datos.estado, 'ENTREGADA');
            assert.deepEqual(await step(5, 'RESULTADO_VISITA', delivery, 200, operation), closed);
            assert.ok(!Object.hasOwn(closed.datos,'entrega'));
            const {rows:[audit]}=await memory.query('SELECT entrada FROM dispensacion_eventos WHERE solicitud_id=$1 AND clave=$2',[id,operation]);
            assert.ok(!Object.hasOwn(audit.entrada,'cedula'));
            await step(5, 'RESULTADO_VISITA', delivery, 409);
            assert.equal(await patientState(), 'ENTREGADA');
            assert.ok(!(await activeOrders()).some(p => p.id === id));
            assert.equal((await request(order, { user: 3 })).pedido.estado_dispensacion, 'ENTREGADA');
            const courier = await courierSummary(5);
            assert.deepEqual(courier.resumen, { asignadas: 0, en_camino: 0, completadas: 1 });
            assert.equal(courier.completadas[0].solicitud_id, id);
            assert.equal(courier.completadas[0].comprobante_id, closed.datos.comprobante_id);
            assert.deepEqual((await courierSummary(9)).completadas, []);
            await request('/dispensacion/mis-visitas?resumen=1', { user: 3, status: 403 });
            assert.deepEqual(await stock(), [7, 5]);
            assert.equal((await memory.query('SELECT count(*)::int AS total FROM dispensacion_adjuntos')).rows[0].total, 1);
            assert.deepEqual(pharmacyEvents, [[3],[3],[3]]);
            const doc = base + '/adjuntos/' + closed.datos.comprobante_id + '?tipo=comprobante';
            const { rows: [stored] } = await memory.query(`SELECT a.solicitud_id,a.visita_id,a.farmacia_id,a.domiciliario_id,
                a.sha256,a.fecha,d.ips_id FROM dispensacion_adjuntos a JOIN dispensaciones_etapas d USING(solicitud_id)
                WHERE a.id=$1`, [closed.datos.comprobante_id]);
            assert.deepEqual([stored.solicitud_id, stored.visita_id, stored.farmacia_id, stored.domiciliario_id, stored.ips_id],
                [id, visita_id, 3, 5, 'ips-a']);
            assert.ok(Number.isFinite(Date.parse(stored.fecha)));
            assert.equal(stored.sha256, createHash('sha256').update(photo).digest('hex'));
            for (const user of [3, 4, 5]) {
                const bytes = await request(doc + '&descarga=1', { user, binary: 'image/jpeg' });
                assert.deepEqual(bytes, photo);
                assert.equal(createHash('sha256').update(bytes).digest('hex'), stored.sha256);
            }
            await request(doc, { status: 401 });
            await request(doc, { user: 1, status: 403 });
            await request(doc.replace('/solicitudes/' + id + '/', '/solicitudes/' + (id + 1) + '/'), { user: 5, status: 404 });
            const { rows: notices } = await memory.query(`SELECT destinatario_id,tipo,titulo FROM notificaciones_farmacia
                WHERE referencia_evento=$1`, [`solicitud:${id}:comprobante:${closed.datos.comprobante_id}`]);
            assert.deepEqual(notices, [{ destinatario_id: 3, tipo: 'SOLICITUD_ESTADO', titulo: 'Comprobante de entrega recibido' }]);
            for (const user of [6, 7, 9]) await request(doc, { user, status: 404 });
            await request(doc, { user: 2, status: 403 });
            const copies = (await request(base + '/constancias', { user: 2 })).datos;
            assert.equal(copies.length, process.env.SOLICITUD_HISTORICA === '1' ? 2 : 0);
            if (openEvidencePage) {
                const { evaluate, until, send, onEvent } = evidenceBrowser;
                for (const route of ['/pages/farmacia-solicitudes.html', '/pages/ips.html']) {
                    await openEvidencePage(route + '#historialEntregas');
                    await until(() => evaluate(`!!document.querySelector('#historialEntregas [data-entrega="${operation}"]')`));
                    await evaluate(`document.querySelector('#historialEntregas [data-entrega="${operation}"]').open = true`);
                    let status;
                    const unsubscribe = onEvent('Network.responseReceived', ({response}) => {
                        if (response.url === origin + doc) status = response.status;
                    });
                    try {
                        await send('Runtime.evaluate', { userGesture: true, expression:
                            `[...document.querySelectorAll('[data-entrega="${operation}"] button')]
                                .find(button => button.textContent === 'Ver comprobante de entrega').click()` });
                        await until(() => status === 200);
                    } finally { unsubscribe(); }
                }
                await openEvidencePage('/pages/historial.html');
                await until(() => evaluate(`document.querySelector('#pedido-${id} [data-status="ENTREGADA"]')?.textContent === 'Entregado'`));
                if (copies.length) {
                    await openEvidencePage('/pages/constancia-entrega.html?solicitud=' + id);
                    await until(() => evaluate("!document.querySelector('#copiasEntrega').hidden && document.querySelectorAll('#copiasEntrega a').length === 2"));
                }
            }
            const { rows: [later] } = await memory.query(`INSERT INTO formulas_medicas
                (usuario_id,nombre_archivo,nombre_original,tipo_mime,ruta_archivo,tamano)
                SELECT usuario_id,nombre_archivo,'formula-posterior.pdf',tipo_mime,ruta_archivo,tamano
                FROM formulas_medicas WHERE id=$1 RETURNING id`, [first.formulas[0].id]);
            await memory.query(`INSERT INTO farmacia_formulas_autorizadas
                (solicitud_id,formula_id,autorizado_por,permite_descarga) VALUES($1,$2,2,true)`, [id,later.id]);
            for (const user of [3, 4]) {
                const { datos } = await request('/dispensacion/entregas?buscar=10002&pagina=1', { user });
                assert.equal(datos.total, 1);
                assert.equal(datos.coincidencias, 1);
                assert.deepEqual(datos.entregas[0].medicamentos, medicamentosEntregados);
                const record = datos.entregas[0];
                assert.equal(record.solicitud_id,id);
                assert.equal(record.estado,'ENTREGADA');
                assert.equal(record.cedula,'10002');
                assert.equal(record.nombre+' '+record.apellido,'Persona 2 Aislada');
                assert.ok(Number.isFinite(Date.parse(record.fecha)));
                assert.deepEqual(record.formulas.map(f=>f.id),[first.formulas[0].id]);
                assert.equal(record.autorizacion_nombre,fileAuth.nombre);
                assert.equal(record.comprobante.id,closed.datos.comprobante_id);
                const url = base + '/documentos?entrega=' + operation;
                await request(url + '&tipo=formula&formula=' + later.id, { user, status: 404 });
                assert.deepEqual(await request(url + '&tipo=formula&descarga=1&formula=' + first.formulas[0].id, { user, binary:true }), pdf);
                assert.deepEqual(await request(url + '&tipo=autorizacion', { user, binary:true }), authPdf);
                assert.deepEqual(await request(doc, { user, binary:'image/jpeg' }), photo);
                assert.deepEqual(await request(url + '&tipo=formula&formula=' + first.formulas[0].id, { user, binary: true }), pdf);
                assert.deepEqual(await request(url + '&tipo=autorizacion&descarga=1', { user, binary: true }), authPdf);
                const filtered=(await request('/dispensacion/entregas?hasta=2000-01-01', { user })).datos;
                assert.equal(filtered.total,1);
                assert.equal(filtered.coincidencias,0);
            }
            assert.equal((await request('/dispensacion/entregas', { user: 7 })).datos.total, 0);
            if (browserOrder) {
                await patientBrowser.evaluate("document.querySelector('#roleSidebar nav a[href=\"/pages/ips.html\"]').click()");
                await patientBrowser.until(() => patientBrowser.evaluate(
                    "document.querySelector('[data-ips-metrica=entregas]').textContent === '1'"));
                assert.equal(await patientBrowser.evaluate(
                    "document.getElementById('ipsActividad').innerText.includes('Entrega confirmada')"), true);
                assert.equal(await patientBrowser.evaluate(
                    "document.getElementById('ipsActividad').innerText.includes('Autorización enviada')"), true);
            }
        });
        await t.test('reutiliza el trámite si IPS envía primero', async () => {
            const pdfIps = await makePdf('Autorización primero');
            const authorization = await request('/dispensacion/autorizaciones', {
                user: 4, method: 'POST', key: randomUUID(),
                body: { paciente_id: 2, nombre: 'primero.pdf', contenido: pdfIps.toString('base64'),
                    vence_at: new Date(Date.now()+600000).toISOString() }
            });
            const solicitudId=authorization.datos.solicitud_id;
            const path='/farmacia/pedidos/'+solicitudId;
            const current=(await request(path,{user:3})).pedido;
            await request(path+'/estado',{user:3,method:'PATCH',
                body:{items:[],version:current.version,autorizacionConfirmada:true}});
            const forPatient=(await request('/pedidos',{user:2})).pedidos.find(row=>row.id===solicitudId);
            assert.equal(forPatient.permite_adjuntar_formula,true);
            const submit=(user,body,status)=>request('/pedidos',{user,method:'POST',key:randomUUID(),body,status});
            await submit(8,{formulaPdf:file,solicitudId},409);
            await submit(2,{formulaPdf:file},409);
            assert.equal((await submit(2,{formulaPdf:file,solicitudId},201)).solicitudId,solicitudId);
            assert.equal((await submit(2,{formulaPdf:file,solicitudId},201)).replayed,true);
            const linked=(await request(path,{user:3})).pedido;
            assert.equal(linked.estado_dispensacion,'AUTORIZADA');
            assert.equal(linked.formulas.length,1);
        });
        await t.test('vincula autorizaciones aceptadas de distintos pacientes sin repetir la aceptación', async () => {
            await eps.exec(`INSERT INTO afiliados(id,nombres,apellidos,tipo_documento,documento,fecha_nacimiento,telefono,correo,direccion,ciudad,regimen,estado,eps_id)
                SELECT 'persona-ocho','Persona 8',apellidos,tipo_documento,'10008',fecha_nacimiento,telefono,'persona8@example.test',
                    direccion,ciudad,regimen,estado,eps_id FROM afiliados WHERE id='persona-aislada'`);
            await memory.exec(`INSERT INTO afiliado_cuentas_origen(usuario_id,afiliado_id,eps_id,verificado_por)
                VALUES(8,'persona-ocho','aislada',1); SELECT setval('solicitudes_id_seq',30)`);
            const pdfIps=await makePdf('Autorización confirmada');
            const pairs=[];
            for (const patient of [2,8]) {
                const issued=await request('/dispensacion/autorizaciones',{
                    user:4,method:'POST',key:randomUUID(),
                    body:{paciente_id:patient,nombre:'confirmada.pdf',contenido:pdfIps.toString('base64'),
                        vence_at:new Date(Date.now()+600000).toISOString()}
                });
                const source='/farmacia/pedidos/'+issued.datos.solicitud_id;
                const formula=await request('/pedidos',{user:patient,method:'POST',key:randomUUID(),status:201,
                    body:{formulaPdf:file,solicitudId:null}});
                const target='/farmacia/pedidos/'+formula.solicitudId;
                const link=(user,origin=issued.datos.solicitud_id,status=200)=>request(target+'/estado',{
                    user,method:'PATCH',body:{autorizacionOrigen:origin},status});
                await link(3,issued.datos.solicitud_id,409);
                const pending=(await request(source,{user:3})).pedido;
                await request(source+'/estado',{user:3,method:'PATCH',
                    body:{items:[],version:pending.version,autorizacionConfirmada:true}});
                pairs.push({origin:issued.datos.solicitud_id,id:formula.solicitudId,target,link,patient});
            }
            await pairs[0].link(3,pairs[1].origin,409);
            const extra=(await request('/pedidos',{user:2,method:'POST',key:randomUUID(),status:201,
                body:{formulaPdf:file,solicitudId:null}})).solicitudId;
            assert.equal((await request(pairs[0].target,{user:3})).pedido.autorizacion_origen_confirmada,null);
            await pairs[0].link(3,pairs[0].origin,409);
            await memory.query("UPDATE solicitudes SET estado='CANCELADA' WHERE id=$1",[extra]);
            for (const {origin,id,target,link,patient} of pairs) {
                const pending=(await request(target,{user:3})).pedido;
                assert.equal(pending.usuario.cedula,'1000'+patient);
                assert.equal(pending.autorizacion_origen_confirmada,origin);
                await link(6,origin,404);
                assert.equal((await link(3)).estado,'AUTORIZADA');
                assert.equal((await link(3)).repetido,true);
                const linked=(await request(target,{user:3})).pedido;
                assert.equal(linked.autorizacion_aceptada,true);
                assert.equal(linked.formulas.length,1);
                for (const solicitud of [id,origin])
                    assert.deepEqual(await request('/dispensacion/solicitudes/'+solicitud+'/documentos?tipo=autorizacion',{user:3,binary:true}),pdfIps);
                const {rows:[events]}=await memory.query(`SELECT count(*)::int AS total FROM dispensacion_eventos
                    WHERE solicitud_id=$1 AND accion='AUTORIZACION_VINCULADA_A_FORMULA'`,[origin]);
                assert.equal(events.total,1);
            }
        });
    } finally {
        await evidenceBrowser?.cerrar();
        await patientBrowser?.cerrar();
        await pharmacyBrowser?.cerrar();
        await require('../src/config/eps-prisma').cerrarConexionEPS();
        await epsSocket.stop();
        await eps.close();
        if (server) await new Promise(resolve => server.close(resolve));
        if (prisma) await prisma.$disconnect();
        if (pool && !pool.ended) await pool.end();
        await socket.stop();
        await memory.close();
        if (fs.existsSync(downloadFolder)) {
            for (const name of fs.readdirSync(downloadFolder)) fs.unlinkSync(path.join(downloadFolder, name));
            fs.rmdirSync(downloadFolder);
        }
        for (const name of fs.readdirSync(privateRoot)) fs.unlinkSync(path.join(privateRoot, name));
        fs.rmdirSync(privateRoot);
    }
});
