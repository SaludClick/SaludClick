const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mkdir, mkdtemp, readFile, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { randomBytes } = require('node:crypto');
const { test } = require('node:test');
const bcrypt = require('bcrypt');
const sharp = require('sharp');
const { PGlite } = require('@electric-sql/pglite');
const { PDFDocument } = require('pdf-lib');

test('documentos y cambio de contraseña del paciente con almacenamiento aislado', { timeout: 90000 }, async t => {
    const sandbox = await mkdtemp(join(tmpdir(), 'saludclick-paciente-e2e-'));
    const origin = 'https://saludclick-prueba.example.test';
    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    process.env.GOOGLE_CLIENT_ID = 'test-client';
    process.env.CORS_ORIGINS = origin;
    process.env.PRIVATE_UPLOADS_DIR = join(sandbox, 'documentos');
    delete process.env.PRIVATE_STORAGE_URL;
    delete process.env.CLAMSCAN_PATH;
    let database = new PGlite(join(sandbox, 'postgres'));
    let server;
    let base;
    let frontend;
    let frontendOrigin;
    if (process.env.PATIENT_BROWSER_EVIDENCE === '1') {
        const express = require('express');
        const site = express();
        site.use(express.static(join(__dirname, '../../frontend/dist')));
        frontend = site.listen(0, '127.0.0.1');
        await once(frontend, 'listening');
        frontendOrigin = 'http://127.0.0.1:' + frontend.address().port;
        process.env.CORS_ORIGINS += ',' + frontendOrigin;
    }
    const query = (sql, values) => database.query(sql, values);
    const useModule = (name, exports) => {
        require.cache[require.resolve(name)] = { exports, loaded: true };
    };
    useModule('../src/config/database', { query, connect: async () => ({ query, release() {} }) });
    useModule('../src/config/prisma', {});
    const { createSessionAuthority } = require('../src/services/session-authority');
    const { generarToken } = require('../src/utils/jwt');
    const auth = require('../src/services/auth.service');
    const app = require('../src/app');
    app.set('sessionAuthority', createSessionAuthority(query));
    const actual = 'PruebaLocal7';
    const next = 'NuevaClaveSegura8';
    const linkedHash = await bcrypt.hash(actual, 4);
    const issue = async id => generarToken((await query('SELECT * FROM usuarios WHERE id = $1', [id])).rows[0]);
    const request = (path, token, method = 'GET', body) => fetch(base + path, {
        method,
        headers: {
            Origin: origin,
            ...(token && { Authorization: 'Bearer ' + token }),
            ...(body && { 'Content-Type': 'application/json' })
        },
        ...(body && { body: JSON.stringify(body) })
    });
    const listen = async () => {
        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        base = 'http://127.0.0.1:' + server.address().port;
    };
    const close = async () => {
        if (!server) return;
        const closing = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        server.closeAllConnections();
        await closing;
        server = undefined;
    };
    try {
        await database.exec(`
            CREATE TABLE usuarios (
                id int PRIMARY KEY, nombre text, apellido text, correo text, password text,
                rol_id int, estado text, google_subject text, updated_at timestamptz,
                telefono text, tipo_documento text, cedula text, ciudad text
            );
            CREATE TABLE ips_entidades (id text PRIMARY KEY, activa boolean);
            CREATE TABLE eps_entidades (id text PRIMARY KEY, activa boolean);
            CREATE TABLE ips_accesos (usuario_id int PRIMARY KEY, ips_id text, activo boolean);
            CREATE TABLE eps_accesos (usuario_id int PRIMARY KEY, eps_id text, activo boolean);
            CREATE TABLE farmacia_sesiones (usuario_id int PRIMARY KEY, revocadas_at timestamptz);
            CREATE TABLE tokens_recuperacion (usuario_id int);
            CREATE TABLE formulas_medicas (
                id serial PRIMARY KEY, usuario_id int, nombre_archivo text, nombre_original text,
                tipo_mime text, ruta_archivo text, tamano bigint, descripcion text, estado text,
                fecha_subida timestamptz DEFAULT now()
            );
        `);
        await database.exec(await readFile(join(__dirname, '../prisma/migrations/20261123235000_revocacion_sesiones/migration.sql'), 'utf8'));
        for (const [id, role, subject, hash] of [
            [1, 2, null, linkedHash], [2, 2, null, linkedHash], [3, 1, null, linkedHash],
            [4, 2, 'oauth-only', '!NO_LOCAL_PASSWORD'], [5, 2, 'linked-google', linkedHash], [6, 2, null, linkedHash]
        ]) {
            await query("INSERT INTO usuarios (id,nombre,apellido,correo,password,rol_id,estado,google_subject) VALUES ($1,'Paciente','Prueba',$2,$3,$4,'ACTIVO',$5)",
                [id, 'fixture' + id + '@example.test', hash, role, subject]);
        }
        await query('INSERT INTO tokens_recuperacion VALUES (1), (2)');
        await listen();
        const owner = await issue(1);
        const other = await issue(2);
        const admin = await issue(3);
        await t.test('archivos originales, CORS, propiedad, formatos y reinicio', async () => {
            const pdf = await PDFDocument.create();
            pdf.addPage().drawText('Documento PDF de prueba', { x: 54, y: 720 });
            const fixtures = [
                ['Fórmula 漢.pdf', 'application/pdf', Buffer.from(await pdf.save())],
                ['Original.png', 'image/png', await sharp({
                    create: { width: 360, height: 200, channels: 3, background: '#a4dbc3' }
                }).png().toBuffer()]
            ];
            const preflight = await fetch(base + '/api/formulas/1', {method:'OPTIONS', headers:{
                Origin: origin, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization'
            }});
            assert.equal(preflight.status, 204);
            assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
            assert.match(preflight.headers.get('access-control-allow-headers'), /Authorization/i);
            const ids = [];
            for (const [nombre, type, bytes] of fixtures) {
                const result = await request('/api/formulas', owner, 'POST', {
                    nombre, archivo: 'data:' + type + ';base64,' + bytes.toString('base64')
                });
                assert.equal(result.status, 201);
                ids.push((await result.json()).formula.id);
            }
            await query("UPDATE formulas_medicas SET estado='RECHAZADA' WHERE id=$1", [ids[0]]);
            await close();
            await database.close();
            database = new PGlite(join(sandbox, 'postgres'));
            await listen();
            for (const [i, [name, type, bytes]] of fixtures.entries()) {
                for (const disposition of ['inline', 'attachment']) {
                    const result = await request('/api/formulas/' + ids[i] + (disposition === 'attachment' ? '?descarga=1' : ''), owner);
                    assert.equal(result.status, 200);
                    assert.equal(result.headers.get('content-type'), type);
                    assert.equal(result.headers.get('cache-control'), 'no-store');
                    assert.ok(result.headers.get('content-disposition').startsWith(disposition + ';'));
                    if (i === 0) assert.match(result.headers.get('content-disposition'), /filename\*=UTF-8''/i);
                    else assert.ok(result.headers.get('content-disposition').includes(name));
                    assert.deepEqual(Buffer.from(await result.arrayBuffer()), bytes);
                }
            }
            assert.equal((await request('/api/formulas/' + ids[0], other)).status, 404);
            assert.equal((await request('/api/formulas/' + ids[0] + '?descarga=1', admin)).status, 403);
            assert.equal((await request('/api/formulas/' + ids[0])).status, 401);
            const missing = await query("INSERT INTO formulas_medicas(usuario_id,nombre_archivo,nombre_original,tipo_mime,estado) VALUES(1,'ausente.pdf','Ausente.pdf','application/pdf','VALIDADA') RETURNING id");
            const result = await request('/api/formulas/' + missing.rows[0].id + '?descarga=1', owner);
            assert.equal(result.status, 404);
            assert.match((await result.json()).mensaje, /original no está disponible/);
            const corrupt = await query("INSERT INTO formulas_medicas(usuario_id,nombre_archivo,nombre_original,tipo_mime,estado) VALUES(1,'corrupto.pdf','Corrupto.pdf','application/pdf','VALIDADA') RETURNING id");
            await writeFile(join(process.env.PRIVATE_UPLOADS_DIR, 'corrupto.pdf'), '{"mensaje":"archivo incorrecto"}');
            assert.equal((await request('/api/formulas/' + corrupt.rows[0].id + '?descarga=1', owner)).status, 422);

            const nativeFetch = global.fetch;
            const remoteOrigin = 'https://saludclicktest.supabase.co';
            process.env.PRIVATE_STORAGE_URL = remoteOrigin;
            process.env.PRIVATE_STORAGE_BUCKET = 'documentos-test';
            process.env.PRIVATE_STORAGE_KEY = 'fixture';
            const remoteCalls = [];
            global.fetch = (url, options) => {
                if (new URL(url).origin !== remoteOrigin) return nativeFetch(url, options);
                remoteCalls.push(options.method);
                assert.match(new URL(url).pathname, /^\/storage\/v1\/object\/authenticated\/documentos-test\//);
                return Promise.resolve(new Response(fixtures[0][2], { status: 200 }));
            };
            try {
                const remote = await request('/api/formulas/' + ids[0], owner);
                assert.equal(remote.status, 200);
                assert.deepEqual(Buffer.from(await remote.arrayBuffer()), fixtures[0][2]);
                assert.deepEqual(remoteCalls, ['GET']);
            } finally {
                global.fetch = nativeFetch;
                delete process.env.PRIVATE_STORAGE_URL;
                delete process.env.PRIVATE_STORAGE_BUCKET;
                delete process.env.PRIVATE_STORAGE_KEY;
            }
        });

        if (process.env.PATIENT_BROWSER_EVIDENCE === '1') await t.test('visor, descarga y formulario en Edge', async () => {
            const { abrirEdge } = require('./support/afiliados-edge.cjs');
            const evidence = join(sandbox, 'capturas');
            const downloads = join(sandbox, 'descargas');
            await mkdir(evidence);
            await mkdir(downloads);
            const browser = await abrirEdge();
            const { send, evaluate, until } = browser;
            const failures = [];
            browser.onEvent('Network.responseReceived', ({ response }) => {
                if (response.status >= 400 && response.url.startsWith(base)) failures.push([new URL(response.url).pathname, response.status]);
            });
            try {
                const user = { id: 1, rol_id: 2, nombre: 'Paciente', apellido: 'Prueba' };
                await send('Page.addScriptToEvaluateOnNewDocument', {source: `if (location.origin === ${JSON.stringify(frontendOrigin)}) {
                    window.SALUDCLICK_API_URL=${JSON.stringify(base)};
                    sessionStorage.setItem('saludclick_token', ${JSON.stringify(owner)});
                    sessionStorage.setItem('saludclick_user', ${JSON.stringify(JSON.stringify(user))});
                }`});
                await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
                const openRecord = (name, action) => evaluate(`[...document.querySelectorAll('#listaFormulas article')]
                    .find(r=>r.querySelector('h2').textContent===${JSON.stringify(name)}).querySelectorAll('button')[${action}].click()`);
                const screenshot = async name => {
                    const { data } = await send('Page.captureScreenshot', { format: 'png' });
                    await require('node:fs/promises').writeFile(join(evidence, name + '.png'), Buffer.from(data, 'base64'));
                };
                for (const width of [390, 768, 1440]) {
                    await send('Emulation.setDeviceMetricsOverride', {width, height: 880, deviceScaleFactor: 1, mobile: width < 768});
                    for (const mode of ['light', 'dark']) {
                        await send('Page.navigate', {url: frontendOrigin + '/pages/formulas.html'});
                        await until(() => evaluate("location.pathname.endsWith('/formulas.html') && !!document.querySelector('#listaFormulas article') && !!document.querySelector('.saludclick-theme')"));
                        await evaluate(`if (document.documentElement.dataset.theme !== '${mode}') document.querySelector('.saludclick-theme').click()`);
                        await openRecord('Original.png', 0);
                        await until(() => evaluate("document.querySelector('#visorFormula').open && document.querySelector('#visorFormula img')?.naturalWidth > 0"));
                        assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth+1'), true);
                        await screenshot(`formulas-${mode}-${width}`);
                        await evaluate("document.querySelector('#visorFormula').close()");
                        await openRecord('Fórmula 漢.pdf', 0);
                        await until(() => evaluate("document.querySelector('#visorFormula').open && document.querySelector('#visorFormula iframe')?.src.startsWith('blob:')"));
                        if (width === 1440) {
                            await new Promise(resolve => setTimeout(resolve, 800));
                            await screenshot(`pdf-${mode}-${width}`);
                        }
                        await evaluate("document.querySelector('#visorFormula').close()");
                        if (width === 1440 && mode === 'light') {
                            await openRecord('Fórmula 漢.pdf', 1);
                            await until(async () => (await readFile(join(downloads, 'Fórmula 漢.pdf'))).length > 0);
                            const { rows: [formula] } = await query("SELECT nombre_archivo FROM formulas_medicas WHERE nombre_original = 'Fórmula 漢.pdf'");
                            assert.deepEqual(await readFile(join(downloads, 'Fórmula 漢.pdf')), await readFile(join(process.env.PRIVATE_UPLOADS_DIR, formula.nombre_archivo)));
                            await openRecord('Ausente.pdf', 0);
                            await until(() => evaluate("document.querySelector('#formulaMensaje').textContent.includes('no está disponible') && !document.querySelector('#visorFormula').open"));
                        }
                        await send('Page.navigate', {url: frontendOrigin + '/pages/perfil.html'});
                        await until(() => evaluate("location.pathname.endsWith('/perfil.html') && !!document.querySelector('#patientPasswordTitle') && document.querySelector('#email')?.value === 'fixture1@example.test'"));
                        await evaluate("document.querySelector('#patientPasswordTitle').scrollIntoView({block:'center', behavior:'instant'})");
                        await new Promise(resolve => setTimeout(resolve, 300));
                        assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth+1'), true);
                        await screenshot(`perfil-${mode}-${width}`);
                    }
                }
                await evaluate(`(() => {
                    const form = document.querySelector('.patient-password-card form');
                    form.elements.actual.value = 'PruebaTemporal1';
                    form.elements.nueva.value = 'Contraseña temporal2';
                    form.elements.confirmacion.value = 'Otra prueba3';
                    form.querySelector('[data-reveal="actual"]').click();
                    form.querySelector('button[type="submit"]').click();
                })()`);
                await until(() => evaluate("document.querySelector('.patient-password-message').textContent.includes('no coinciden')"));
                assert.equal(await evaluate("document.querySelector('#patientPassword-actual').type"), 'text');
                await evaluate("document.querySelector('.patient-password-card button[type=reset]').click()");
                assert.equal(await evaluate("document.querySelector('#patientPassword-actual').type"), 'password');
                assert.ok(failures.every(([path, status]) => status === 404 && path.startsWith('/api/formulas/')), JSON.stringify(failures));
                assert.deepEqual(browser.errores, []);
                t.diagnostic('Capturas: ' + evidence);
            } catch (error) {
                const state = await evaluate("({path: location.pathname, theme: !!document.querySelector('.saludclick-theme'), message: document.querySelector('#formulaMensaje')?.textContent, rows: document.querySelectorAll('#listaFormulas article').length})").catch(() => null);
                t.diagnostic(JSON.stringify({state, failures, errors: browser.errores}));
                throw error;
            } finally {
                await browser.cerrar();
            }
        });

        await t.test('contraseña, JWT previos, recuperación, Google y límite de intentos', async () => {
            const change = (token, current, fresh, confirmation = fresh) =>
                request('/api/auth/paciente/password', token, 'POST', { actual: current, nueva: fresh, confirmacion: confirmation, id: 2 });
            assert.equal((await change(undefined, actual, next)).status, 401);
            assert.equal((await change(admin, actual, next)).status, 403);
            assert.equal((await change(owner, 'incorrecta', next)).status, 403);
            assert.equal((await change(owner, actual, 'corta')).status, 400);
            assert.equal((await change(owner, actual, next, 'confirmacion diferente')).status, 400);
            assert.equal((await change(owner, actual, actual)).status, 400);
            assert.equal((await change(await issue(4), actual, next)).status, 409);
            const result = await change(owner, actual, next);
            assert.equal(result.status, 200);
            assert.equal((await result.json()).ok, true);
            assert.equal((await request('/api/formulas', owner)).status, 401);
            assert.equal((await request('/api/formulas', other)).status, 200);
            assert.equal((await query('SELECT usuario_id FROM tokens_recuperacion')).rows[0].usuario_id, 2);
            await assert.rejects(auth.login({ correo: 'fixture1@example.test', password: actual }), /incorrectos/);
            const loggedIn = await auth.login({ correo: 'fixture1@example.test', password: next });
            assert.equal((await request('/api/formulas', loggedIn.token)).status, 200);
            const { OAuth2Client } = require('google-auth-library');
            const originalVerify = OAuth2Client.prototype.verifyIdToken;
            OAuth2Client.prototype.verifyIdToken = async () => ({
                getPayload: () => ({ email: 'fixture4@example.test', email_verified: true, sub: 'oauth-only' })
            });
            try {
                const signedIn = await auth.googleLogin('credencial-google-de-prueba');
                assert.equal(signedIn.usuario.id, 4);
                assert.equal((await request('/api/formulas', signedIn.token)).status, 200);
            } finally {
                OAuth2Client.prototype.verifyIdToken = originalVerify;
            }
            assert.equal((await change(await issue(5), actual, next)).status, 200);
            assert.equal((await query('SELECT google_subject FROM usuarios WHERE id=5')).rows[0].google_subject, 'linked-google');
            const limited = await issue(6);
            for (let i = 0; i < 5; i++) assert.equal((await change(limited, 'incorrecta', next)).status, 403);
            assert.equal((await change(limited, actual, next)).status, 429);
        });
    } finally {
        if (frontend) {
            const stopped = new Promise(resolve => frontend.close(resolve));
            frontend.closeAllConnections();
            await stopped;
        }
        await close();
        await database.close();
    }
});

