const assert = require("node:assert/strict");
const { Client } = require("pg");
const express = require("express");
const jwt = require("jsonwebtoken");
const { crearConsultaInventario } = require("../src/services/ips-inventario.service");

async function main() {
    const client = new Client({ connectionString: process.env.IPS_INVENTORY_TEST_URL });
    await client.connect();
    const pool = { query: (...args) => client.query(...args), connect: async () => ({ query: (...args) => client.query(...args), release() {} }) };
    try {
        await client.query(`CREATE TABLE IF NOT EXISTS usuarios(id int,rol_id int,estado text,session_version int);
            CREATE TABLE IF NOT EXISTS ips_entidades(id int,nombre text,activa boolean);
            CREATE TABLE IF NOT EXISTS ips_accesos(usuario_id int,ips_id int,activo boolean,revocado_at timestamptz);
            CREATE TABLE IF NOT EXISTS ips_eps(ips_id int,eps_id text,activa boolean);
            CREATE TABLE IF NOT EXISTS eps_entidades(id text,activa boolean);
            CREATE TABLE IF NOT EXISTS afiliado_cuentas_origen(usuario_id int,eps_id text,verificado_at timestamptz);
            CREATE TABLE IF NOT EXISTS eps_farmacias(farmacia_id int,eps_id text,activa boolean);
            CREATE TABLE IF NOT EXISTS dispensaciones_etapas(solicitud_id int,ips_id int,estado text,autorizacion_fecha timestamptz);
            TRUNCATE usuarios,ips_entidades,ips_accesos,ips_eps,eps_entidades,afiliado_cuentas_origen,eps_farmacias,dispensaciones_etapas;
            INSERT INTO usuarios VALUES (10,4,'ACTIVO',1),(11,4,'ACTIVO',1),(20,2,'ACTIVO',1),(21,2,'ACTIVO',1);
            INSERT INTO ips_entidades VALUES (1,'IPS Uno',true),(2,'IPS Dos',true);
            INSERT INTO ips_accesos VALUES (10,1,true,NULL),(11,2,true,NULL);
            INSERT INTO eps_entidades VALUES ('e1',true),('e2',true);
            INSERT INTO ips_eps VALUES (1,'e1',true),(2,'e2',true);
            INSERT INTO afiliado_cuentas_origen VALUES (20,'e1',now()),(21,'e2',now());
            INSERT INTO eps_farmacias VALUES (30,'e1',true),(31,'e2',true);
            INSERT INTO dispensaciones_etapas VALUES (100,1,'PENDIENTE','2026-01-02 12:00:00+00'),(100,1,'PENDIENTE','2026-01-02 12:00:00+00'),(101,1,'ENTREGADA','2026-01-03 12:00:00+00'),(200,2,'RECHAZADA','2026-01-03 12:00:00+00');`);
        const service = crearConsultaInventario(pool);
        const uno = await service({ id: 10, sv: 1, iat: 1 }, {});
        const dos = await service({ id: 11, sv: 1, iat: 1 }, {});
        assert.equal(uno.solicitudes_recibidas, 2);
        assert.equal(uno.solicitudes_entregadas, 1);
        assert.equal(uno.clientes_activos, 1);
        assert.equal(uno.farmacias_vinculadas, 1);
        assert.equal(dos.solicitudes_recibidas, 1);
        assert.equal(dos.solicitudes_rechazadas, 1);
        const sql = await client.query(`SELECT count(DISTINCT solicitud_id)::int total FROM dispensaciones_etapas WHERE ips_id=1`);
        assert.equal(uno.solicitudes_recibidas, sql.rows[0].total);
        assert.equal((await service({ id: 10, sv: 1, iat: 1 }, { desde: '2026-01-03', hasta: '2026-01-03' })).solicitudes_recibidas, 1);
        await assert.rejects(service({ id: 10, sv: 1, iat: 1 }, { desde: '2026-02-01', hasta: '2026-01-01' }));
        await assert.rejects(service({ id: 99, sv: 1, iat: 1 }, {}), error => error.status === 403);
        const databaseModule = require.resolve("../src/config/database");
        require(databaseModule);
        require.cache[databaseModule].exports = pool;
        const app = express();
        app.use("/api/ips", require("../src/routes/ips.routes").createIpsRouter());
        const server = app.listen(0, "127.0.0.1");
        await new Promise(resolve => server.once("listening", resolve));
        const base = `http://127.0.0.1:${server.address().port}/api/ips/inventario`;
        const secret = process.env.JWT_SECRET || "ips-inventario-local-test";
        process.env.JWT_SECRET = secret;
        const token = (id, rol) => jwt.sign({ id, rol, sv: 1 }, secret, { expiresIn: "5m" });
        try {
            assert.equal((await fetch(base)).status, 401);
            assert.equal((await fetch(base, { headers: { Authorization: `Bearer ${token(20, 2)}` } })).status, 403);
            const response = await fetch(base, { headers: { Authorization: `Bearer ${token(10, 4)}` } });
            assert.equal(response.status, 200);
            assert.equal((await response.json()).datos.solicitudes_recibidas, 2);
            console.log('PASS HTTP auth, endpoint response, counts, deduplication, IPS isolation, date filters');
        } finally { await new Promise(resolve => server.close(resolve)); }
    } finally { await client.end(); }
}

main().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
