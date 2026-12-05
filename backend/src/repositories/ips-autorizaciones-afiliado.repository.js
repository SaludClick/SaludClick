const { createHash, randomUUID } = require('node:crypto');
const { clave } = require('../services/farmacia-identidad.rules');
const { fail } = require('../validators/administrative.validator');
const identityHash = (type, document) => createHash('sha256').update(clave(type,document) ?? '').digest('hex');

const rutas = `FROM farmacia_rutas_eps r
    JOIN eps_entidades e ON e.id=r.eps_id AND e.activa
    JOIN usuarios f ON f.id=r.farmacia_id AND f.rol_id=3 AND f.estado='ACTIVO'
    JOIN usuarios a ON a.id=r.autorizado_por AND a.rol_id=1 AND a.estado='ACTIVO'
    JOIN eps_farmacias ef ON ef.eps_id=r.eps_id AND ef.farmacia_id=f.id AND ef.activa
    JOIN ips_eps ie ON ie.eps_id=r.eps_id AND ie.activa
    JOIN ips_entidades i ON i.id=ie.ips_id AND i.activa
    WHERE r.activa AND (SELECT count(*) FROM eps_farmacias WHERE farmacia_id=f.id AND activa)=1`;

async function lock(db, eps, affiliate) {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
        [JSON.stringify(['ips-autorizacion', eps, affiliate])]);
}

async function afiliados(db, ipsId, document) {
    const { rows } = await db.query(`SELECT r.eps_id,r.farmacia_id ${rutas} AND i.id=$1`, [ipsId]);
    if (!rows.length) return [];
    const { afiliados: original } = await require('./afiliados-origen.repository').leer();
    return original.filter(a => a.documento === document && clave(a.tipo_documento,a.documento) &&
        a.estado?.trim().toLowerCase() === 'activo' && rows.some(r => r.eps_id === a.eps_id))
        .map(a => ({id:a.id,nombre:a.nombres,apellido:a.apellidos,cedula:a.documento,tipo_documento:a.tipo_documento}));
}

async function emitir(db, actor, ips, affiliate, key, data, hash) {
    const { afiliados: original } = await require('./afiliados-origen.repository').leer();
    const [person] = original.filter(a => a.id === affiliate && a.estado?.trim().toLowerCase() === 'activo' &&
        clave(a.tipo_documento,a.documento));
    if (!person || !await require('./afiliados-origen.repository').cuentaAutorizada(person.eps_id,affiliate,person.documento,person.tipo_documento))
        fail('Afiliado activo no disponible.',404);
    await lock(db,person.eps_id,affiliate);
    const { rows: routes } = await db.query(`SELECT r.farmacia_id ${rutas}
        AND i.id=$1 AND r.eps_id=$2 FOR SHARE OF r,e,f,a,ef,ie,i`,[ips,person.eps_id]);
    if (routes.length !== 1) fail('El afiliado no tiene una farmacia autorizada en tu convenio.',403);
    const farmacia = routes[0].farmacia_id;
    const { rows: [previous] } = await db.query(`SELECT id,huella,ips_id,farmacia_id FROM ips_autorizaciones_afiliado
        WHERE actor_id=$1 AND clave=$2`,[actor,key]);
    if (previous) {
        if (previous.huella !== hash || previous.ips_id !== ips || previous.farmacia_id !== farmacia)
            fail('La clave ya se usó con otra operación.',409);
        return {autorizacion_id:previous.id,estado:'DOCUMENTADA'};
    }
    const { rows: [existing] } = await db.query(`SELECT 1 FROM afiliado_cuentas_origen a
        JOIN usuarios patient ON patient.id=a.usuario_id AND patient.rol_id=2
        JOIN solicitudes s ON s.usuario_id=a.usuario_id AND s.solo_formula AND s.estado IN ('PENDIENTE','APROBADA')
        LEFT JOIN dispensaciones_etapas d ON d.solicitud_id=s.id
        WHERE a.eps_id=$1 AND a.afiliado_id=$2 AND a.verificado_at IS NOT NULL AND (
            (d.estado IN ('DOCUMENTADA','AUTORIZADA') AND d.vence_at>clock_timestamp()) OR
            (d.solicitud_id IS NULL AND patient.estado='ACTIVO' AND EXISTS (
                SELECT 1 FROM farmacia_formulas_autorizadas g JOIN formulas_medicas fm ON fm.id=g.formula_id
                WHERE g.solicitud_id=s.id AND g.activa AND g.autorizado_por=s.usuario_id
                  AND fm.usuario_id=s.usuario_id AND fm.estado<>'ELIMINADA'))
        ) LIMIT 1`,[person.eps_id,affiliate]);
    if (existing) fail('El afiliado ya tiene un trámite vigente. Consulta sus solicitudes.',409);
    await db.query(`UPDATE ips_autorizaciones_afiliado SET cerrada_at=clock_timestamp()
        WHERE eps_id=$1 AND afiliado_id=$2 AND cerrada_at IS NULL AND vence_at<=clock_timestamp()`,[person.eps_id,affiliate]);
    const { rows: [saved] } = await db.query(`INSERT INTO ips_autorizaciones_afiliado
        (id,eps_id,afiliado_id,ips_id,farmacia_id,actor_id,clave,huella,nombre,pdf,vence_at,identidad_hash)
        SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz,$12
        WHERE $11::timestamptz>clock_timestamp()
        ON CONFLICT DO NOTHING RETURNING id`,[randomUUID(),person.eps_id,affiliate,ips,farmacia,actor,key,hash,data.nombre,data.pdf,data.vence_at,
        identityHash(person.tipo_documento,person.documento)]);
    if (!saved) fail('Ya existe una autorización pendiente o la vigencia terminó.',409);
    const { habilitadas } = require('../config/farmacia-notificaciones');
    const { registrarEvento } = require('./farmacia-notificacion-eventos.repository');
    const notified = habilitadas() && await registrarEvento(db,farmacia,'SOLICITUD_ESTADO','Autorización IPS recibida',
        'Consulta las autorizaciones pendientes en Solicitudes.',`ips-autorizacion:${saved.id}`);
    return {autorizacion_id:saved.id,estado:'DOCUMENTADA',destinatarios:notified?[farmacia]:[]};
}

