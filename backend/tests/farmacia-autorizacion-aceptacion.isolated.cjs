require('./support/isolate-database.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');

test('Farmacia acepta solo PDF IPS auténtico y vigente, queda lista para preparar sin segunda aprobación clínica', async () => {
  const f = await require('./support/farmacia-postgres.cjs').preparar();
  await f.db.exec(await fs.readFile(path.resolve(__dirname,'../prisma/migrations/20261117180000_farmacia_inventario_propio/migration.sql'),'utf8'));
  const prev = { operation: process.env.FARMACIA_OPERACION_ENABLED, uploads: process.env.PRIVATE_UPLOADS_DIR };
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'saludclick-auth-'));
  process.env.PRIVATE_UPLOADS_DIR = dir;
  process.env.FARMACIA_OPERACION_ENABLED = 'true';
  try {
    await f.db.exec("UPDATE medicamentos SET estado='DISPONIBLE' WHERE id=1; UPDATE solicitudes SET solo_formula=true WHERE id IN (1,4);");
    const pdfDoc = await PDFDocument.create(); pdfDoc.addPage();
    const pdf = Buffer.from(await pdfDoc.save());
    const formulaName = `${randomUUID()}.pdf`;
    await fs.writeFile(path.join(dir, formulaName), pdf);
    const formula = await f.db.query(`INSERT INTO formulas_medicas(usuario_id,nombre_archivo,nombre_original,tipo_mime,ruta_archivo,tamano,estado)
      VALUES(2,$1,'formula-prueba.pdf','application/pdf',$2,$3,'APROBADA') RETURNING id`, [formulaName, formulaName, pdf.length]);
    await f.db.query(`INSERT INTO farmacia_formulas_autorizadas(solicitud_id,formula_id,autorizado_por,activa,permite_descarga)
      VALUES(1,$1,2,true,true)`, [formula.rows[0].id]);
    await f.repo.asignar(1, 1, 3);
    const expiry = new Date(Date.now() + 600000).toISOString();
    await f.db.query(`INSERT INTO dispensaciones_etapas(solicitud_id,ips_id,farmacia_id,vence_at,estado,autorizadas,saldo,plan,
      autorizacion_pdf,autorizacion_nombre,autorizacion_actor_id,autorizacion_fecha)
      VALUES(1,'ips-a',3,$1,'DOCUMENTADA','{}','{}','[]',$2,'autorizacion.pdf',4,now())`, [expiry,pdf]);

    const order = (await f.repo.detalle(3,1)).pedido;
    const rawAuth=(await f.db.query('SELECT farmacia_id,estado,autorizacion_actor_id,autorizacion_nombre,vence_at,octet_length(autorizacion_pdf) AS bytes FROM dispensaciones_etapas WHERE solicitud_id=1')).rows[0];
    assert.equal(rawAuth.farmacia_id,3);assert.equal(rawAuth.estado,'DOCUMENTADA');assert.equal(rawAuth.autorizacion_actor_id,4);assert.ok(rawAuth.bytes>0);
    assert.ok(new Date(rawAuth.vence_at)>new Date(),JSON.stringify(rawAuth));
    const rawPdf=(await f.db.query('SELECT autorizacion_pdf FROM dispensaciones_etapas WHERE solicitud_id=1')).rows[0].autorizacion_pdf;
    assert.equal(await require('../src/validators/vitalix-identidad.validator').validateContent(Buffer.from(rawPdf)),true);
    const accepted = await f.repo.aceptarAutorizacion(3,1,{version:order.version});
    assert.deepEqual(accepted,{solicitudId:1,estado:'AUTORIZADA'});
    const authorized=(await f.repo.detalle(3,1)).pedido;
    assert.equal(authorized.estado_dispensacion,'AUTORIZADA');
    assert.equal((await f.db.query('SELECT stock FROM medicamentos WHERE id=1')).rows[0].stock,10);
    const saved = await f.repo.guardarItemsFormula(3,1,{version:authorized.version,items:[{medicamentoId:1,cantidad:2}]});
    assert.deepEqual(saved,{solicitudId:1,estado:'ASIGNADA'});
    const updated = (await f.repo.detalle(3,1)).pedido;
    assert.equal(updated.estado_dispensacion,'ASIGNADA');
    assert.deepEqual(updated.saldo_etapa,{1:2});
    const authorizationStage=(await f.db.query('SELECT estado,autorizacion_actor_id,autorizadas,saldo,plan FROM dispensaciones_etapas WHERE solicitud_id=1')).rows[0];
    assert.deepEqual(authorizationStage,{estado:'ASIGNADA',autorizacion_actor_id:4,autorizadas:{1:2},saldo:{1:2},plan:[{1:2}]});
    const stock = (await f.db.query('SELECT stock FROM medicamentos WHERE id=1')).rows[0];
    assert.deepEqual(stock,{stock:10});

    await f.repo.asignar(1,4,3);
    await f.db.query(`INSERT INTO farmacia_formulas_autorizadas(solicitud_id,formula_id,autorizado_por,activa,permite_descarga)
      VALUES(4,$1,2,true,true)`, [formula.rows[0].id]);
    await f.db.query(`INSERT INTO dispensaciones_etapas(solicitud_id,ips_id,farmacia_id,vence_at,estado,autorizadas,saldo,plan,
      autorizacion_pdf,autorizacion_nombre,autorizacion_actor_id,autorizacion_fecha)
      VALUES(4,'ips-a',3,$1,'DOCUMENTADA','{}','{}','[]',$2,'autorizacion-vigente.pdf',4,now())`, [expiry,pdf]);
    const overPrescribed = (await f.repo.detalle(3,4)).pedido;
    await assert.rejects(f.repo.guardarItemsFormula(3,4,{version:overPrescribed.version,items:[{medicamentoId:1,cantidad:2}]}), { codigo:'CANTIDADES_NO_AUTORIZADAS' });
    assert.equal((await f.db.query("SELECT estado FROM dispensaciones_etapas WHERE solicitud_id=4")).rows[0].estado,'DOCUMENTADA');

    await f.db.exec("INSERT INTO solicitudes(id,usuario_id,estado,solo_formula) VALUES(5,2,'APROBADA',true); INSERT INTO detalle_solicitud(solicitud_id,medicamento_id,cantidad,precio,subtotal) VALUES(5,1,1,10,10)");
    await f.repo.asignar(1,5,3);
    await f.db.query(`INSERT INTO farmacia_formulas_autorizadas(solicitud_id,formula_id,autorizado_por,activa,permite_descarga)
      VALUES(5,$1,2,true,true)`, [formula.rows[0].id]);
    await f.db.query(`INSERT INTO dispensaciones_etapas(solicitud_id,ips_id,farmacia_id,vence_at,estado,autorizadas,saldo,plan,
      autorizacion_pdf,autorizacion_nombre,autorizacion_actor_id,autorizacion_fecha)
      VALUES(5,'ips-a',3,$1,'DOCUMENTADA','{}','{}','[]',$2,'autorizacion-invalida.pdf',4,now())`, [expiry,Buffer.from('not a PDF')]);
    const invalid = (await f.repo.detalle(3,5)).pedido;
    await assert.rejects(f.repo.guardarItemsFormula(3,5,{version:invalid.version,items:[{medicamentoId:1,cantidad:1}]}), { codigo:'AUTORIZACION_NO_VIGENTE' });
    assert.equal((await f.db.query("SELECT estado FROM dispensaciones_etapas WHERE solicitud_id=5")).rows[0].estado,'DOCUMENTADA');
  } finally {
    await f.db.close(); await fs.rm(dir,{recursive:true,force:true});
    for (const [key,value] of [['FARMACIA_OPERACION_ENABLED',prev.operation],['PRIVATE_UPLOADS_DIR',prev.uploads]])
      if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
});
