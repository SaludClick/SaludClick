const assert = require("node:assert/strict");
const { test } = require("node:test");
const { once } = require("node:events");
const express = require("express");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const { PGlite } = require("@electric-sql/pglite");
const { createRouter } = require("../src/routes/dispensacion.routes");
const { createDispensacion } = require("../src/services/dispensacion.service");

test("perfil de domiciliario, correo verificado y seguridad con cuentas aisladas", async () => {
    process.env.JWT_SECRET = "domiciliario-perfil-test";
    const db = new PGlite();
    const mail = [];
    const service = createDispensacion({ connect: async () => ({ query: db.query.bind(db), release() {} }) },
        { sendMail: async message => { mail.push(message); } });
    const app = express();
    app.use(express.json());
    app.use(createRouter({ service, enabled: () => true }));
    const server = app.listen(0, "127.0.0.1");
    try {
        await once(server, "listening");
        const hash = await bcrypt.hash("Domiciliario-prueba-actual", 4);
        await db.exec(`
            CREATE TABLE usuarios (
                id int PRIMARY KEY, nombre text, apellido text, correo text UNIQUE, telefono text, rol_id int, estado text,
                password text, google_subject text, session_version int DEFAULT 1, correo_verificado_at timestamptz, updated_at timestamptz
            );
            CREATE TABLE farmacia_personal_dispensacion (usuario_id int PRIMARY KEY, farmacia_id int, perfil text, activo boolean);
            CREATE TABLE tokens_recuperacion (usuario_id int);
            INSERT INTO usuarios (id,nombre,apellido,correo,rol_id,estado,google_subject,password) VALUES
                (5,'Ana','Uno','ana@example.test',5,'ACTIVO',null,''),
                (6,'Beto','Dos','beto@example.test',5,'ACTIVO','google-beto','!GOOGLE'),
                (3,'Farmacia','Test','farmacia@example.test',3,'ACTIVO',null,''),
                (2,'Paciente','Test','paciente@example.test',2,'ACTIVO',null,'');
            INSERT INTO farmacia_personal_dispensacion VALUES (3,3,'RESPONSABLE',true),(5,3,'DOMICILIARIO',true),(6,3,'DOMICILIARIO',true);
            INSERT INTO tokens_recuperacion VALUES (5),(6);
        `);
        await db.query("UPDATE usuarios SET password=$1 WHERE id=5", [hash]);
        const issuer = (id, rol, sv = 1) => jwt.sign({ id, rol, sv }, process.env.JWT_SECRET, { expiresIn: "5m" });
        const courier = issuer(5, 5);
        const google = issuer(6, 5);
        const request = async (suffix, expected, { token = courier, method = "GET", input } = {}) => {
            const response = await fetch(`http://127.0.0.1:${server.address().port}/mi-perfil${suffix}`, {
                method, signal: AbortSignal.timeout(5000),
                headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
                body: input ? JSON.stringify(input) : undefined
            });
            const data = await response.json();
            assert.equal(response.status, expected, data.mensaje);
            assert.equal(response.headers.get("cache-control"), "no-store");
            return data.datos;
        };
        const initial = await request("", 200);
        assert.equal(initial.password_local, true);
        assert.equal(initial.rol_id, 5);
        assert.equal(Object.hasOwn(initial, "password"), false);
        assert.equal((await request("", 200, { token: google })).password_local, false);
        await request("", 403, { token: issuer(2, 2) });
        const personal = { nombre: "Ana María", apellido: "Uno Dos", telefono: "+57 123456" };
        await request("", 400, { method: "PUT", input: { ...personal, id: 6, rol_id: 1 } });
        assert.equal((await request("", 200, { token: google })).nombre, "Beto");
        assert.equal((await request("", 200, { method: "PUT", input: personal })).telefono, personal.telefono);
        const nueva = "Domiciliario-prueba-nueva";
        const actual = "Domiciliario-prueba-actual";
        const change = { method: "POST", input: { actual, nueva, confirmacion: nueva } };
        await request("/password", 409, { ...change, token: google });
        await request("/password", 403, { ...change, input: { ...change.input, actual: "incorrecta" } });
        await request("/password", 400, { ...change, input: { actual, nueva: actual, confirmacion: actual } });
        await request("/password", 200, change);
        await request("", 401);
        assert.equal((await db.query("SELECT 1 FROM tokens_recuperacion WHERE usuario_id=5")).rows.length, 0);
        assert.equal(await bcrypt.compare(nueva, (await db.query("SELECT password FROM usuarios WHERE id=5")).rows[0].password), true);
        const current = issuer(5, 5, 2);
        const email = { token: current, method: "POST", input: { correo: "nuevo@example.test", actual: nueva } };
        await request("/correo", 409, { ...email, input: { ...email.input, correo: "paciente@example.test" } });
        const sent = await request("/correo", 200, email);
        assert.equal(Object.hasOwn(sent, "codigo"), false);
        assert.equal(mail[0].to, "nuevo@example.test");
        assert.equal((await request("", 200, { token: current })).correo, "ana@example.test");
        const codigo = mail[0].text.split("\n\n").at(-1);
        const verify = { token: current, method: "POST", input: { codigo } };
        await request("/correo/confirmar", 409, { ...verify, token: google });
        await request("/correo/confirmar", 409, { ...verify, input: { codigo: codigo + "x" } });
        await request("/correo/confirmar", 200, verify);
        await request("/correo/confirmar", 401, verify);
        assert.equal((await request("", 200, { token: issuer(5, 5, 3) })).correo, "nuevo@example.test");
        for (let count = 1; count < 5; count++) {
            await request("/password", 409, { ...change, token: google });
        }
        await request("/password", 429, { ...change, token: google });
        assert.equal((await db.query("SELECT password FROM usuarios WHERE id=6")).rows[0].password, "!GOOGLE");
    } finally {
        await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
        await db.close();
    }
});