async function bloquearPaciente(db, usuario) {
    const { rows: [link] } = await db.query(`SELECT a.eps_id,a.afiliado_id,u.tipo_documento,u.cedula
        FROM afiliado_cuentas_origen a JOIN usuarios u ON u.id=a.usuario_id
        WHERE a.usuario_id=$1 AND a.verificado_at IS NOT NULL FOR SHARE OF a`,[usuario]);
    if (link) await lock(db,link.eps_id,link.afiliado_id);
    return link;
}

async function asociar(db, link, solicitud) {
    if (!link) return;
    const { rows: [pending] } = await db.query(`SELECT id,ips_id,farmacia_id,identidad_hash FROM ips_autorizaciones_afiliado
        WHERE eps_id=$1 AND afiliado_id=$2 AND cerrada_at IS NULL AND vence_at>clock_timestamp() FOR UPDATE`,
    [link.eps_id,link.afiliado_id]);
    if (!pending || pending.identidad_hash !== identityHash(link.tipo_documento,link.cedula)) return;
    const { rows } = await db.query(`SELECT r.farmacia_id ${rutas}
        AND i.id=$1 AND r.eps_id=$2 AND r.farmacia_id=$3 FOR SHARE OF r,e,f,a,ef,ie,i`,
    [pending.ips_id,link.eps_id,pending.farmacia_id]);
    if (rows.length !== 1) return;
    const { rows: inserted } = await db.query(`INSERT INTO dispensaciones_etapas
        (solicitud_id,ips_id,farmacia_id,vence_at,estado,autorizadas,saldo,plan,
         autorizacion_pdf,autorizacion_nombre,autorizacion_actor_id,autorizacion_fecha)
        SELECT $1,p.ips_id,p.farmacia_id,p.vence_at,'DOCUMENTADA','{}','{}','[]',p.pdf,p.nombre,p.actor_id,p.fecha
        FROM ips_autorizaciones_afiliado p JOIN farmacia_asignaciones f ON f.solicitud_id=$1
         AND f.farmacia_id=p.farmacia_id AND f.activa
        WHERE p.id=$2 AND p.vence_at>clock_timestamp() RETURNING solicitud_id`,[solicitud,pending.id]);
    if (inserted.length) await db.query(`UPDATE ips_autorizaciones_afiliado SET solicitud_id=$1,cerrada_at=clock_timestamp(),pdf=NULL
        WHERE id=$2`,[solicitud,pending.id]);
}

async function exigirSinPendiente(db, usuario) {
    const link=await bloquearPaciente(db,usuario);
    if (!link) return;
    const { rows }=await db.query(`SELECT id FROM ips_autorizaciones_afiliado
        WHERE eps_id=$1 AND afiliado_id=$2 AND cerrada_at IS NULL AND vence_at>clock_timestamp()`,
    [link.eps_id,link.afiliado_id]);
    if (rows.length) fail('El afiliado ya tiene una autorización pendiente de fórmula.',409);
}

async function pendientes(db, scope, pdfId, before) {
    const field = scope.ips ? 'p.ips_id' : 'p.farmacia_id';
    const { rows } = await db.query(`SELECT p.id,p.nombre,p.fecha,p.vence_at,${pdfId?'p.pdf AS contenido,':''}
        p.eps_id,p.afiliado_id,p.identidad_hash,concat_ws(' ',f.nombre,f.apellido) farmacia,
        concat_ws(' ',a.nombre,a.apellido) responsable
        FROM ips_autorizaciones_afiliado p JOIN usuarios f ON f.id=p.farmacia_id JOIN usuarios a ON a.id=p.actor_id
        WHERE ${field}=$1 AND p.cerrada_at IS NULL AND p.vence_at>clock_timestamp()
        AND ($2::uuid IS NULL OR p.id=$2)
        AND ($3::uuid IS NULL OR (p.fecha,p.id)<(SELECT fecha,id FROM ips_autorizaciones_afiliado WHERE id=$3))
        AND EXISTS (SELECT 1 ${rutas} AND i.id=p.ips_id AND r.eps_id=p.eps_id AND r.farmacia_id=p.farmacia_id)
        ORDER BY p.fecha DESC,p.id DESC LIMIT 51`,[scope.ips ?? scope.farmacia,pdfId??null,before??null]);
    if (!rows.length) return {filas:[],siguiente:null};
    const origin = require('./afiliados-origen.repository');
    const { afiliados: original } = await origin.leer();
    const filas=rows.slice(0,50).flatMap(({eps_id,afiliado_id,identidad_hash,...row})=>{
        const a=original.find(x=>x.id===afiliado_id&&x.eps_id===eps_id&&x.estado?.trim().toLowerCase()==='activo');
        return a&&identidad_hash===identityHash(a.tipo_documento,a.documento)?[{...row,paciente:[a.nombres,a.apellidos].filter(Boolean).join(' '),
            cedula:a.documento,tipo_documento:a.tipo_documento}]:[];
    });
    return {filas,siguiente:rows.length>50?rows[49].id:null};
}

module.exports = { afiliados, emitir, pendientes, bloquearPaciente, asociar, exigirSinPendiente };
