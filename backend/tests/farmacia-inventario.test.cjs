require('./support/isolate-database.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ExcelJS = require('exceljs');
const { preparar } = require('./support/farmacia-postgres.cjs');
const { createInventoryRepository } = require('../src/repositories/farmacia-inventario.repository');
const { createInventoryService } = require('../src/services/farmacia-inventario.service');

test('Inventario de Farmacia: catálogo completo, despacho, entrega, solicitudes y Excel conciliados', async t => {
    const { db, pool, origen } = await preparar();
    t.after(() => db.close());
    for (const [key, value] of Object.entries({
        FARMACIA_OPERACION_ENABLED: 'true', FARMACIA_INVENTARIO_PROPIO_ENABLED: 'true', DISPENSACION_ETAPAS_ENABLED: 'true'
    })) {
        const anterior = process.env[key];
        process.env[key] = value;
        t.after(() => { if (anterior === undefined) delete process.env[key]; else process.env[key] = anterior; });
    }
    for (const dir of ['20261117180000_farmacia_inventario_propio', '20261118230000_medicamento_stock_minimo', '20261124010000_stock_dispensacion']) {
        await db.exec(fs.readFileSync(path.join(__dirname, '../prisma/migrations', dir, 'migration.sql'), 'utf8'));
    }
    await db.exec(`
        UPDATE medicamentos SET estado='DISPONIBLE', stock_minimo=3 WHERE id IN (1,2);
        INSERT INTO medicamentos(id,nombre,descripcion,presentacion,categoria_id,precio,stock,stock_minimo,estado)
            VALUES (3,'Medicamento C','Sin solicitudes','Caja',1,10,0,3,'AGOTADO'),
                   (4,'Medicamento D','Sin solicitudes','Caja',1,10,2,2,'INACTIVO');
        INSERT INTO farmacia_existencias(farmacia_id,medicamento_id,cantidad,reservado) VALUES (3,1,8,5),(3,2,0,0),(4,1,90,0);
        INSERT INTO farmacia_asignaciones(solicitud_id,farmacia_id,asignado_por) VALUES (1,3,1),(3,3,1),(4,3,1),(2,4,1);
        UPDATE solicitudes SET estado='ENTREGADA' WHERE id=1;
        INSERT INTO detalle_solicitud(solicitud_id,medicamento_id,cantidad,precio,subtotal) VALUES(1,1,2,10,20);
        INSERT INTO farmacia_stock_eventos(farmacia_id,medicamento_id,solicitud_id,actor_id,tipo,cantidad,clave,huella,referencia)
            VALUES (3,1,1,3,'ENTREGA',5,gen_random_uuid(),repeat('a',64),'Entrega de prueba');
        INSERT INTO farmacia_solicitud_eventos(solicitud_id,farmacia_id,actor_id,estado_anterior,estado,clave,huella,recepcion,cantidades)
            VALUES (1,3,3,'LISTA','ENTREGADA',gen_random_uuid(),repeat('a',64),'Recepción verificada','[{"medicamentoId":1,"cantidad":3},{"medicamentoId":1,"cantidad":2}]');
        INSERT INTO dispensaciones_etapas(solicitud_id,ips_id,farmacia_id,vence_at,estado,autorizadas,saldo,plan,preparadas)
            VALUES (3,'ips-a',3,now()+interval '1 day','ENTREGADA','{"2":1}','{"2":0}','[{"2":1}]','{}'),
                   (4,'ips-a',3,now()+interval '1 day','EN_REPARTO','{"1":1}','{"1":1}','[{"1":1}]','{"1":1}');
        INSERT INTO dispensacion_eventos(solicitud_id,clave,actor_id,accion,entrada,resultado,fecha)
            VALUES (3,gen_random_uuid(),3,'ASIGNAR_VISITA','{}','{"farmacia_id":3,"preparadas":{"2":1},"visita_id":"ad35c805-e5b8-430c-a44d-f4b28c201393"}',now()-interval '2 minutes'),
                   (3,gen_random_uuid(),3,'ASIGNAR_VISITA','{}','{"farmacia_id":3,"preparadas":{"2":1},"visita_id":"ad35c805-e5b8-430c-a44d-f4b28c201393"}',now()-interval '2 minutes'),
                   (3,gen_random_uuid(),3,'RESULTADO_VISITA','{"visita_id":"ad35c805-e5b8-430c-a44d-f4b28c201393"}','{"estado":"ENTREGADA","entrega":{"medicamentos":[{"nombre":"Medicamento B","cantidad":1}]}}',now()-interval '1 minute'),
                   (4,gen_random_uuid(),3,'ASIGNAR_VISITA','{}','{"farmacia_id":3,"preparadas":{"1":1}}',now());
    `);
    const service = createInventoryService(createInventoryRepository(pool, origen));
    const view = await service.listar(3, { disponibilidad: 'bajos' });
    assert.equal(view.medicamentos.length, 1);
    assert.deepEqual(Object.values(view.resumen), [3, 21, 1, 1, 2, 6, 3, 0, 0, 0, 1, 2, 0]);
    assert.deepEqual(view.medicamentos.map(m => [m.id,m.stock]), [[4,2]]);
    const disponibles = await service.listar(3, { disponibilidad: 'disponibles' });
    assert.equal(disponibles.medicamentos.length, 3);
    assert.equal(disponibles.medicamentos.find(m => m.id === 1).entregados, 5);
    const buffer = await service.exportar(3, { version: view.version });
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(buffer);
    assert.deepEqual(book.worksheets.map(ws => ws.name), ['Resumen', 'Medicamentos', 'Solicitudes']);
    for (const ws of book.worksheets) assert.ok(ws.autoFilter);
    const resumen = book.getWorksheet('Resumen');
    assert.equal(resumen.getCell('B2').value, 'Farma Uno');
    assert.deepEqual(resumen.getColumn('B').values.slice(5), Object.values(view.resumen));
    const meds = book.getWorksheet('Medicamentos');
    assert.equal(meds.rowCount, 6);
    assert.equal(meds.getCell('E4').value, 0);
    assert.equal(meds.getCell('E5').value, 2);
    assert.equal(meds.getCell('G6').value, 2);
    assert.equal(meds.getCell('H6').value, 6);
    const pedidos = book.getWorksheet('Solicitudes');
    const rows = pedidos.getRows(2,3);
    assert.deepEqual(rows.map(row => row.getCell(1).value).sort(), [1,3,4]);
    assert.equal(rows.find(row => row.getCell(1).value === 1).getCell(5).value, 5);
    assert.ok(rows.find(row => row.getCell(1).value === 3).getCell(7).value instanceof Date);
    await db.query('UPDATE medicamentos SET stock=11 WHERE id=1');
    await assert.rejects(service.exportar(3, { version: view.version }), { status: 409 });

    await db.exec(`
        DELETE FROM farmacia_existencias WHERE farmacia_id=4;
        INSERT INTO dispensaciones_etapas(solicitud_id,ips_id,farmacia_id,vence_at,estado,autorizadas,saldo,plan)
            VALUES (2,'ips-b',4,now()+interval '1 day','ASIGNADA','{"1":2}','{"1":2}','[{"1":2}]');
        INSERT INTO dispensacion_eventos(solicitud_id,clave,actor_id,accion,entrada,resultado)
            VALUES (2,gen_random_uuid(),4,'PREPARAR','{}','{"farmacia_id":4,"preparadas":{"1":2}}');
    `);
    const operativo = await service.listar(4, {});
    assert.equal(operativo.alcance.titularidadVerificada, false);
    assert.deepEqual(operativo.medicamentos.map(m => [m.id,m.stock]), [[1,11],[2,9],[3,0],[4,2]]);
    assert.equal(operativo.resumen.unidadesDisponibles, 22);
    await book.xlsx.load(await service.exportar(4, { version: operativo.version }));
    assert.equal(book.getWorksheet('Medicamentos').getCell('E2').value, 11);
});
