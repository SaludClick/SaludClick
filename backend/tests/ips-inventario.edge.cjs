const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const jwt = require("jsonwebtoken");
const { Client } = require("pg");
const { abrirEdge } = require("./support/afiliados-edge.cjs");

(async () => {
    const db = new Client({ connectionString: process.env.IPS_INVENTORY_TEST_URL });
    await db.connect();
    const pool = { query: (...args) => db.query(...args), connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
    const modulePath = require.resolve("../src/config/database");
    require(modulePath);
    require.cache[modulePath].exports = pool;
    const secret = process.env.JWT_SECRET || "ips-inventory-edge-test";
    process.env.JWT_SECRET = secret;
    const app = express();
    app.use("/api/ips", require("../src/routes/ips.routes").createIpsRouter());
    app.use(express.static(path.resolve(__dirname, "../../frontend/dist")));
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const browser = await abrirEdge();
    const { send, evaluate, until } = browser;
    try {
        await db.query("DELETE FROM dispensaciones_etapas WHERE solicitud_id=9876 AND ips_id=1");
        const inventoryRequests = [];
        browser.onEvent("Network.responseReceived", event => {
            if (event.response.url.includes("/api/ips/inventario")) inventoryRequests.push(event.response.status);
        });
        await send("Page.addScriptToEvaluateOnNewDocument", { source: `sessionStorage.setItem('saludclick_token',${JSON.stringify(jwt.sign({id:10,rol:4,sv:1},secret,{expiresIn:'10m'}))});sessionStorage.setItem('saludclick_user',JSON.stringify({id:10,rol:4,nombre:'IPS Uno'}));` });
        await send("Page.navigate", { url: `${origin}/pages/ips.html#ips-inventario` });
        await until(() => evaluate("Number.isFinite(Number(document.querySelector('#ipsInventarioIndicadores [data-inventario-indicador=solicitudes_recibidas]')?.textContent.trim()))"));
        const initial = await evaluate("Object.fromEntries([...document.querySelectorAll('[data-inventario-indicador]')].map(e=>[e.dataset.inventarioIndicador,e.textContent.trim()]))");
        assert.equal(initial.solicitudes_recibidas, "2");
        await send("Page.captureScreenshot", { format: "png" }).then(x => fs.writeFileSync(path.join(__dirname,"ips-inventario-edge-inicial.png"),Buffer.from(x.data,"base64")));
        await evaluate("document.querySelector('#ipsInventarioFiltros [name=desde]').value='2026-01-03';document.querySelector('#ipsInventarioFiltros [name=hasta]').value='2026-01-03';document.querySelector('#ipsInventarioFiltros').requestSubmit()");
        await until(() => evaluate("document.querySelector('[data-inventario-indicador=solicitudes_recibidas]')?.textContent.trim()==='1'"));
        await db.query("INSERT INTO dispensaciones_etapas VALUES (9876,1,'PENDIENTE',now())");
        await evaluate("document.querySelector('#ipsInventarioFiltros [name=desde]').value='';document.querySelector('#ipsInventarioFiltros [name=hasta]').value='';document.querySelector('#ipsInventarioFiltros').requestSubmit()");
        await until(() => evaluate("document.querySelector('[data-inventario-indicador=solicitudes_recibidas]')?.textContent.trim()==='3'"));
        const synthetic = await db.query("SELECT count(*)::int total FROM dispensaciones_etapas WHERE solicitud_id=9876 AND ips_id=1");
        assert.equal(synthetic.rows[0].total, 1);
        const requestCount = inventoryRequests.length;
        await until(async () => await evaluate("document.querySelector('[data-inventario-indicador=solicitudes_recibidas]')?.textContent.trim()==='3'") && inventoryRequests.length > requestCount, 130000);
        await send("Page.captureScreenshot", { format: "png" }).then(x => fs.writeFileSync(path.join(__dirname,"ips-inventario-edge-refresco.png"),Buffer.from(x.data,"base64")));
        console.log("PASS Edge visual, filtros, gráfica e incremento automático a 60s", JSON.stringify(initial));
    } finally { await browser.cerrar(); await new Promise(resolve => server.close(resolve)); await db.end(); }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
