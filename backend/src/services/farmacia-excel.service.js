const ExcelJS=require('exceljs');
const validator=require('../validators/farmacia-existencias.validator');
const {presentar}=require('./farmacia-existencias.service');
const {fallo}=require('../config/farmacia-operacion');
function safe(value){return String(value??'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'').slice(0,32767);}
async function generar(rows,now=new Date(),filters={},scope={tipo:'CATALOGO_GLOBAL'}) {
    const book=new ExcelJS.Workbook();book.creator='SaludClick';book.created=now;
    const propio=scope.tipo==='FARMACIA_PROPIA';
    const sheet=book.addWorksheet('Inventario',{views:[{state:'frozen',ySplit:1}]});
    sheet.columns=[['Código',18],['Medicamento',38],['Descripción',60],['Presentación',32],['Cantidad',16],['Estado',24],['Generado',28]].map(([header,width])=>({header,width}));
    if(propio)sheet.columns=[...sheet.columns.map(c=>({header:c.header,width:c.width})),{header:'Unidades entregadas',width:22},{header:'Reservadas',width:18},{header:'Existencias físicas',width:22},{header:'Stock mínimo',width:20},{header:'Estado de existencias',width:24}];
    const counts={total:rows.length,unidades:0,disponibles:0,agotados:0,bajos:0};
    const reabastecimiento=[];
    for(const raw of rows){
        const med=presentar(raw);
        sheet.addRow([safe(med.codigo_fuente||med.id),safe(med.nombre),safe(med.descripcion),safe(med.presentacion),med.stock,
            safe(med.disponibilidad),now,...(propio?[med.entregados,med.reservado,med.fisico,med.stock_minimo,safe(med.estadoInventario)]:[])]);
        if(med.stock>0)counts.unidades+=med.stock;
        if(med.estadoInventario==='Disponible')counts.disponibles++;
        if(med.disponibilidad==='AGOTADO')counts.agotados++;
        if(med.stockBajo)counts.bajos++;
        if(propio&&med.estado!=='INACTIVO'&&(med.stock===0||med.stockBajo))reabastecimiento.push(med);
    }
    sheet.autoFilter={from:'A1',to:`${propio?'L':'G'}${Math.max(1,sheet.rowCount)}`};
    sheet.getColumn(5).numFmt='#,##0';sheet.getColumn(7).numFmt='yyyy-mm-dd hh:mm';
    const summary=book.addWorksheet('Resumen',{views:[{state:'frozen',ySplit:1}]});
    summary.columns=[{header:'SaludClick · Resumen de inventario',width:53},{header:'Valor',width:38}];
    const summaryRows=[
        ['Alcance',propio?`Existencias propias de Farmacia #${scope.farmaciaId}`:'Catálogo global autorizado para consulta'],
        ['Titularidad de farmacia',propio?'Acreditada mediante ingresos autorizados':'No acreditada; no es inventario propio'],
        ['Resultados','Todos los resultados de los filtros aplicados'],
        ['Total de medicamentos registrados',counts.total],['Total de unidades disponibles',counts.unidades],
        ['Medicamentos disponibles',counts.disponibles],
        ['Medicamentos agotados',counts.agotados],['Medicamentos con stock bajo',counts.bajos],['Fecha y hora de generación',now]
    ];
    for(const row of summaryRows)summary.addRow(row);
    if(propio){
        for(const col of [8,9,10,11])sheet.getColumn(col).numFmt='#,##0';
        summary.addRow(['Unidades entregadas históricas',rows.reduce((n,r)=>n+r.entregados,0)]);
        summary.addRow(['Unidades reservadas',rows.reduce((n,r)=>n+r.reservado,0)]);
        const reorder=book.addWorksheet('Reabastecimiento',{views:[{state:'frozen',ySplit:1}]});
        reorder.columns=[{header:'Medicamento',width:38},{header:'Estado',width:22},{header:'Cantidad',width:18},{header:'Stock mínimo',width:18}];
        for(const med of reabastecimiento)reorder.addRow([safe(med.nombre),safe(med.estadoInventario),med.stock,med.stock_minimo]);
    }
    summary.addRow(['Filtros aplicados',safe(JSON.stringify({buscar:filters.buscar||'',disponibilidad:filters.disponibilidad||'todas',formula:filters.formula||'todas'}))]);
    summary.addRow(['Zona horaria de generación','UTC']);
    for(const ws of [sheet,summary,...(propio?[book.getWorksheet('Reabastecimiento')]:[])]){
        ws.getRow(1).font={bold:true,color:{argb:'FFFFFFFF'},size:12};
        ws.getRow(1).fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF145C45'}};
        ws.getRow(1).height=28;ws.headerFooter.oddHeader='SaludClick';
        ws.eachRow((row,n)=>{if(n>1){row.alignment={vertical:'top',wrapText:true};if(n%2===0)row.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFEFF7F3'}};}});
    }
    summary.getCell(`B${summaryRows.length+1}`).numFmt='yyyy-mm-dd hh:mm';
    return Buffer.from(await book.xlsx.writeBuffer());
}
async function exportar(query,repo=require('../repositories/farmacia-existencias.repository')) {
    const options=validator.listado(query);const rows=await repo.exportar(options);
    if(rows.length>50000)throw fallo(413,'REPORTE_DEMASIADO_GRANDE','Reduce los filtros: el reporte admite hasta 50.000 registros.');
    return generar(rows,new Date(),options);
}
module.exports={safe,generar,exportar};

async function generarInventario(snapshot, indicadores, estadoSolicitud, now = new Date()) {
    const book = new ExcelJS.Workbook();
    book.creator = 'SaludClick';
    book.created = now;
    function hoja(nombre, columnas) {
        const ws = book.addWorksheet(nombre, { views: [{ state: 'frozen', ySplit: 1 }] });
        ws.columns = columnas.map(([header, width]) => ({ header, width }));
        ws.headerFooter.oddHeader = 'SaludClick';
        return ws;
    }
    function formato(ws, totales) {
        ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: ws.rowCount, column: ws.columns.length } };
        if (totales) ws.addRow(totales);
        ws.eachRow((row, n) => {
            row.alignment = { vertical: 'middle', wrapText: true };
            if (n === 1 || (totales && n === ws.rowCount)) {
                row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
                row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF145C45' } };
                row.height = 32;
            } else if (n % 2 === 0) {
                row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF7F3' } };
            }
        });
    }

    const resumen = hoja('Resumen', [['Indicador', 53], ['Valor', 44]]);
    resumen.addRows([['Farmacia', safe(snapshot.farmacia)], ['Fecha y hora de generación (UTC)', now],
        ['Alcance de existencias', snapshot.alcance.descripcion],
        ...Object.entries(indicadores).map(([key, label]) => [label, snapshot.resumen[key] ?? 'No disponible'])]);
    resumen.getCell('B3').numFmt = 'yyyy-mm-dd hh:mm:ss';
    formato(resumen);

    const medicamentos = hoja('Medicamentos', [['Código', 22], ['Medicamento', 44], ['Categoría', 27],
        ['Presentación', 32], ['Stock disponible', 19], ['Stock mínimo', 16], ['Unidades enviadas', 20],
        ['Unidades entregadas', 21], ['Estado de disponibilidad', 30]]);
    for (const m of snapshot.medicamentos) {
        medicamentos.addRow([safe(m.codigo_fuente || m.id), safe(m.nombre), safe(m.categoria), safe(m.presentacion),
            m.stock, m.stock_minimo, m.enviados, m.entregados, m.estadoInventario]);
    }
    for (const col of [5, 6, 7, 8]) medicamentos.getColumn(col).numFmt = '#,##0';
    formato(medicamentos, ['Totales', null, null, null, snapshot.resumen.unidadesDisponibles,
        null, snapshot.resumen.unidadesEnviadas, snapshot.resumen.unidadesEntregadas]);

    const solicitudes = hoja('Solicitudes', [['Número de solicitud', 24], ['Fecha de recepción (UTC)', 28],
        ['Código', 22], ['Medicamento', 44], ['Cantidad solicitada', 23], ['Estado', 23], ['Fecha de entrega (UTC)', 28]]);
    let cantidad = 0;
    for (const p of snapshot.pedidos ?? []) {
        for (const item of p.items.length ? p.items : [{}]) {
            cantidad += item.cantidad ?? 0;
            solicitudes.addRow([p.id, p.recepcion, safe(item.codigo_fuente || item.id), safe(item.nombre), item.cantidad,
                estadoSolicitud[p.estado] ?? 'Sin estado registrado', p.entrega]);
        }
    }
    solicitudes.getColumn(2).numFmt = solicitudes.getColumn(7).numFmt = 'yyyy-mm-dd hh:mm:ss';
    solicitudes.getColumn(5).numFmt = '#,##0';
    formato(solicitudes, [snapshot.pedidos ? `Total solicitudes: ${snapshot.pedidos.length}` : 'No disponible',
        null, null, null, snapshot.pedidos ? cantidad : null]);
    return Buffer.from(await book.xlsx.writeBuffer());
}
module.exports.generarInventario = generarInventario;
