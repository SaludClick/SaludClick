const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { test } = require('node:test');

const chromePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const frontend = path.resolve(__dirname, '../../frontend/dist');
const migration = fs.readFileSync(path.resolve(__dirname, '../prisma/migrations/20261203120000_farmacia_inventario_cajas/migration.sql'), 'utf8');

async function freePort() {
    const server = net.createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    await new Promise(resolve => server.close(resolve));
    return port;
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

test('Farmacia visual: catálogo, cajas, alertas, reportes y ausencia de precios', { timeout: 120000 }, async () => {
    assert.ok(fs.existsSync(chromePath), `No se encontró Chrome: ${chromePath}`);
    assert.ok(fs.existsSync(path.join(frontend, 'pages/farmacia-medicamentos.html')), 'Falta la compilación local del frontend');
    const db = new PGlite();
    await db.exec(`CREATE TABLE medicamentos (
        id serial PRIMARY KEY, nombre text NOT NULL, descripcion text NOT NULL DEFAULT '', presentacion text,
        categoria_id integer, precio numeric NOT NULL DEFAULT 0, stock integer NOT NULL DEFAULT 0,
        estado text NOT NULL DEFAULT 'DISPONIBLE', imagen text
    )`);
    await db.exec(migration);
    await db.exec(`INSERT INTO medicamentos(id,nombre,descripcion,presentacion,categoria_id,precio,stock,estado,unidades_por_caja,stock_minimo_cajas)
        VALUES (1,'Medicamento bajo','Prueba','Caja',1,9000,6,'DISPONIBLE',10,1),
               (2,'Medicamento agotado','Prueba','Caja',1,8500,0,'DISPONIBLE',10,1)`);
    await db.exec(`SELECT setval(pg_get_serial_sequence('medicamentos','id'),(SELECT max(id) FROM medicamentos))`);

    const app = express(); app.use(express.json({ limit: '2mb' }));
    app.use((req,_res,next)=>{ if(req.path.startsWith('/api/')) console.log('API',req.method,req.path); next(); });
    const rows = async () => (await db.query(`SELECT id,nombre,descripcion,presentacion,categoria_id,stock,estado,imagen,unidades_por_caja,stock_minimo_cajas FROM medicamentos ORDER BY id`)).rows;
    const present = async med => ({ ...med, precio: undefined, categoria: { id: med.categoria_id, nombre: 'Prueba' }, cajas_completas: med.unidades_por_caja ? Math.floor(med.stock / med.unidades_por_caja) : null, unidades_restantes: med.unidades_por_caja ? med.stock % med.unidades_por_caja : null });
    app.get('/api/farmacia/verificar-acceso', (_q,r) => r.json({ ok:true,operacionHabilitada:true,solicitudesHabilitadas:true,notificacionesHabilitadas:false,inventarioPropioHabilitado:false }));
    app.get('/api/farmacia/medicamentos/permisos', async (_q,r) => r.json({ ok:true,puedeCrear:true,categorias:[{id:1,nombre:'Prueba'}],ambitos:(await rows()).map(x=>({medicamento_id:x.id,version:1})) }));
    app.get('/api/farmacia/medicamentos', async (_q,r) => { const meds=await rows(); r.json({ ok:true,medicamentos:await Promise.all(meds.map(present)),paginacion:{pagina:1,tamano:50,total:meds.length,paginas:1} }); });
    app.get('/api/farmacia/medicamentos/:id', async (q,r) => { const result=await db.query('SELECT * FROM medicamentos WHERE id=$1',[Number(q.params.id)]); if(!result.rows[0])return r.status(404).json({ok:false}); r.json({ok:true,medicamento:await present(result.rows[0])}); });
    app.post('/api/farmacia/medicamentos', async (q,r) => { const b=q.body; const result=await db.query(`INSERT INTO medicamentos(nombre,descripcion,presentacion,categoria_id,estado,stock,unidades_por_caja,stock_minimo_cajas)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,[b.nombre,b.descripcion,b.presentacion,b.categoria_id,b.estado,b.cantidad_cajas*b.unidades_por_caja,b.unidades_por_caja,b.stock_minimo_cajas]); r.json({ok:true,id:result.rows[0].id}); });
    app.patch('/api/farmacia/medicamentos/:id', async (q,r) => { const b=q.body; const current=(await db.query('SELECT * FROM medicamentos WHERE id=$1',[Number(q.params.id)])).rows[0];
        const units=b.unidades_por_caja??current.unidades_por_caja, stock=b.cantidad_cajas===undefined?current.stock:b.cantidad_cajas*units, minimum=b.stock_minimo_cajas??current.stock_minimo_cajas;
        await db.query('UPDATE medicamentos SET unidades_por_caja=$1,stock=$2,stock_minimo_cajas=$3 WHERE id=$4',[units,stock,minimum,Number(q.params.id)]); r.json({ok:true}); });
    app.get('/api/farmacia/dashboard/usuarios-vinculados', (_q,r) => r.json({total:1}));
    app.get('/api/farmacia/dashboard/estadisticas', async (_q,r) => { const meds=await rows(); const alerts=meds.filter(m=>m.estado==='DISPONIBLE'&&m.unidades_por_caja&&m.stock<=m.unidades_por_caja*m.stock_minimo_cajas).map(m=>({nombre:m.nombre,presentacion:m.presentacion,disponibles:m.stock,cajas_completas:Math.floor(m.stock/m.unidades_por_caja),unidades_restantes:m.stock%m.unidades_por_caja,unidades_por_caja:m.unidades_por_caja,stock_minimo_cajas:m.stock_minimo_cajas,estado_inventario:m.stock===0?'No disponible':'Stock bajo'}));
        r.json({disponible:true,indicadores:{solicitudesRecibidas:0},operacion:{},graficos:{evolucion:[],estados:[],pendientesMes:[],completadasMes:[],meses:[],pacientes:[],medicamentos:[]},periodo:{hasta:new Date().toISOString().slice(0,10)},existencias:{disponibles:meds.filter(m=>m.stock>0).length,bajos:alerts.filter(x=>x.estado_inventario==='Stock bajo').length,agotados:alerts.filter(x=>x.estado_inventario==='No disponible').length,cajas_completas:meds.reduce((a,m)=>a+(m.unidades_por_caja?Math.floor(m.stock/m.unidades_por_caja):0),0)},alertasStock:alerts,actividad:[],destacados:[],tendencia:null}); });
    app.use(express.static(frontend));
    const server=app.listen(0,'127.0.0.1'); await new Promise(resolve=>server.once('listening',resolve));
    const debugPort=await freePort(), profile=fs.mkdtempSync(path.join(os.tmpdir(),'saludclick-farmacia-chrome-'));
    const browser=spawn(chromePath,['--headless=new','--disable-gpu','--disable-gpu-compositing','--disable-gpu-rasterization','--disable-features=Vulkan,UseSkiaRenderer','--use-angle=swiftshader','--no-first-run','--no-default-browser-check','--remote-allow-origins=*','--remote-debugging-address=127.0.0.1',`--remote-debugging-port=${debugPort}`,`--user-data-dir=${profile}`,'about:blank'],{windowsHide:true,stdio:['ignore','ignore','pipe']});
    let stderr=''; browser.stderr.on('data',chunk=>stderr+=chunk.toString());
    let socket, id=0; const pending=new Map();
    const command=(method,params={})=>new Promise((resolve,reject)=>{const n=++id;const timer=setTimeout(()=>{pending.delete(n);reject(new Error(`CDP timeout: ${method}`));},15000);pending.set(n,{resolve,reject,timer});socket.send(JSON.stringify({id:n,method,params}));});
    try {
        let version;
        for(let i=0;i<100;i++){try{version=await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json();break;}catch{if(browser.exitCode!==null)throw new Error(`Chrome terminó antes de exponer DevTools (${browser.exitCode}): ${stderr}`);await pause(150);}}
        assert.ok(version?.webSocketDebuggerUrl,`DevTools no respondió /json/version: ${stderr}`);
        let targets;
        for(let i=0;i<40;i++){targets=await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();if(targets.some(x=>x.type==='page'))break;await pause(100);}
        const target=targets.find(x=>x.type==='page'); assert.ok(target,'Chrome no creó target de página');
        socket=new WebSocket(target.webSocketDebuggerUrl);
        await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});
        socket.addEventListener('message',event=>{const msg=JSON.parse(event.data);if(msg.id){const p=pending.get(msg.id);if(p){pending.delete(msg.id);clearTimeout(p.timer);msg.error?p.reject(new Error(msg.error.message)):p.resolve(msg.result);}}if(msg.method==='Runtime.exceptionThrown')console.error('PAGE ERROR',msg.params.exceptionDetails.exception?.description||msg.params.exceptionDetails.text);});
        socket.addEventListener('close',event=>console.error(`Chrome DevTools websocket closed (${event.code}): ${event.reason}; ${stderr}`));
        socket.addEventListener('error',event=>console.error(`Chrome DevTools websocket error: ${event.message||'unknown'}; ${stderr}`));
        await command('Browser.getVersion'); await command('Page.getFrameTree');
        await command('Runtime.enable'); await command('Page.enable');
        console.log('PASS Chrome DevTools listo con perfil temporal');
        await command('Page.addScriptToEvaluateOnNewDocument',{source:`localStorage.setItem('saludclick_token','local-visual-token');localStorage.setItem('saludclick_user',JSON.stringify({id:9,nombre:'Farmacia',apellido:'Prueba',rol_id:3}));`});
        const evaluate=async expression=>(await command('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})).result.value;
        const waitFor=async expression=>{for(let i=0;i<160;i++){if(await evaluate(expression))return;await pause(100);}throw new Error(`No apareció la condición visual: ${expression}`);};
        const origin=`http://127.0.0.1:${server.address().port}`;
        await command('Page.navigate',{url:`${origin}/pages/farmacia-medicamentos.html`});
        await waitFor(`document.querySelectorAll('#farmaciaMedicamentos tr').length===2`);
        console.log('PASS Catálogo renderizado');
        const catalog=await evaluate(`({text:document.querySelector('#farmaciaMedicamentos').innerText,labels:[...document.querySelectorAll('#farmaciaMedicamentoForm label')].map(x=>x.innerText).join(' '),prices:document.body.innerText.match(/\\$\\s?\\d[\\d.,]*/g)||[]})`);
        assert.match(catalog.text,/Stock bajo/); assert.match(catalog.text,/No disponible/); assert.doesNotMatch(catalog.labels,/precio/i); assert.equal(catalog.prices.length,0);
        await command('Page.captureScreenshot',{format:'png'}).then(x=>fs.writeFileSync(path.join(__dirname,'farmacia-catalogo-visual.png'),Buffer.from(x.data,'base64')));
        await command('Runtime.evaluate',{expression:`document.querySelector('#farmaciaNuevoMedicamento').click()`});
        await waitFor(`document.querySelector('#farmaciaMedicamentoDialog').open`);
        console.log('PASS Formulario de alta visible');
        await evaluate(`(()=>{const f=document.querySelector('#farmaciaMedicamentoForm');f.elements.namedItem('nombre').value='Medicamento de prueba';f.elements.namedItem('descripcion').value='Fixture visual';f.elements.namedItem('presentacion').value='Caja';f.elements.namedItem('categoria_id').value='1';f.elements.namedItem('unidades_por_caja').value='12';f.elements.namedItem('cantidad_cajas').value='2';f.elements.namedItem('stock_minimo_cajas').value='1';f.requestSubmit()})()`);
        await waitFor(`document.querySelector('#farmaciaMedicamentoDialog').open===false && document.querySelectorAll('#farmaciaMedicamentos tr').length===3`);
        let created=(await db.query("SELECT * FROM medicamentos WHERE nombre='Medicamento de prueba'")).rows[0]; assert.equal(created.stock,24); assert.equal(created.unidades_por_caja,12); assert.equal(created.stock_minimo_cajas,1);
        console.log('PASS Alta guardada como cajas convertidas a unidades');
        await evaluate(`document.querySelector('#farmaciaMedicamentos tr:last-child button').click()`); await waitFor(`document.querySelector('#farmaciaMedicamentoDialog').open`);
        await evaluate(`(()=>{const f=document.querySelector('#farmaciaMedicamentoForm');f.elements.namedItem('cantidad_cajas').value='3';f.requestSubmit()})()`);
        await waitFor(`document.querySelector('#farmaciaMedicamentoDialog').open===false`);
        created=(await db.query("SELECT * FROM medicamentos WHERE nombre='Medicamento de prueba'")).rows[0]; assert.equal(created.stock,36,'Editar el número de cajas debe actualizar unidades totales');
        console.log('PASS Edición de cajas');
        await command('Page.navigate',{url:`${origin}/pages/farmacia.html`});
        console.log('PASS Navegación al Panel de Farmacia');
        await pause(2500);
        assert.match(await evaluate(`document.querySelector('#farmaciaDashboardOrdersStatus').innerText`),/Indicadores actualizados/);
        assert.equal(await evaluate(`document.querySelector('#farmaciaDashboardStock').closest('details').open`),true);
        await waitFor(`document.querySelector('#farmaciaDashboardStock')?.innerText.includes('Medicamento bajo') && document.querySelector('#farmaciaDashboardStock')?.innerText.includes('Medicamento agotado')`);
        const reports=await evaluate(`document.querySelector('#farmaciaDashboardStock').innerText`); assert.match(reports,/Stock bajo/); assert.match(reports,/No disponible/);
        assert.equal(await evaluate(`document.querySelectorAll('#farmaciaDashboardStock .farmacia-stock-alert').length`),2);
        assert.equal(await evaluate(`(document.querySelector('#farmaciaDashboardStock').innerText.match(/Medicamento bajo/g)||[]).length`),1);
        await evaluate(`document.querySelector('#farmaciaDashboardStock').scrollIntoView({block:'center'})`);
        console.log('PASS Alertas visibles en reportes');
        await command('Page.captureScreenshot',{format:'png'}).then(x=>fs.writeFileSync(path.join(__dirname,'farmacia-reportes-alertas-visual.png'),Buffer.from(x.data,'base64')));
        await db.exec("UPDATE medicamentos SET stock=20 WHERE id IN (1,2)");
        await evaluate(`document.querySelector('#refreshFarmacia').click()`);
        await waitFor(`document.querySelector('#farmaciaDashboardStock')?.innerText.includes('Sin medicamentos que requieran reabastecimiento')`);
        assert.equal(await evaluate(`document.querySelectorAll('#farmaciaDashboardStock .farmacia-stock-alert').length`),0);
        console.log('PASS El refresco retira las alertas al superar el mínimo');
        console.log('PASS Chrome visual: alta/edición por cajas, cero, alertas/reportes y precios ausentes; fixtures PostgreSQL efímeros migrados.');
    } finally {
        socket?.close();
        if(browser.pid&&browser.exitCode===null)await new Promise(resolve=>{const killer=spawn('taskkill',['/PID',String(browser.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});killer.once('error',resolve);killer.once('close',resolve);});
        const resolved=path.resolve(profile);if(resolved.startsWith(path.resolve(os.tmpdir())+path.sep)&&path.basename(resolved).startsWith('saludclick-farmacia-chrome-'))for(let i=0;i<30;i++){try{fs.rmSync(resolved,{recursive:true,force:true});break;}catch{await pause(150);}}
        server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await db.close();
    }
});
