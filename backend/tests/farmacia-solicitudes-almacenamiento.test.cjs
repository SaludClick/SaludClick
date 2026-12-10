require('./support/isolate-database.cjs');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const jwt = require('jsonwebtoken');
const repository = require('../src/repositories/farmacia-operacion.repository');
const notifications = require('../src/repositories/farmacia-notificaciones.repository');

test('Solicitudes conserva el listado y sus indicadores si falla una fórmula privada', async t => {
    const settings = {
        JWT_SECRET: 'farmacia-storage-fixture',
        FARMACIA_SOLICITUDES_ENABLED: 'true',
        PRIVATE_STORAGE_URL: 'https://fixture.supabase.co',
        PRIVATE_STORAGE_BUCKET: 'privado',
        PRIVATE_STORAGE_KEY: 'fixture'
    };
    for (const [key, value] of Object.entries(settings)) {
        const previous = process.env[key];
        process.env[key] = value;
        t.after(() => {
            if (previous === undefined) delete process.env[key];
            else process.env[key] = previous;
        });
    }
    t.mock.method(require('../src/config/database'), 'query', async () => ({ rows: [] }));
    t.mock.method(notifications, 'usuarioVigente', async id => ({ id, rol_id: 3, estado: 'ACTIVO' }));
    const unavailable = {
        id: 1, nombre: 'Fórmula 1.pdf', tipo_mime: 'application/pdf', permite_descarga: false,
        nombre_archivo: '10000000-0000-4000-8000-000000000000.pdf'
    };
    const available = {
        ...unavailable, id: 2, nombre: 'Fórmula 2.pdf',
        nombre_archivo: '20000000-0000-4000-8000-000000000000.pdf'
    };
    const order = { id: 7, formulas: [unavailable, available] };
    const resumen = { pendientes: 1, preparando: 0, listas: 0 };
    const paginacion = { total: 1, paginas: 1 };
    const denied = () => { throw Object.assign(new Error('Solicitud no disponible.'), { status: 404 }); };
    t.mock.method(repository, 'createRepository', () => ({
        listar: async id => ({ pedidos: id === 30 ? [order] : [], resumen, paginacion }),
        detalle: async (id, pedidoId) => id === 30 && pedidoId === 7 ? { pedido: order } : denied(),
        formula: async (id, pedidoId, formulaId) => {
            const formula = id === 30 && pedidoId === 7 && order.formulas.find(item => item.id === formulaId);
            return formula || denied();
        }
    }));
    const fetchHttp = globalThis.fetch;
    let storageStatus = 400;
    const calls = t.mock.method(globalThis, 'fetch', async (url, options) => {
        if (!url.startsWith(settings.PRIVATE_STORAGE_URL)) return fetchHttp(url, options);
        assert.equal(options.headers.apikey, settings.PRIVATE_STORAGE_KEY);
        if (options.method === 'HEAD') {
            assert.match(url, /\/object\/info\/authenticated\/privado\//);
            return new Response(null, { status: url.endsWith(unavailable.nombre_archivo) ? storageStatus : 200 });
        }
        assert.equal(options.method, 'GET');
        assert.match(url, /\/object\/authenticated\/privado\//);
        assert.ok(url.endsWith(available.nombre_archivo));
        return new Response('%PDF-fixture');
    });

    const server = require('../src/app').listen(0, '127.0.0.1');
    await require('node:events').once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    const origin = `http://127.0.0.1:${server.address().port}`;
    function request(path, id = 30, rol = 3) {
        const headers = id ? { Authorization: 'Bearer ' + jwt.sign({ id, rol }, settings.JWT_SECRET, { expiresIn: '1h' }) } : {};
        return fetchHttp(origin + path, { headers });
    }
    const listPath = '/api/farmacia/pedidos?pagina=1&estado=activas';
    const detailPath = '/api/farmacia/pedidos/7';
    const formulaPath = detailPath + '/formulas/';
    assert.equal((await request(listPath, null)).status, 401);
    assert.equal((await request(listPath, 30, 2)).status, 403);
    assert.equal((await request(detailPath, 31)).status, 404);
    assert.equal((await request(formulaPath + '2', 31)).status, 404);
    assert.equal((await request('/private_uploads/' + available.nombre_archivo)).status, 404);
    assert.equal(calls.mock.callCount(), 0);

    for (const status of [400, 404, 503]) {
        storageStatus = status;
        const list = await request(listPath);
        assert.equal(list.status, 200);
        assert.equal(list.headers.get('cache-control'), 'no-store');
        const data = await list.json();
        assert.deepEqual(data.resumen, resumen);
        assert.deepEqual(data.paginacion, paginacion);
        assert.equal(data.pedidos[0].id, 7);
        const { nombre_archivo, ...metadata } = available;
        assert.deepEqual(data.pedidos[0].formulas, [metadata]);
        const detail = await request(detailPath);
        assert.equal(detail.status, 200);
        assert.deepEqual((await detail.json()).pedido.formulas, [metadata]);
        assert.equal((await request(formulaPath + '1')).status, status === 404 ? 404 : 503);
    }

    const preview = await request(formulaPath + '2');
    assert.equal(preview.status, 200);
    assert.equal(preview.headers.get('cache-control'), 'no-store');
    assert.match(preview.headers.get('content-disposition'), /^inline/);
    assert.equal(await preview.text(), '%PDF-fixture');
    assert.equal((await request(formulaPath + '2?descarga=1')).status, 403);
    await assert.rejects(
        require('../src/services/farmacia-formula-archivo.service').formulasDisponibles([unavailable]),
        { status: 503 }
    );
});
