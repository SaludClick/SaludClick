const { createHash, randomUUID } = require("node:crypto");
const jwt = require("jsonwebtoken");
const { createCourierProfile } = require("./domiciliario-perfil.service");
const { fail, id, text } = require("../validators/administrative.validator");
const { moverStock, verificarSinMovimientosHistoricos } = require("../repositories/dispensacion-stock.repository");
const autorizacionesAfiliado = require("../repositories/ips-autorizaciones-afiliado.repository");

const acciones = new Set(["ENVIAR_AUTORIZACION", "AUTORIZAR", "CORREGIR", "RECHAZAR", "CANCELAR", "ASIGNAR", "PREPARAR",
    "ASIGNAR_VISITA", "REPROGRAMAR_VISITA", "INICIAR_VISITA", "AUTORIZAR_RECEPTOR",
    "FIRMAR", "RESULTADO_VISITA", "CONCILIAR_VISITA", "DISPENSAR"]);
const fallosVisita = new Set(["AUSENCIA", "RECHAZO", "DIRECCION_INCORRECTA", "DEVOLUCION"]);
const terminales = new Set(["ENTREGADA", "CANCELADA", "RECHAZADA"]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const version = "BORRADOR-0.1";
const captureAudience = "saludclick:delivery-capture";
const confirmacionesVisita = "(SELECT count(*) FROM dispensacion_constancias c WHERE c.visita_id=d.visita_activa)=2";
const stageColumns="solicitud_id,ips_id,farmacia_id,vence_at,estado,autorizadas,saldo,plan,etapa_indice,saldo_etapa,preparadas,domiciliario_id,visita_activa,visita_iniciada,autorizacion_actor_id";
const joinedStageColumns=stageColumns.split(",").map(column=>"d."+column).join(",");
const textos = {
    TRATAMIENTO: "Autorizo el uso de mis datos de identificación y contacto para coordinar y documentar esta visita de prueba.",
    RECEPCION: "Confirmo haber recibido los medicamentos y cantidades que figuran en esta constancia de prueba."
};

function campos(input, allowed) {
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        Object.keys(input).some(key => !allowed.includes(key))) fail("Campos no permitidos.");
}

function cantidades(input) {
    campos(input, Object.keys(input || {}));
    const entries = Object.entries(input);
    if (!entries.length || entries.length > 100 ||
        entries.some(([key, n]) => !/^[1-9]\d{0,9}$/.test(key) || Number(key) > 2147483647 ||
            !Number.isSafeInteger(n) || n < 1 || n > 100000)) fail("Cantidades inválidas.");
    return Object.fromEntries(entries);
}

function leerArchivo(nombreArchivo,encoded,extension,mensaje) {
    const nombre=text(nombreArchivo,"Nombre del archivo",120);
    if(!extension.test(nombre)||/[\p{C}/\\]/u.test(nombre)||typeof encoded!=="string"||
        encoded.length>6990508||encoded.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))
        fail(mensaje);
    const pdf=Buffer.from(encoded,"base64");
    if(pdf.length>5242880)fail(mensaje);
    return {nombre,sha256:createHash("sha256").update(pdf).digest("hex"),pdf};
}

function leerPdf(nombre,contenido) {
    return leerArchivo(nombre,contenido,/\.pdf$/i,"Adjunta un PDF de hasta 5 MB.");
}

function tipoComprobante(nombre) {
    if (/\.jpe?g$/i.test(nombre)) return "image/jpeg";
    if (/\.png$/i.test(nombre)) return "image/png";
    return "application/pdf";
}

async function validarArchivoComprobante(nombre, contenido) {
    const tipo = tipoComprobante(nombre);
    if (tipo === "application/pdf") return require("../validators/vitalix-identidad.validator").validateContent(contenido);
    try {
        const image = require("sharp")(contenido, { limitInputPixels: 64_000_000, failOn: "warning" });
        const metadata = await image.metadata();
        if (`image/${metadata.format}` !== tipo) return false;
        await image.resize(1, 1).raw().toBuffer();
        return true;
    } catch {
        return false;
    }
}

function normalizar(accion, input) {
    if (!acciones.has(accion)) fail("Acción no permitida.");
    switch (accion) {
        case "ENVIAR_AUTORIZACION": {
            campos(input, ["nombre","contenido","vence_at","paciente_id"]);
            const vence=new Date(input.vence_at);
            if(typeof input.vence_at!=="string"||!input.vence_at.endsWith("Z")||!Number.isFinite(vence.getTime()))fail("Vigencia inválida.");
            return {...leerPdf(input.nombre,input.contenido),vence_at:vence.toISOString(),
                ...(input.paciente_id!==undefined && {paciente_id:id(input.paciente_id)})};
        }
        case "AUTORIZAR":
        case "CORREGIR": {
            campos(input, ["cantidades", "vence_at", "etapas"]);
            const expires = typeof input.vence_at === "string" ? new Date(input.vence_at) : null;
            if (!expires || !input.vence_at.endsWith("Z") || !Number.isFinite(expires.getTime())) fail("Vigencia inválida.");
            const total = cantidades(input.cantidades);
            if (input.etapas !== undefined && (!Array.isArray(input.etapas) || !input.etapas.length || input.etapas.length > 30)) {
                fail("Plan de etapas inválido.");
            }
            const etapas = input.etapas === undefined ? [total] : input.etapas.map(cantidades);
            const acumuladas = {};
            for (const etapa of etapas) for (const [key, n] of Object.entries(etapa)) acumuladas[key] = (acumuladas[key] || 0) + n;
            if (Object.keys(acumuladas).length !== Object.keys(total).length ||
                Object.entries(total).some(([key, n]) => acumuladas[key] !== n)) fail("El plan debe sumar las cantidades autorizadas.");
            return { cantidades: total, etapas, vence_at: expires.toISOString() };
        }
        case "RECHAZAR":
        case "CANCELAR":
            campos(input, ["motivo"]);
            return { motivo: text(input.motivo, "Motivo", 500) };
        case "REPROGRAMAR_VISITA":
            campos(input, ["motivo", "visita_id"]);
            return { motivo: text(input.motivo, "Motivo", 500), visita_id: claveVisita(input.visita_id) };
        case "CONCILIAR_VISITA":
            campos(input, ["referencia", "visita_id"]);
            return { referencia: text(input.referencia, "Referencia de verificación de entrega", 160), visita_id: claveVisita(input.visita_id) };
        case "ASIGNAR":
            campos(input, ["farmacia_id"]);
            return { farmacia_id: id(input.farmacia_id) };
        case "ASIGNAR_VISITA":
            campos(input, ["domiciliario_id", "direccion"]);
            return { domiciliario_id: id(input.domiciliario_id),
                ...(Object.hasOwn(input,"direccion") && {direccion:text(input.direccion,"Dirección confirmada con el paciente",255)}) };
        case "AUTORIZAR_RECEPTOR":
            campos(input, ["visita_id", "receptor_id"]);
            return { visita_id: claveVisita(input.visita_id), receptor_id: id(input.receptor_id) };
        case "PREPARAR":
            campos(input, ["cantidades"]);
            return { cantidades: cantidades(input.cantidades) };
        case "FIRMAR":
            campos(input, ["version", "tratamiento", "recepcion", "visita_id"]);
            if (input.version !== version || input.tratamiento !== true || input.recepcion !== true) {
                fail("Debes confirmar ambos documentos de la versión vigente.");
            }
            return { version, tratamiento: true, recepcion: true, visita_id: claveVisita(input.visita_id) };
        case "INICIAR_VISITA":
            campos(input, ["visita_id"]);
            return { visita_id: claveVisita(input.visita_id) };
        case "RESULTADO_VISITA":
            campos(input, ["resultado", "visita_id", "comprobante", "cedula", "captura"]);
            if (input.resultado !== "ENTREGADA" && !fallosVisita.has(input.resultado)) fail("Resultado de visita inválido.");
            if(input.comprobante!==undefined){
                if(input.resultado!=="ENTREGADA")fail("El comprobante corresponde a una entrega realizada.");
                campos(input.comprobante,["nombre","contenido"]);
                const {pdf,...comprobante}=leerArchivo(input.comprobante.nombre,input.comprobante.contenido,
                    /\.(?:pdf|jpe?g|png)$/i,"Adjunta un PDF, JPG, JPEG o PNG de hasta 5 MB.");
                return {resultado:input.resultado,visita_id:claveVisita(input.visita_id),
                    cedula:input.cedula,comprobante,pdf};
            }
            return {resultado:input.resultado,visita_id:claveVisita(input.visita_id),cedula:input.cedula};
        default:
            campos(input, []);
            return {};
    }
}

function claveVisita(value) {
    if (typeof value !== "string" || !uuid.test(value)) fail("Identificador de visita inválido.");
    return value.toLowerCase();
}

function createDispensacion(pool, { sendMail } = {}) {
    async function tx(run) {
        const db = await pool.connect();
        try {
            await db.query("BEGIN");
            const result = await run(db);
            await db.query("COMMIT");
            return result;
        } catch (error) {
            await db.query("ROLLBACK");
            throw error;
        } finally { db.release(); }
    }
    const one = async (db, sql, args = []) => (await db.query(sql, args)).rows[0];

    async function actorVigente(db, actor) {
        const role = actor.rol_id ?? actor.rol;
        const account = await one(db, `SELECT id FROM usuarios WHERE id=$1 AND rol_id=$2
            AND estado='ACTIVO' AND session_version=$3 FOR SHARE`, [actor.id, role, actor.sv]);
        if (!account) fail("La sesión no está vigente.", 401);
        return role;
    }

    async function miembroIps(db, usuario) {
        return one(db, `SELECT a.* FROM ips_accesos a JOIN ips_entidades i ON i.id=a.ips_id
            WHERE a.usuario_id=$1 AND a.activo AND i.activa FOR SHARE OF a,i`, [usuario]);
    }

    async function miembroFarmacia(db, usuario) {
        return one(db, `SELECT p.* FROM farmacia_personal_dispensacion p JOIN usuarios f ON f.id=p.farmacia_id
            JOIN farmacia_personal_dispensacion r ON r.usuario_id=f.id AND r.perfil='RESPONSABLE' AND r.activo
            WHERE p.usuario_id=$1 AND p.activo AND f.estado='ACTIVO' AND f.rol_id=3 FOR SHARE OF p,f,r`, [usuario]);
    }

    async function habilitarFarmacia(actor, targetId, input) {
        campos(input, ["perfil", "activo"]);
        if (typeof input.activo !== "boolean" || !["RESPONSABLE", "OPERATIVO", "DOMICILIARIO"].includes(input.perfil)) fail("Habilitación inválida.");
        return tx(async db => {
            const role = await actorVigente(db, actor);
            if (actor.id === targetId) fail("No puedes modificar tu propia habilitación.", 403);
            const lead = role === 3 ? await miembroFarmacia(db, actor.id) : null;
            let scope;
            if (role === 1 && input.perfil === "RESPONSABLE") scope = targetId;
            else if (lead?.perfil === "RESPONSABLE" && input.perfil !== "RESPONSABLE") scope = lead.farmacia_id;
            else fail("No tienes permiso para esta habilitación.", 403);
            const target = await one(db, "SELECT * FROM usuarios WHERE id=$1 FOR UPDATE", [targetId]);
            const expected = input.perfil === "DOMICILIARIO" ? 5 : 3;
            if (!target || target.rol_id !== expected ||
                (input.activo && target.estado !== "ACTIVO" && !target.correo_verificado_at)) {
                fail("La cuenta no cumple los requisitos de habilitación.", 403);
            }
            const existing = await one(db, "SELECT * FROM farmacia_personal_dispensacion WHERE usuario_id=$1 FOR UPDATE", [targetId]);
            if (existing?.activo && (existing.farmacia_id !== scope || existing.perfil !== input.perfil)) {
                fail("La cuenta ya tiene una habilitación activa.", 409);
            }
            if (!input.activo && (!existing || existing.farmacia_id !== scope || existing.perfil !== input.perfil)) {
                fail("Habilitación no disponible.", 404);
            }
            await db.query(`INSERT INTO farmacia_personal_dispensacion (usuario_id,farmacia_id,perfil,activo)
                VALUES ($1,$2,$3,$4) ON CONFLICT(usuario_id)
                DO UPDATE SET farmacia_id=EXCLUDED.farmacia_id,perfil=EXCLUDED.perfil,activo=EXCLUDED.activo`,
                [targetId, scope, input.perfil, input.activo]);
            if (target.alta_diferenciada) await db.query(`UPDATE usuarios SET estado=CASE WHEN $2
                THEN 'ACTIVO'::"EstadoUsuario" ELSE 'INACTIVO'::"EstadoUsuario" END WHERE id=$1`, [targetId, input.activo]);
            await audit(db, actor.id, targetId, String(scope), input, null);
            return { usuario_id: targetId, farmacia_id: scope, perfil: input.perfil, activo: input.activo };
        });
    }

    async function domiciliariosFarmacia(actor) {
        return tx(async db => {
            if (await actorVigente(db, actor) !== 3) fail("OperaciÃ³n no autorizada.", 403);
            const member = await miembroFarmacia(db, actor.id);
            if (member?.perfil !== "RESPONSABLE") fail("Se requiere perfil responsable de farmacia.", 403);
            const { rows } = await db.query(`SELECT u.id,
                    concat_ws(' ',NULLIF(u.nombre,''),NULLIF(u.apellido,'')) AS nombre,
                    (p.usuario_id IS NOT NULL) AS vinculado
                FROM usuarios u
                LEFT JOIN farmacia_personal_dispensacion p ON p.usuario_id=u.id AND p.activo
                WHERE u.rol_id=5 AND u.estado='ACTIVO'
                  AND (p.usuario_id IS NULL OR (p.farmacia_id=$1 AND p.perfil='DOMICILIARIO'))
                ORDER BY lower(concat_ws(' ',u.nombre,u.apellido)),u.id`, [member.farmacia_id]);
            return {
                vinculados: rows.filter(row => row.vinculado),
                disponibles: rows.filter(row => !row.vinculado)
            };
        });
    }

    async function audit(db, actor, target, scope, input, revision) {
        await db.query(`INSERT INTO dispensacion_habilitaciones (actor_id,usuario_id,ambito,permiso,activo,revision)
            VALUES ($1,$2,$3,$4,$5,$6)`, [actor, target, scope, input.perfil, input.activo, revision]);
    }

    async function configurarIps(actor, ipsId, input) {
        campos(input, ["nombre", "nit", "activa", "eps_id", "convenio_activo"]);
        const nombre = text(input.nombre, "Nombre", 150);
        const nit = text(input.nit, "NIT", 30);
        if (typeof input.activa !== "boolean" || (input.eps_id !== undefined && typeof input.convenio_activo !== "boolean") ||
            (input.eps_id === undefined && input.convenio_activo !== undefined)) fail("Configuración institucional inválida.");
        const eps = input.eps_id === undefined ? null : text(input.eps_id, "EPS", 80);
        return tx(async db => {
            if (await actorVigente(db, actor) !== 1) fail("Operación no autorizada.", 403);
            const institution = await one(db, `INSERT INTO ips_entidades (id,nombre,nit,activa) VALUES ($1,$2,$3,$4)
                ON CONFLICT(id) DO UPDATE SET nombre=EXCLUDED.nombre,nit=EXCLUDED.nit,activa=EXCLUDED.activa
                RETURNING id,nombre,activa`, [ipsId, nombre, nit, input.activa]);
            await audit(db, actor.id, actor.id, ipsId, { perfil: "INSTITUCION", activo: input.activa }, null);
            if (eps) {
                const exists = await one(db, "SELECT id FROM eps_entidades WHERE id=$1 AND activa FOR SHARE", [eps]);
                if (!exists) fail("Aseguradora no disponible.", 409);
                await db.query(`INSERT INTO ips_eps (ips_id,eps_id,activa) VALUES ($1,$2,$3)
                    ON CONFLICT(ips_id,eps_id) DO UPDATE SET activa=EXCLUDED.activa`, [ipsId, eps, input.convenio_activo]);
                await audit(db, actor.id, actor.id, ipsId, { perfil: "CONVENIO_EPS", activo: input.convenio_activo }, eps);
            }
            return institution;
        });
    }

    async function habilitarIps(actor, ipsId, targetId, input) {
        campos(input, ["perfil", "activo", "revision"]);
        if (!["RESPONSABLE", "OPERATIVO", "CLINICO"].includes(input.perfil) || typeof input.activo !== "boolean") {
            fail("Habilitación IPS inválida.");
        }
        const revision = input.perfil === "CLINICO" ? text(input.revision, "Referencia de revisión de credenciales", 160) : null;
        if (input.perfil !== "CLINICO" && input.revision !== undefined) fail("Referencia no aplicable.");
        return tx(async db => {
            const role = await actorVigente(db, actor);
            if (actor.id === targetId) fail("La habilitación requiere revisión de otra persona.", 403);
            const lead = role === 4 ? await miembroIps(db, actor.id) : null;
            if (!(role === 1 && input.perfil === "RESPONSABLE") &&
                !(lead?.responsable && lead.ips_id === ipsId && input.perfil !== "RESPONSABLE")) {
                fail("No tienes permiso para esta habilitación.", 403);
            }
            const institution = await one(db, "SELECT id FROM ips_entidades WHERE id=$1 AND activa FOR SHARE", [ipsId]);
            const target = await one(db, "SELECT * FROM usuarios WHERE id=$1 AND rol_id=4 FOR UPDATE", [targetId]);
            if (!institution || !target || (input.activo && target.estado !== "ACTIVO" && !target.correo_verificado_at)) {
                fail("Institución o cuenta no disponible.", 403);
            }
            const existing = await one(db, "SELECT * FROM ips_accesos WHERE usuario_id=$1 FOR UPDATE", [targetId]);
            if (existing?.activo && existing.ips_id !== ipsId) fail("La cuenta pertenece a otra IPS.", 409);
            if (input.perfil === "CLINICO") {
                if (!existing?.activo || existing.ips_id !== ipsId) fail("Se requiere membresía IPS activa.", 409);
                await db.query("UPDATE ips_accesos SET clinico=$2 WHERE usuario_id=$1", [targetId, input.activo]);
            } else {
                if (!input.activo && (!existing || existing.ips_id !== ipsId ||
                    existing.responsable !== (input.perfil === "RESPONSABLE"))) fail("Habilitación no disponible.", 404);
                if (input.activo && existing?.activo && existing.responsable !== (input.perfil === "RESPONSABLE")) {
                    fail("Revoca el perfil anterior antes de cambiarlo.", 409);
                }
                await db.query(`INSERT INTO ips_accesos (usuario_id,ips_id,activo,responsable)
                    VALUES ($1,$2,$3,$4) ON CONFLICT(usuario_id) DO UPDATE
                    SET ips_id=EXCLUDED.ips_id,activo=EXCLUDED.activo,responsable=EXCLUDED.responsable,
                        clinico=CASE WHEN ips_accesos.activo AND EXCLUDED.activo AND ips_accesos.ips_id=EXCLUDED.ips_id
                          THEN ips_accesos.clinico ELSE false END`,
                [targetId, ipsId, input.activo, input.perfil === "RESPONSABLE"]);
                if (target.alta_diferenciada) await db.query(`UPDATE usuarios SET estado=CASE WHEN $2
                    THEN 'ACTIVO'::"EstadoUsuario" ELSE 'INACTIVO'::"EstadoUsuario" END WHERE id=$1`, [targetId, input.activo]);
            }
            await audit(db, actor.id, targetId, ipsId, input, revision);
            return { usuario_id: targetId, ips_id: ipsId, perfil: input.perfil, activo: input.activo };
        });
    }

    function dentroDe(pedido, limite) {
        if (Object.entries(pedido).some(([key, n]) => n > (limite[key] || 0))) fail("La cantidad supera el saldo disponible.", 409);
    }

    function snapshot(order) {
        return {
            solicitud_id: order.solicitud_id, estado: order.estado, ips_id: order.ips_id,
            farmacia_id: order.farmacia_id, vence_at: order.vence_at, autorizadas: order.autorizadas,
            saldo: order.saldo, etapa: order.etapa_indice + 1, saldo_etapa: order.saldo_etapa,
            preparadas: order.preparadas, visita_id: order.visita_activa
        };
    }

    async function detalleEntrega(db, order) {
        const { rows } = await db.query(`SELECT m.nombre,(item.value)::int AS cantidad
            FROM jsonb_each_text($1::jsonb) item JOIN medicamentos m ON m.id=item.key::int
            ORDER BY m.nombre,m.id`, [JSON.stringify(order.preparadas)]);
        const { rows: formulas } = await db.query(`SELECT f.id::text AS id FROM solicitudes s
            JOIN farmacia_formulas_autorizadas g ON g.solicitud_id=s.id
            JOIN formulas_medicas f ON f.id=g.formula_id
            WHERE s.id=$1 AND g.autorizado_por=s.usuario_id AND f.usuario_id=s.usuario_id
              AND g.activa AND f.estado<>'ELIMINADA' AND f.tipo_mime='application/pdf'
            ORDER BY f.id`, [order.solicitud_id]);
        return { medicamentos: rows, domiciliario_id: order.domiciliario_id, formulas: formulas.map(f => f.id) };
    }

    async function verificarPreparacionFormula(db,farmaciaId,pedidoId) {
        await require("../repositories/farmacia-operacion.repository").createRepository().verificarAsignacionEn(db,farmaciaId,pedidoId);
    }

    async function verificarFormulaAutorizada(db,pedidoId,patientId) {
        const {rows}=await db.query(`SELECT f.nombre_archivo,f.tipo_mime
            FROM farmacia_formulas_autorizadas g JOIN formulas_medicas f ON f.id=g.formula_id
            WHERE g.solicitud_id=$1 AND g.activa AND g.autorizado_por=$2 AND f.usuario_id=$2
            AND f.estado<>'ELIMINADA' AND f.tipo_mime='application/pdf' FOR SHARE OF g,f`,[pedidoId,patientId]);
        if(!(await require("./farmacia-formula-archivo.service").formulasDisponibles(rows)).length)
            fail("La fórmula médica autorizada no está disponible.",409);
    }

    async function revisarMedicamentos(db,solicitud,cantidades,documentada) {
        const ids=Object.keys(cantidades).map(Number);
        const {rows}=await db.query(`SELECT requiere_formula,estado FROM medicamentos WHERE id=ANY($1::int[]) ORDER BY id FOR KEY SHARE`,[ids]);
        if(rows.length!==ids.length||rows.some(m=>!m.estado||m.estado==="INACTIVO"))
            fail("Revisa la disponibilidad de los medicamentos.",409);
        if(documentada||rows.some(m=>m.requiere_formula!==false))
            await verificarFormulaAutorizada(db,solicitud.id,solicitud.usuario_id);
    }

    const ambitoAutorizacion=`s.estado IN ('PENDIENTE','APROBADA') AND u.rol_id=2 AND u.estado='ACTIVO'
        AND f.rol_id=3 AND f.estado='ACTIVO' AND fa.activa AND a.verificado_at IS NOT NULL
        AND EXISTS(SELECT 1 FROM ips_eps ie JOIN eps_entidades e ON e.id=ie.eps_id AND e.activa
            JOIN eps_farmacias ef ON ef.eps_id=ie.eps_id AND ef.farmacia_id=fa.farmacia_id AND ef.activa
            WHERE ie.ips_id=$1 AND ie.eps_id=a.eps_id AND ie.activa)
        AND (SELECT count(*) FROM eps_farmacias WHERE farmacia_id=fa.farmacia_id AND activa)=1`;
    const solicitudesAutorizables=`FROM solicitudes s JOIN usuarios u ON u.id=s.usuario_id
        JOIN farmacia_asignaciones fa ON fa.solicitud_id=s.id JOIN usuarios f ON f.id=fa.farmacia_id
        JOIN afiliado_cuentas_origen a ON a.usuario_id=s.usuario_id`;
    const pacienteAutorizable=`FROM usuarios u JOIN afiliado_cuentas_origen a ON a.usuario_id=u.id
        JOIN ips_eps ie ON ie.eps_id=a.eps_id AND ie.ips_id=$1 AND ie.activa
        JOIN eps_entidades e ON e.id=a.eps_id AND e.activa
        WHERE u.rol_id=2 AND u.estado='ACTIVO' AND a.verificado_at IS NOT NULL`;

    async function autorizacionesIps(actor,query) {
        campos(query,["buscar","antes","resumen"]);
        const buscar=query.buscar===undefined?"":text(query.buscar,"Paciente",120,false);
        const antes=query.antes===undefined?2147483648:id(query.antes);
        return tx(async db=>{
            if(await actorVigente(db,actor)!==4)fail("Operación no autorizada.",403);
            const member=await miembroIps(db,actor.id);
            if(!member?.clinico)fail("Se requiere una vinculación clínica activa.",403);
            const pacientes=buscar?await autorizacionesAfiliado.afiliados(db,member.ips_id,buscar):[];
            const opciones=buscar?(await db.query(`SELECT DISTINCT s.id,s.fecha,u.id AS paciente_id,a.afiliado_id,u.nombre,u.apellido,u.cedula,u.tipo_documento,
                concat_ws(' ',f.nombre,f.apellido) farmacia ${solicitudesAutorizables}
                WHERE ${ambitoAutorizacion} AND NOT EXISTS
                (SELECT 1 FROM dispensaciones_etapas d WHERE d.solicitud_id=s.id)
                AND btrim(u.cedula)=$2
                ORDER BY s.id DESC LIMIT 50`,[member.ips_id,buscar])).rows:[];
            const historial=(await db.query(`SELECT d.solicitud_id,d.autorizacion_fecha,d.autorizacion_nombre,d.estado,
                concat_ws(' ',u.nombre,u.apellido) paciente,u.cedula,u.tipo_documento,
                concat_ws(' ',f.nombre,f.apellido) farmacia,concat_ws(' ',r.nombre,r.apellido) responsable
                FROM dispensaciones_etapas d JOIN solicitudes s ON s.id=d.solicitud_id
                JOIN usuarios u ON u.id=s.usuario_id JOIN usuarios f ON f.id=d.farmacia_id
                JOIN usuarios r ON r.id=d.autorizacion_actor_id
                WHERE d.ips_id=$1 AND d.solicitud_id<$2::bigint
                ORDER BY d.solicitud_id DESC LIMIT 51`,[member.ips_id,antes])).rows;
            const resumen=query.resumen==="1"?await one(db,`SELECT
                (SELECT count(DISTINCT af.usuario_id)::int FROM afiliado_cuentas_origen af
                    JOIN ips_eps ie ON ie.eps_id=af.eps_id AND ie.ips_id=$1 AND ie.activa
                    JOIN eps_entidades eps ON eps.id=ie.eps_id AND eps.activa
                    JOIN usuarios patient ON patient.id=af.usuario_id AND patient.rol_id=2 AND patient.estado='ACTIVO'
                    WHERE af.verificado_at IS NOT NULL) pacientes,
                (SELECT count(DISTINCT s.id)::int ${solicitudesAutorizables}
                    WHERE ${ambitoAutorizacion}
                    AND NOT EXISTS (SELECT 1 FROM dispensaciones_etapas d WHERE d.solicitud_id=s.id)) pendientes,
                (SELECT count(*)::int FROM dispensaciones_etapas d WHERE d.ips_id=$1
                    AND d.autorizacion_actor_id IS NOT NULL) enviadas,
                (SELECT count(*)::int FROM dispensaciones_etapas d JOIN solicitudes s ON s.id=d.solicitud_id
                    WHERE d.ips_id=$1 AND d.estado='EN_REPARTO' AND ${pacienteIpsVigente}) en_reparto`,
                [member.ips_id]):undefined;
            return {resumen,opciones,pacientes,historial:historial.slice(0,50),siguiente:historial.length>50?historial[49].solicitud_id:null};
        });
    }

    async function autorizacionPdf(actor,pedidoId) {
        return tx(async db=>{
            if(await actorVigente(db,actor)!==3)fail("Operación no autorizada.",403);
            const member=await miembroFarmacia(db,actor.id);
            const farmaciaId=member?.farmacia_id??actor.id;
            await require("../repositories/farmacia-operacion.repository").createRepository().verificarAsignacionEn(db,farmaciaId,pedidoId);
            const file=await one(db,`SELECT autorizacion_pdf AS contenido,autorizacion_nombre AS nombre FROM dispensaciones_etapas
                WHERE solicitud_id=$1 AND farmacia_id=$2 AND autorizacion_pdf IS NOT NULL`,[pedidoId,farmaciaId]);
            if(!file)fail("Autorización no disponible.",404);
            return file;
        });
    }

    async function guardarComprobante(db,order,meta,pdf) {
        const scope=[order.solicitud_id,order.visita_activa,order.farmacia_id,order.domiciliario_id];
        if(meta){
            const file=await one(db,`INSERT INTO dispensacion_adjuntos
                (solicitud_id,visita_id,farmacia_id,domiciliario_id,id,nombre,sha256,contenido)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(solicitud_id,visita_id,sha256) DO NOTHING RETURNING id`,
            [...scope,randomUUID(),meta.nombre,meta.sha256,pdf]);
            if(file)return file.id;
            const previous=await one(db,`SELECT id FROM dispensacion_adjuntos WHERE solicitud_id=$1 AND visita_id=$2
                AND farmacia_id=$3 AND domiciliario_id=$4 AND sha256=$5`,[...scope,meta.sha256]);
            if(previous)return previous.id;
        }else{
            const {rows}=await db.query(`SELECT id,contenido FROM dispensacion_adjuntos
                WHERE solicitud_id=$1 AND visita_id=$2 AND farmacia_id=$3 AND domiciliario_id=$4 LIMIT 2`,scope);
            if(rows.length===1&&await require("../validators/vitalix-identidad.validator").validateContent(rows[0].contenido))
                return rows[0].id;
        }
        fail("Adjunta un único comprobante PDF o una fotografía para confirmar la entrega.",409);
    }

    const pruebaDeEntrega=`a.solicitud_id=e.solicitud_id AND a.visita_id::text=e.entrada->>'visita_id'
        AND e.resultado->>'estado' IN ('PARCIAL','ENTREGADA')
        AND (e.accion='CONCILIAR_VISITA' OR (e.accion='RESULTADO_VISITA' AND e.entrada->>'resultado'='ENTREGADA'))
        AND (a.id::text=e.resultado->>'comprobante_id' OR (e.resultado->>'comprobante_id' IS NULL AND
            NOT EXISTS(SELECT 1 FROM dispensacion_adjuntos otro
                WHERE otro.solicitud_id=a.solicitud_id AND otro.visita_id=a.visita_id AND otro.id<>a.id)))`;
    const comprobantesFrom=`FROM dispensacion_eventos e JOIN dispensacion_adjuntos a ON ${pruebaDeEntrega}
        JOIN dispensaciones_etapas d ON d.solicitud_id=a.solicitud_id AND d.farmacia_id=a.farmacia_id
        JOIN solicitudes s ON s.id=d.solicitud_id JOIN usuarios u ON u.id=s.usuario_id
        JOIN usuarios courier ON courier.id=a.domiciliario_id`;
    const comprobanteFields=`a.id,a.solicitud_id,a.nombre,e.fecha,d.estado,
        concat_ws(' ',courier.nombre,courier.apellido) AS domiciliario`;
    const pacienteIpsVigente=`EXISTS (SELECT 1 FROM afiliado_cuentas_origen af
        JOIN ips_eps ie ON ie.eps_id=af.eps_id AND ie.ips_id=d.ips_id AND ie.activa
        JOIN eps_entidades eps ON eps.id=ie.eps_id AND eps.activa
        WHERE af.usuario_id=s.usuario_id AND af.verificado_at IS NOT NULL)`;

    const entregasFrom=`FROM dispensacion_eventos e
        JOIN dispensaciones_etapas d ON d.solicitud_id=e.solicitud_id
        JOIN solicitudes s ON s.id=d.solicitud_id JOIN usuarios u ON u.id=s.usuario_id`;
    const entregaConfirmada=`e.resultado->>'estado' IN ('PARCIAL','ENTREGADA') AND
        (e.accion IN ('CONCILIAR_VISITA','DISPENSAR') OR
         (e.accion='RESULTADO_VISITA' AND e.entrada->>'resultado'='ENTREGADA'))`;
    const formulaDeEntrega=`FROM farmacia_formulas_autorizadas g JOIN formulas_medicas f ON f.id=g.formula_id
        WHERE g.solicitud_id=s.id AND g.autorizado_por=s.usuario_id AND f.usuario_id=s.usuario_id
        AND g.activa AND f.estado<>'ELIMINADA' AND f.tipo_mime='application/pdf'`;

    async function ambitoHistorial(db,actor) {
        const role=await actorVigente(db,actor);
        if(role===3){
            const member=await miembroFarmacia(db,actor.id);
            if(!member||!["OPERATIVO","RESPONSABLE"].includes(member.perfil))fail("Membresía no vigente.",403);
            return {value:member.farmacia_id,sql:"d.farmacia_id=$1",farmacia:true};
        }
        if(role===4){
            const ips=await miembroIps(db,actor.id);
            if(!ips?.clinico&&!ips?.responsable)fail("Se requiere autorización de consulta en la IPS.",403);
            return {value:ips.ips_id,sql:`d.ips_id=$1 AND ${pacienteIpsVigente}`};
        }
        fail("Operación no autorizada.",403);
    }

    async function historialEntregas(actor,query) {
        campos(query,["buscar","desde","hasta","pagina"]);
        const buscar=query.buscar===undefined?"":text(query.buscar,"Paciente o pedido",120,false);
        const page=query.pagina===undefined?1:id(query.pagina);
        const date=value=>{
            if(value===undefined||value==="")return null;
            if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value)||
                !Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,10)!==value)fail("Fecha inválida.");
            return value;
        };
        const desde=date(query.desde),hasta=date(query.hasta);
        if(page>100000||(desde&&hasta&&desde>hasta))fail("Consulta de historial inválida.");
        return tx(async db=>{
            const scope=await ambitoHistorial(db,actor);
            const legacy=scope.farmacia?`UNION ALL
                SELECT h.clave,h.created_at,s.id,COALESCE(s.estado::text,'ENTREGADA'),NULL::varchar,h.farmacia_id,
                    u.nombre,u.apellido,u.cedula,u.tipo_documento,h.cantidades
                FROM farmacia_solicitud_eventos h JOIN solicitudes s ON s.id=h.solicitud_id
                JOIN usuarios u ON u.id=s.usuario_id
                WHERE h.farmacia_id=$1 AND h.estado='ENTREGADA'
                  AND NOT EXISTS(SELECT 1 FROM dispensaciones_etapas d WHERE d.solicitud_id=s.id)`:"";
            return one(db,`WITH autorizadas AS (
                SELECT e.clave,e.fecha,s.id AS solicitud_id,e.resultado->>'estado' AS estado,d.autorizacion_nombre,d.farmacia_id,
                    u.nombre,u.apellido,u.cedula,u.tipo_documento,NULL::jsonb AS cantidades_historicas
                ${entregasFrom} WHERE ${scope.sql} AND ${entregaConfirmada}
                ${legacy}
              ), filtradas AS (
                SELECT * FROM autorizadas WHERE
                    ($2='' OR strpos(lower(concat_ws(' ',nombre,apellido)),lower($2))>0
                        OR strpos(lower(concat_ws(' ',apellido,nombre)),lower($2))>0
                        OR strpos(lower(cedula),lower($2))>0 OR solicitud_id::text=ltrim($2,'#'))
                    AND ($3::date IS NULL OR fecha>=($3::date::timestamp AT TIME ZONE 'America/Bogota'))
                    AND ($4::date IS NULL OR fecha<(($4::date+1)::timestamp AT TIME ZONE 'America/Bogota'))
              ), pagina AS (
                SELECT * FROM filtradas ORDER BY fecha DESC,solicitud_id DESC,clave DESC LIMIT 10 OFFSET $5
              )
              SELECT (SELECT count(*)::int FROM autorizadas) AS total,
                (SELECT count(*)::int FROM filtradas) AS coincidencias,
                COALESCE((SELECT jsonb_agg((to_jsonb(p)-'farmacia_id'-'cantidades_historicas')||jsonb_build_object(
                    'medicamentos',COALESCE(movimientos.items,p.cantidades_historicas),'domiciliario',movimientos.domiciliario,
                    'formulas',formulas.items,'comprobante',comprobante.documento)
                    ORDER BY p.fecha DESC,p.solicitud_id DESC,p.clave DESC)
                  FROM pagina p JOIN solicitudes s ON s.id=p.solicitud_id
                  LEFT JOIN dispensacion_eventos e ON e.solicitud_id=p.solicitud_id AND e.clave=p.clave
                  LEFT JOIN LATERAL (
                    SELECT COALESCE(
                        (SELECT jsonb_agg(jsonb_build_object('nombre',m.nombre,'cantidad',x.cantidad) ORDER BY m.nombre,m.id)
                         FROM farmacia_stock_eventos x JOIN medicamentos m ON m.id=x.medicamento_id
                         WHERE x.solicitud_id=p.solicitud_id AND x.clave=p.clave AND x.farmacia_id=p.farmacia_id AND x.tipo='ENTREGA'),
                        e.resultado->'entrega'->'medicamentos') items,
                      COALESCE(
                        (SELECT max(NULLIF(concat_ws(' ',c.nombre,c.apellido),''))
                         FROM farmacia_stock_eventos x JOIN usuarios c ON c.id=x.domiciliario_id
                         WHERE x.solicitud_id=p.solicitud_id AND x.clave=p.clave AND x.farmacia_id=p.farmacia_id AND x.tipo='ENTREGA'),
                        (SELECT NULLIF(concat_ws(' ',c.nombre,c.apellido),'') FROM usuarios c
                         WHERE c.id=(e.resultado->'entrega'->>'domiciliario_id')::int)) domiciliario
                  ) movimientos ON true
                  LEFT JOIN LATERAL (
                    SELECT jsonb_agg(jsonb_build_object('id',f.id,'nombre',f.nombre_original,'descarga',g.permite_descarga)
                      ORDER BY f.id) items ${formulaDeEntrega}
                    AND (e.resultado #> '{entrega,formulas}' IS NULL OR (e.resultado #> '{entrega,formulas}') ? f.id::text)
                  ) formulas ON true
                  LEFT JOIN LATERAL (
                    SELECT jsonb_build_object('id',a.id,'nombre',a.nombre) documento
                    FROM dispensacion_adjuntos a WHERE a.farmacia_id=p.farmacia_id AND ${pruebaDeEntrega} LIMIT 1
                  ) comprobante ON true
                ),'[]'::jsonb) AS entregas`,[scope.value,buscar,desde,hasta,(page-1)*10]);
        });
    }

    async function documentoHistorial(actor,pedidoId,entrega,tipo,formulaId,descarga) {
        const key=claveVisita(entrega);
        return tx(async db=>{
            const scope=await ambitoHistorial(db,actor);
            const staged=await one(db,`SELECT s.id,e.resultado #> '{entrega,formulas}' AS formulas ${entregasFrom}
                WHERE ${scope.sql} AND ${entregaConfirmada} AND s.id=$2 AND e.clave=$3`,[scope.value,pedidoId,key]);
            const legacy=!staged&&scope.farmacia&&tipo==="formula"&&await one(db,`SELECT h.id FROM farmacia_solicitud_eventos h
                WHERE h.farmacia_id=$1 AND h.solicitud_id=$2 AND h.clave=$3 AND h.estado='ENTREGADA'
                AND NOT EXISTS(SELECT 1 FROM dispensaciones_etapas d WHERE d.solicitud_id=h.solicitud_id)`,[scope.value,pedidoId,key]);
            if(!staged&&!legacy)
                fail("Entrega no disponible.",404);
            if(tipo==="autorizacion"){
                const file=await one(db,`SELECT autorizacion_nombre AS nombre,autorizacion_pdf AS contenido
                    FROM dispensaciones_etapas WHERE solicitud_id=$1 AND autorizacion_pdf IS NOT NULL`,[pedidoId]);
                if(!file)fail("Autorización PDF no disponible.",404);
                return file;
            }
            const formula=await one(db,`SELECT f.*
                FROM solicitudes s CROSS JOIN LATERAL (
                    SELECT f.nombre_original AS nombre,f.nombre_archivo,f.tipo_mime,g.permite_descarga
                    ${formulaDeEntrega} AND f.id=$2 AND ($3::jsonb IS NULL OR $3::jsonb ? f.id::text)
                ) f WHERE s.id=$1`,[pedidoId,id(formulaId),staged?.formulas ? JSON.stringify(staged.formulas) : null]);
            if(!formula)fail("Fórmula PDF no disponible.",404);
            if(descarga&&!formula.permite_descarga)fail("El permiso de esta fórmula solo permite consulta.",403);
            const path=await require("./farmacia-formula-archivo.service").archivoPrivado(formula);
            if(!path)fail("Fórmula PDF no disponible.",404);
            const contenido=await require("./private-object-storage").read(path);
            if(contenido.length>5242880||!await require("../validators/vitalix-identidad.validator").validateContent(contenido))
                fail("La fórmula almacenada no es un PDF válido.",409);
            return {nombre:formula.nombre,contenido};
        });
    }

    async function comprobantesIps(actor,query) {
        campos(query,["buscar","pagina"]);
        const buscar=query.buscar===undefined?"":text(query.buscar,"Paciente o pedido",120,false);
        const page=query.pagina===undefined?1:id(query.pagina);
        if(page>10000)fail("Página inválida.");
        return tx(async db=>{
            if(await actorVigente(db,actor)!==4)fail("Operación no autorizada.",403);
            const ips=await miembroIps(db,actor.id);
            if(!ips?.clinico&&!ips?.responsable)fail("Se requiere autorización de consulta en la IPS.",403);
            const {rows}=await db.query(`SELECT ${comprobanteFields},concat_ws(' ',u.nombre,u.apellido) AS paciente,
                u.cedula,u.tipo_documento ${comprobantesFrom}
                WHERE d.ips_id=$1 AND ${pacienteIpsVigente} AND
                ($2='' OR strpos(lower(concat_ws(' ',u.nombre,u.apellido)),lower($2))>0
                  OR strpos(lower(concat_ws(' ',u.apellido,u.nombre)),lower($2))>0
                  OR strpos(lower(u.cedula),lower($2))>0 OR s.id::text=ltrim($2,'#'))
                ORDER BY e.fecha DESC,a.id LIMIT 26 OFFSET $3`,[ips.ips_id,buscar,(page-1)*25]);
            return {comprobantes:rows.slice(0,25),siguiente:rows.length>25?page+1:null};
        });
    }

    async function enviarEvidenciaSinPedido(actor,clave,input) {
        if(typeof clave!=="string"||!uuid.test(clave))fail("Se requiere Idempotency-Key UUID.");
        campos(input,["nombre","contenido"]);
        const file=leerArchivo(input.nombre,input.contenido,/\.(?:pdf|jpe?g|png)$/i,"Adjunta un PDF, JPG, JPEG o PNG de hasta 5 MB.");
        if(!await validarArchivoComprobante(file.nombre,file.pdf))fail("El archivo de evidencia no es válido.");
        if(process.env.NODE_ENV==="production"||process.env.CLAMSCAN_PATH)
            await require("./private-file-scanner.service").scanBuffer(file.pdf,require("node:path").extname(file.nombre));
        const mime=tipoComprobante(file.nombre);
        return tx(async db=>{
            if(await actorVigente(db,actor)!==5)fail("Operación no autorizada.",403);
            const member=await miembroFarmacia(db,actor.id);
            if(!member||member.perfil!=="DOMICILIARIO")fail("Membresía de domiciliario no vigente.",403);
            const routes=await db.query(`SELECT DISTINCT ef.eps_id FROM eps_farmacias ef
                JOIN eps_entidades eps ON eps.id=ef.eps_id AND eps.activa
                WHERE ef.farmacia_id=$1 AND ef.activa AND EXISTS(
                    SELECT 1 FROM ips_eps ie JOIN ips_entidades ips ON ips.id=ie.ips_id AND ips.activa
                    WHERE ie.eps_id=ef.eps_id AND ie.activa)`,[member.farmacia_id]);
            if(routes.rows.length!==1)fail("La farmacia del domiciliario requiere un vínculo activo con una sola EPS y al menos una IPS.",409);
            const existing=await one(db,`SELECT id,nombre,sha256,fecha FROM dispensacion_evidencias_independientes
                WHERE farmacia_id=$1 AND domiciliario_id=$2 AND clave=$3`,[member.farmacia_id,actor.id,clave.toLowerCase()]);
            if(existing){
                if(existing.sha256!==file.sha256)fail("La clave de envío ya fue usada con otro archivo.",409);
                return {id:existing.id,nombre:existing.nombre,fecha:existing.fecha,sin_pedido:true,repetido:true};
            }
            const saved=await one(db,`INSERT INTO dispensacion_evidencias_independientes
                (id,farmacia_id,eps_id,domiciliario_id,clave,nombre,tipo_mime,sha256,contenido)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,nombre,fecha`,[
                randomUUID(),member.farmacia_id,routes.rows[0].eps_id,actor.id,clave.toLowerCase(),file.nombre,mime,file.sha256,file.pdf]);
            return {...saved,sin_pedido:true};
        });
    }

    async function evidenciasSinPedido(actor,query) {
        campos(query,["buscar","pagina","desde","hasta"]);
        const buscar=query.buscar===undefined?"":text(query.buscar,"Archivo o domiciliario",120,false);
        const page=query.pagina===undefined?1:id(query.pagina);
        const date=value=>{
            if(value===undefined||value==="")return null;
            if(typeof value!=="string"||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,10)!==value)fail("Fecha inválida.");
            return value;
        };
        const desde=date(query.desde),hasta=date(query.hasta);
        if(page>100000||(desde&&hasta&&desde>hasta))fail("Consulta de evidencias inválida.");
        return tx(async db=>{
            const scope=await ambitoHistorial(db,actor);
            const access=scope.farmacia?"e.farmacia_id=$1":`EXISTS (
                SELECT 1 FROM ips_eps ie JOIN ips_entidades ips ON ips.id=ie.ips_id AND ips.activa
                JOIN eps_entidades eps ON eps.id=ie.eps_id AND eps.activa
                WHERE ie.ips_id=$1 AND ie.eps_id=e.eps_id AND ie.activa AND EXISTS (
                    SELECT 1 FROM eps_farmacias ef WHERE ef.farmacia_id=e.farmacia_id
                    AND ef.eps_id=e.eps_id AND ef.activa))`;
            const from=`FROM dispensacion_evidencias_independientes e JOIN usuarios c ON c.id=e.domiciliario_id
                WHERE ${access} AND ($2='' OR strpos(lower(e.nombre),lower($2))>0
                    OR strpos(lower(concat_ws(' ',c.nombre,c.apellido)),lower($2))>0)
                  AND ($3::date IS NULL OR e.fecha>=($3::date::timestamp AT TIME ZONE 'America/Bogota'))
                  AND ($4::date IS NULL OR e.fecha<(($4::date+1)::timestamp AT TIME ZONE 'America/Bogota'))`;
            const params=[scope.value,buscar,desde,hasta];
            const total=Number((await one(db,`SELECT count(*)::int AS total ${from}`,params)).total)||0;
            const {rows}=await db.query(`SELECT e.id,e.nombre,e.tipo_mime,e.fecha,
                concat_ws(' ',c.nombre,c.apellido) AS domiciliario ${from}
                ORDER BY e.fecha DESC,e.id DESC LIMIT 10 OFFSET $5`,[...params,(page-1)*10]);
            return {evidencias:rows.map(row=>({...row,estado:"EVIDENCIA_SIN_PEDIDO",sin_pedido:true})),total,paginas:Math.ceil(total/10)};
        });
    }

    async function descargarEvidenciaSinPedido(actor,idInput) {
        const evidenceId=claveVisita(idInput);
        return tx(async db=>{
            const role=await actorVigente(db,actor);
            let access;
            if(role===3){
                const member=await miembroFarmacia(db,actor.id);
                if(!member||!["OPERATIVO","RESPONSABLE"].includes(member.perfil))fail("Membresía de farmacia no vigente.",403);
                access="e.farmacia_id=$1";
                const {rows:[file]}=await db.query(`SELECT e.nombre,e.tipo_mime,e.contenido FROM dispensacion_evidencias_independientes e WHERE ${access} AND e.id=$2`,[member.farmacia_id,evidenceId]);
                if(!file)fail("Evidencia no disponible.",404);
                return file;
            }
            if(role===4){
                const ips=await miembroIps(db,actor.id);
                if(!ips?.clinico&&!ips?.responsable)fail("Se requiere autorización clínica en la IPS.",403);
                const file=await one(db,`SELECT e.nombre,e.tipo_mime,e.contenido FROM dispensacion_evidencias_independientes e
                    WHERE e.id=$1 AND EXISTS (
                        SELECT 1 FROM ips_eps ie JOIN ips_entidades i ON i.id=ie.ips_id AND i.activa
                        JOIN eps_entidades eps ON eps.id=ie.eps_id AND eps.activa
                        WHERE ie.ips_id=$2 AND ie.eps_id=e.eps_id AND ie.activa AND EXISTS (
                            SELECT 1 FROM eps_farmacias ef WHERE ef.farmacia_id=e.farmacia_id
                            AND ef.eps_id=e.eps_id AND ef.activa))`,[evidenceId,ips.ips_id]);
                if(!file)fail("Evidencia no disponible.",404);
                return file;
            }
            fail("Operación no autorizada.",403);
        });
    }

    async function comprobantesPedido(actor,pedidoId,archivoId) {
        return tx(async db=>{
            const role=await actorVigente(db,actor);
            const params=[pedidoId];
            let scope;
            if(role===4){
                const ips=await miembroIps(db,actor.id);
                if(!ips?.clinico&&!ips?.responsable)fail("Se requiere autorización de consulta en la IPS.",403);
                params.push(ips.ips_id);
                scope=`d.ips_id=$2 AND ${pacienteIpsVigente}`;
            }else if(role===3||role===5){
                const member=await miembroFarmacia(db,actor.id);
                if(!member||(role===5?member.perfil!=="DOMICILIARIO":!["OPERATIVO","RESPONSABLE"].includes(member.perfil)))
                    fail("Membresía no vigente.",403);
                params.push(member.farmacia_id);
                scope="a.farmacia_id=$2";
                if(role===5){
                    params.push(actor.id);
                    scope+=" AND a.domiciliario_id=$3";
                }
            }else fail("Operación no autorizada.",403);
            if(archivoId){
                params.push(claveVisita(archivoId));
                const file=await one(db,`SELECT a.nombre,a.contenido,a.sha256,e.resultado->>'comprobante_id' IS NULL AS historico ${comprobantesFrom}
                    WHERE s.id=$1 AND ${scope} AND a.id=$${params.length}`,params);
                if(!file)fail("Comprobante no disponible.",404);
                if(role===5 && createHash("sha256").update(file.contenido).digest("hex")!==file.sha256)
                    fail("No se pudo verificar la integridad del comprobante.",409);
                if(file.historico&&!await require("../validators/vitalix-identidad.validator").validateContent(file.contenido))
                    fail("El comprobante histórico no es un PDF válido.",409);
                return { ...file, tipo_mime: file.historico ? "application/pdf" : tipoComprobante(file.nombre) };
            }
            return (await db.query(`SELECT ${comprobanteFields} ${comprobantesFrom}
                WHERE s.id=$1 AND ${scope} ORDER BY e.fecha DESC,a.id`,params)).rows;
        });
    }

    async function emitirAutorizacion(actor, clave, input) {
        if (Object.hasOwn(input ?? {}, "afiliado_id")) {
            campos(input, ["afiliado_id","nombre","contenido","vence_at"]);
            if (typeof clave !== "string" || !uuid.test(clave)) fail("Se requiere Idempotency-Key UUID.");
            const {afiliado_id,...documento}=input;
            const affiliate=text(afiliado_id,"Afiliado",256);
            const data=normalizar("ENVIAR_AUTORIZACION",documento);
            if (!await require("../validators/vitalix-identidad.validator").validateContent(data.pdf))
                fail("El PDF adjunto no es válido.");
            if (process.env.NODE_ENV === "production" || process.env.CLAMSCAN_PATH)
                await require("./private-file-scanner.service").scanBuffer(data.pdf,".pdf");
            const hash=createHash("sha256").update(JSON.stringify([affiliate,data.nombre,data.sha256,data.vence_at])).digest("hex");
            return tx(async db=>{
                if(await actorVigente(db,actor)!==4)fail("Operación no autorizada.",403);
                const member=await miembroIps(db,actor.id);
                if(!member?.clinico)fail("Se requiere una vinculación clínica activa.",403);
                return autorizacionesAfiliado.emitir(db,actor.id,member.ips_id,affiliate,clave.toLowerCase(),data,hash);
            });
        }
        campos(input, ["paciente_id","nombre","contenido","vence_at"]);
        const {paciente_id,...documento}=input;
        return procesar(actor, null, "ENVIAR_AUTORIZACION", clave, documento, id(paciente_id));
    }

    async function autorizacionesPendientes(actor, query, pdfId) {
        campos(query,["antes"]);
        if ([pdfId,query.antes].some(value=>value!==undefined && !uuid.test(value))) fail("Identificador inválido.");
        return tx(async db=>{
            const role=await actorVigente(db,actor);
            let scope;
            if (role===4) {
                const member=await miembroIps(db,actor.id);
                if(!member?.clinico)fail("Se requiere una vinculación clínica activa.",403);
                scope={ips:member.ips_id};
            } else {
                if(role!==3)fail("Operación no autorizada.",403);
                const member=await miembroFarmacia(db,actor.id);
                if(!member||!["OPERATIVO","RESPONSABLE"].includes(member.perfil))fail("Membresía no vigente.",403);
                scope={farmacia:member.farmacia_id};
            }
            const result=await autorizacionesAfiliado.pendientes(db,scope,pdfId,query.antes);
            if(!pdfId)return result;
            if(!result.filas.length)fail("Autorización no disponible.",404);
            return result.filas[0];
        });
    }

    async function procesar(actor, pedidoId, accion, clave, input, pacienteId) {
        if (typeof clave !== "string" || !uuid.test(clave)) fail("Se requiere Idempotency-Key UUID.");
        const data = normalizar(accion, input);
        const pdf=data.pdf;
        delete data.pdf;
        const cedula = typeof data.cedula === "string" ? data.cedula.trim() : "";
        delete data.cedula;
        if(pdf){
            const valid=data.comprobante
                ? await validarArchivoComprobante(data.comprobante.nombre,pdf)
                : await require("../validators/vitalix-identidad.validator").validateContent(pdf);
            if(!valid)fail(data.comprobante ? "El comprobante adjunto no es válido." : "El PDF adjunto no es válido.");
        }
        return tx(async db => {
            const role = await actorVigente(db, actor);
            let member;
            if(pacienteId){
                member=role===4?await miembroIps(db,actor.id):null;
                if(!member?.clinico || role!==4)fail("Operación no autorizada.",403);
                const paciente=await one(db,`SELECT u.id ${pacienteAutorizable}
                    AND u.id=$2 FOR SHARE OF u,a,ie,e`,[member.ips_id,pacienteId]);
                if(!paciente)fail("Paciente no disponible en tu convenio.",404);
                const hash=createHash("sha256").update(JSON.stringify([actor.id,member.ips_id,data])).digest("hex");
                const previous=await one(db,`SELECT id,idempotency_hash FROM solicitudes
                    WHERE usuario_id=$1 AND idempotency_key=$2`,[pacienteId,clave]);
                if(!previous)await autorizacionesAfiliado.exigirSinPendiente(db,pacienteId);
                if(!previous && await one(db,`SELECT 1 FROM solicitudes s
                    JOIN farmacia_formulas_autorizadas g ON g.solicitud_id=s.id AND g.activa AND g.autorizado_por=s.usuario_id
                    JOIN formulas_medicas f ON f.id=g.formula_id AND f.usuario_id=s.usuario_id AND f.estado<>'ELIMINADA'
                    WHERE s.usuario_id=$1 AND s.estado IN ('PENDIENTE','APROBADA')
                    AND NOT EXISTS (SELECT 1 FROM dispensaciones_etapas d WHERE d.solicitud_id=s.id)
                    LIMIT 1`,[pacienteId])) {
                    fail("El paciente tiene una fórmula pendiente. Selecciona la solicitud que corresponde al PDF para enviarlo a Farmacia.",409);
                }
                const created=await one(db,`INSERT INTO solicitudes
                    (usuario_id,estado,tipo_entrega,solo_formula,idempotency_key,idempotency_hash)
                    VALUES($1,'PENDIENTE','RECOGER',true,$2,$3)
                    ON CONFLICT(usuario_id,idempotency_key) DO NOTHING RETURNING id`,[pacienteId,clave,hash]);
                if(created){
                    pedidoId=created.id;
                    const repo=require("../repositories/farmacia-operacion.repository").createRepository();
                    const assigned=await repo.asignarNuevaEn(db,pedidoId,pacienteId);
                    if(assigned.asignacionPendiente)fail("El paciente no tiene una ruta de farmacia autorizada y vigente.",409);
                }else{
                    const previous=await one(db,`SELECT id,idempotency_hash FROM solicitudes
                        WHERE usuario_id=$1 AND idempotency_key=$2`,[pacienteId,clave]);
                    if(previous?.idempotency_hash!==hash)fail("La clave ya se usó con otra operación.",409);
                    pedidoId=previous.id;
                }
            }
            const solicitud = await one(db, `SELECT id, usuario_id, tipo_entrega, direccion, estado, solo_formula
                FROM solicitudes WHERE id=$1 FOR UPDATE`, [pedidoId]);
            if (!solicitud) fail("Solicitud no disponible.", 404);
            let order = await one(db, `SELECT ${stageColumns}, vence_at <= clock_timestamp() AS vencida FROM dispensaciones_etapas WHERE solicitud_id=$1`, [pedidoId]);
            member ??= role === 4 ? await miembroIps(db, actor.id) :
                [3, 5].includes(role) ? await miembroFarmacia(db, actor.id) : null;
            const area = order || {};
            const clinico = role === 4 && member?.clinico && (!order || order.ips_id === member.ips_id);
            const farmacia = role === 3 && !!member && member.farmacia_id === area.farmacia_id;
            const domicilio = role === 5 && member?.perfil === "DOMICILIARIO" && member.farmacia_id === area.farmacia_id;
            const paciente = role === 2 && solicitud.usuario_id === actor.id;
            const receptor = role === 2 && !paciente && accion === "FIRMAR" && await one(db,
                "SELECT 1 FROM dispensacion_receptores WHERE visita_id=$1 AND solicitud_id=$2 AND receptor_id=$3",
                [data.visita_id, pedidoId, actor.id]);
            const autorizado = ["ENVIAR_AUTORIZACION", "AUTORIZAR", "CORREGIR", "RECHAZAR", "CANCELAR"].includes(accion) ? clinico :
                accion === "ASIGNAR" ? role === 1 :
                ["ASIGNAR_VISITA", "REPROGRAMAR_VISITA", "CONCILIAR_VISITA"].includes(accion) ? farmacia && member.perfil === "RESPONSABLE" :
                ["INICIAR_VISITA", "RESULTADO_VISITA"].includes(accion) ? domicilio :
                accion === "FIRMAR" ? paciente || receptor :
                accion === "AUTORIZAR_RECEPTOR" ? paciente :
                farmacia && ["RESPONSABLE", "OPERATIVO"].includes(member.perfil);
            if (!autorizado) fail("Operación no autorizada.", 403);
            if (accion==="ENVIAR_AUTORIZACION" && data.paciente_id!==undefined && data.paciente_id!==solicitud.usuario_id) {
                fail("La solicitud no corresponde al paciente seleccionado.",409);
            }

            const previous = await one(db, `SELECT resultado, actor_id=$3 AND accion=$4 AND entrada=$5::jsonb AS coincide
                FROM dispensacion_eventos WHERE solicitud_id=$1 AND clave=$2`, [pedidoId, clave, actor.id, accion, JSON.stringify(data)]);
            const confirmarEntrega = accion === "RESULTADO_VISITA" && data.resultado === "ENTREGADA";
            if (confirmarEntrega) {
                if (!order || (order.domiciliario_id !== actor.id && !previous?.coincide)) fail("Visita no disponible.", 409);
                const titular = cedula && cedula.length <= 30 && await one(db,
                    "SELECT 1 FROM usuarios WHERE id=$1 AND btrim(cedula)=$2", [solicitud.usuario_id, cedula]);
                if (!titular) fail("La cédula no corresponde a este pedido", 409);
                if (!previous) {
                    if (!data.comprobante || !/\.jpe?g$/i.test(data.comprobante.nombre)) fail("Se requiere una fotografía JPEG de la entrega.", 409);
                    verificarCaptura(actor, pedidoId, data.visita_id, input.captura);
                }
            }
            if (previous) {
                if (!previous.coincide) fail("La clave ya se usó con otra operación.", 409);
                if (confirmarEntrega) {
                    const { entrega, ...publico } = previous.resultado;
                    return publico;
                }
                return previous.resultado;
            }
            if (data.visita_id && data.visita_id !== order?.visita_activa) fail("La visita cambió.", 409);

            const estado = order?.estado;
            let comprobanteId;
            let detalleEntregaConfirmada;
            let notificarFarmacia;
            if (terminales.has(estado) || (order?.vencida && !["CANCELAR", "REPROGRAMAR_VISITA", "RESULTADO_VISITA"].includes(accion))) {
                fail("La solicitud está cerrada o vencida.", 409);
            }
            const exige = (...states) => {
                if (!states.includes(estado)) fail("La etapa solicitada no está disponible.", 409);
            };
            if(accion==="ENVIAR_AUTORIZACION"){
                exige(undefined);
                if(!["PENDIENTE","APROBADA"].includes(solicitud.estado))fail("La solicitud no admite autorización.",409);
                if(!pacienteId)await autorizacionesAfiliado.exigirSinPendiente(db,solicitud.usuario_id);
                await verificarSinMovimientosHistoricos(db,pedidoId);
                const target=await one(db,`SELECT fa.farmacia_id ${solicitudesAutorizables}
                    WHERE ${ambitoAutorizacion} AND s.id=$2 FOR SHARE OF fa,a,f,u`,[member.ips_id,pedidoId]);
                if(!target)fail("La solicitud no tiene una farmacia autorizada en tu convenio.",403);
                await require("../repositories/farmacia-operacion.repository").createRepository().verificarAsignacionEn(db,target.farmacia_id,pedidoId);
                order=await one(db,`INSERT INTO dispensaciones_etapas
                    (solicitud_id,ips_id,farmacia_id,vence_at,estado,autorizadas,saldo,plan,
                     autorizacion_pdf,autorizacion_nombre,autorizacion_actor_id,autorizacion_fecha)
                    SELECT $1,$2,$3,$4,'DOCUMENTADA','{}','{}','[]',$5,$6,$7,clock_timestamp()
                    WHERE $4::timestamptz>clock_timestamp() RETURNING ${stageColumns}`,
                [pedidoId,member.ips_id,target.farmacia_id,data.vence_at,pdf,data.nombre,actor.id]);
                if(!order)fail("La vigencia debe estar en el futuro.",409);
                notificarFarmacia=["Autorización IPS recibida","Consulta la autorización en el detalle de la solicitud.","autorizacion-pdf"];
            } else if (["AUTORIZAR", "CORREGIR", "RECHAZAR"].includes(accion)) {
                const documentada=solicitud.solo_formula||estado==="DOCUMENTADA";
                exige(accion === "CORREGIR" ? "AUTORIZADA" : documentada ? "DOCUMENTADA" : undefined);
                if (!["PENDIENTE", "APROBADA"].includes(solicitud.estado)) fail("El pedido ya está en otro proceso.", 409);
                const legacy = await one(db, "SELECT farmacia_id FROM farmacia_asignaciones WHERE solicitud_id=$1 AND activa FOR SHARE", [pedidoId]);
                if (legacy && !documentada) fail("El pedido ya tiene una asignación histórica activa.", 409);
                if (documentada && !legacy) fail("No existe una asignación autorizada y vigente.", 409);
                if(documentada&&(!order.autorizacion_actor_id||order.farmacia_id!==legacy.farmacia_id||
                    (data.vence_at&&new Date(data.vence_at)>new Date(order.vence_at))))
                    fail("La autorización no coincide con la farmacia o su vigencia.",409);
                await verificarSinMovimientosHistoricos(db, pedidoId);
                const covered = await one(db, `SELECT 1 FROM afiliado_cuentas_origen a JOIN ips_eps c ON c.eps_id=a.eps_id
                    JOIN eps_entidades e ON e.id=c.eps_id
                    WHERE a.usuario_id=$1 AND c.ips_id=$2 AND c.activa AND e.activa FOR SHARE OF a,c,e`, [solicitud.usuario_id, member.ips_id]);
                if (!covered) fail("La solicitud está fuera del convenio vigente de la IPS.", 403);
                if (accion !== "RECHAZAR") {
                    if(documentada){
                        await require("../repositories/farmacia-operacion.repository").createRepository().verificarAsignacionEn(db,legacy.farmacia_id,pedidoId);
                        const lead=await miembroFarmacia(db,legacy.farmacia_id);
                        if(lead?.perfil!=="RESPONSABLE"||lead.farmacia_id!==legacy.farmacia_id)
                            fail("La farmacia asignada no tiene un responsable de dispensación vigente.",409);
                    }
                    const requested = await db.query(`SELECT medicamento_id, sum(cantidad)::int AS cantidad
                        FROM detalle_solicitud WHERE solicitud_id=$1 GROUP BY medicamento_id`, [pedidoId]);
                    dentroDe(data.cantidades, Object.fromEntries(requested.rows.map(row => [row.medicamento_id, row.cantidad])));
                    await revisarMedicamentos(db,solicitud,data.cantidades,documentada);
                }
                order = await one(db, `INSERT INTO dispensaciones_etapas (solicitud_id,ips_id,vence_at,estado,autorizadas,saldo,plan,saldo_etapa)
                    SELECT $1,$2,COALESCE($3::timestamptz,clock_timestamp()),$4,$5,$5,$6,$7
                    WHERE $3::timestamptz IS NULL OR $3::timestamptz > clock_timestamp()
                    ON CONFLICT (solicitud_id) DO UPDATE
                    SET estado=EXCLUDED.estado,vence_at=EXCLUDED.vence_at,autorizadas=EXCLUDED.autorizadas,saldo=EXCLUDED.saldo,
                        plan=EXCLUDED.plan,saldo_etapa=EXCLUDED.saldo_etapa
                    RETURNING ${stageColumns}`,
                [pedidoId, member.ips_id, data.vence_at || null, accion === "RECHAZAR" ? "RECHAZADA" : "AUTORIZADA",
                    JSON.stringify(data.cantidades || {}), JSON.stringify(data.etapas || []), JSON.stringify(data.etapas?.[0] || {})]);
                if (!order) fail("La vigencia debe estar en el futuro.", 409);
                if(documentada&&accion==="AUTORIZAR"){
                    order=await one(db,`UPDATE dispensaciones_etapas SET farmacia_id=$2,estado='ASIGNADA'
                        WHERE solicitud_id=$1 RETURNING ${stageColumns}`,[pedidoId,legacy.farmacia_id]);
                }
                if(documentada)notificarFarmacia=["Revisión clínica registrada","Consulta el resultado en el detalle de la solicitud.",`revision:${accion}`];
            } else {
                const next = { ...order };
                const inventario = { order, actorId: actor.id, clave, accion };
                switch (accion) {
                    case "CANCELAR":
                        exige("DOCUMENTADA","AUTORIZADA", "ASIGNADA", "PREPARADA", "PARCIAL");
                        if (Object.keys(order.preparadas).length) await moverStock(db, inventario);
                        next.estado = "CANCELADA";
                        next.preparadas = {};
                        break;
                    case "ASIGNAR": {
                        exige("AUTORIZADA");
                        const lead = await miembroFarmacia(db, data.farmacia_id);
                        if (lead?.perfil !== "RESPONSABLE" || lead.farmacia_id !== data.farmacia_id) fail("Farmacia sin responsable vigente.", 409);
                        next.farmacia_id = data.farmacia_id;
                        next.estado = "ASIGNADA";
                        break;
                    }
                    case "PREPARAR":
                        exige("ASIGNADA", "PARCIAL", "PREPARADA");
                        if(solicitud.solo_formula||order.autorizacion_actor_id){
                            if(!order.autorizacion_actor_id)fail("Falta una autorización válida para la solicitud.",409);
                            await verificarPreparacionFormula(db,order.farmacia_id,pedidoId);
                        }
                        dentroDe(data.cantidades, order.saldo);
                        dentroDe(data.cantidades, order.saldo_etapa);
                        await revisarMedicamentos(db,solicitud,data.cantidades,!!order.autorizacion_actor_id);
                        await moverStock(db, { ...inventario, nuevas: data.cantidades });
                        next.preparadas = data.cantidades;
                        next.estado = "PREPARADA";
                        break;
                    case "ASIGNAR_VISITA": {
                        exige("PREPARADA");
                        if(solicitud.solo_formula||order.autorizacion_actor_id){
                            if(!order.autorizacion_actor_id)fail("Falta una autorización válida para la solicitud.",409);
                            await verificarPreparacionFormula(db,order.farmacia_id,pedidoId);
                            if(!data.direccion&&!solicitud.direccion)fail("Registra la dirección confirmada con el paciente.",409);
                            await db.query("UPDATE solicitudes SET tipo_entrega='DOMICILIO',direccion=$2,updated_at=now() WHERE id=$1",
                                [pedidoId,data.direccion||solicitud.direccion]);
                        }else if(data.direccion||solicitud.tipo_entrega!=="DOMICILIO"||!solicitud.direccion)fail("El pedido no permite esta visita.",409);
                        await revisarMedicamentos(db,solicitud,order.preparadas,!!order.autorizacion_actor_id);
                        const courier = await miembroFarmacia(db, data.domiciliario_id);
                        const account = await one(db, "SELECT id FROM usuarios WHERE id=$1 AND rol_id=5 AND estado='ACTIVO' FOR SHARE", [data.domiciliario_id]);
                        if (!account || courier?.perfil !== "DOMICILIARIO" || courier.farmacia_id !== order.farmacia_id) {
                            fail("Domiciliario fuera del ámbito asignado.", 403);
                        }
                        next.domiciliario_id = data.domiciliario_id;
                        next.visita_activa = randomUUID();
                        next.visita_iniciada = false;
                        next.estado = "EN_REPARTO";
                        break;
                    }
                    case "INICIAR_VISITA":
                        exige("EN_REPARTO");
                        if (order.domiciliario_id !== actor.id || order.visita_iniciada) fail("Visita no disponible.", 409);
                        next.visita_iniciada = true;
                        break;
                    case "REPROGRAMAR_VISITA":
                        exige("EN_REPARTO");
                        if (await one(db, "SELECT 1 FROM dispensacion_constancias WHERE visita_id=$1", [order.visita_activa])) {
                            fail("La visita ya tiene constancias; registra su resultado antes de reprogramar.", 409);
                        }
                        await moverStock(db, inventario);
                        next.estado = "ASIGNADA";
                        next.preparadas = {};
                        next.visita_activa = null;
                        next.domiciliario_id = null;
                        next.visita_iniciada = false;
                        break;
                    case "AUTORIZAR_RECEPTOR": {
                        exige("EN_REPARTO");
                        if (data.receptor_id === actor.id) fail("El paciente ya está habilitado para firmar.");
                        const target = await one(db, `SELECT id FROM usuarios WHERE id=$1 AND rol_id=2 AND estado='ACTIVO'
                            AND correo_verificado_at IS NOT NULL FOR SHARE`, [data.receptor_id]);
                        if (!target || await one(db, "SELECT 1 FROM dispensacion_constancias WHERE visita_id=$1", [order.visita_activa])) {
                            fail("Receptor no disponible para esta visita.", 409);
                        }
                        await db.query(`INSERT INTO dispensacion_receptores (visita_id,solicitud_id,otorgante_id,receptor_id)
                            VALUES ($1,$2,$3,$4) ON CONFLICT(visita_id) DO UPDATE
                            SET receptor_id=EXCLUDED.receptor_id,fecha=clock_timestamp()`,
                        [order.visita_activa, pedidoId, actor.id, data.receptor_id]);
                        break;
                    }
                    case "FIRMAR":
                        exige("EN_REPARTO");
                        if (!order.visita_iniciada) fail("La visita no ha iniciado.", 409);
                        await guardarConstancias(db, order, actor.id, paciente ? "PACIENTE" : "RECEPTOR_AUTORIZADO");
                        break;
                    case "CONCILIAR_VISITA":
                    case "RESULTADO_VISITA": {
                        exige("EN_REPARTO");
                        if (!order.visita_iniciada) fail("Visita no disponible.", 409);
                        const conciliacion = accion === "CONCILIAR_VISITA";
                        if (conciliacion) {
                            const courier = await miembroFarmacia(db, order.domiciliario_id);
                            const active = await one(db, "SELECT id FROM usuarios WHERE id=$1 AND rol_id=5 AND estado='ACTIVO' FOR SHARE",
                                [order.domiciliario_id]);
                            if (active && courier?.perfil === "DOMICILIARIO" && courier.farmacia_id === order.farmacia_id) {
                                fail("El domiciliario aún puede registrar el resultado.", 409);
                            }
                        } else if (order.domiciliario_id !== actor.id) fail("Visita no disponible.", 409);
                        const signed = await one(db, `SELECT count(*)::int AS cantidad FROM dispensacion_constancias
                            WHERE visita_id=$1`, [order.visita_activa]);
                        if (conciliacion || data.resultado === "ENTREGADA") {
                            if (order.vencida) fail("La autorización ya venció.", 409);
                            if (!solicitud.solo_formula && signed.cantidad !== 2) fail("Se requiere confirmación del paciente.", 409);
                            detalleEntregaConfirmada = await detalleEntrega(db, order);
                            comprobanteId=await guardarComprobante(db,order,data.comprobante,pdf);
                            await moverStock(db, { ...inventario, entrega: true });
                            descontar(next);
                        } else {
                            if (signed.cantidad) fail("La visita tiene constancias y requiere conciliación.", 409);
                            await moverStock(db, inventario);
                            next.estado = "ASIGNADA";
                            next.preparadas = {};
                        }
                        next.domiciliario_id = null;
                        next.visita_activa = null;
                        next.visita_iniciada = false;
                        break;
                    }
                    case "DISPENSAR":
                        exige("PREPARADA");
                        if (solicitud.solo_formula||solicitud.tipo_entrega !== "RECOGER") fail("El pedido requiere visita.", 409);
                        await revisarMedicamentos(db,solicitud,order.preparadas,!!order.autorizacion_actor_id);
                        detalleEntregaConfirmada = await detalleEntrega(db, order);
                        await moverStock(db, { ...inventario, entrega: true });
                        descontar(next);
                        break;
                }
                order = await one(db, `UPDATE dispensaciones_etapas SET estado=$2,farmacia_id=$3,saldo=$4,
                    preparadas=$5,domiciliario_id=$6,visita_activa=$7,visita_iniciada=$8,etapa_indice=$9,saldo_etapa=$10
                    WHERE solicitud_id=$1 RETURNING ${stageColumns}`,
                [pedidoId, next.estado, next.farmacia_id, JSON.stringify(next.saldo), JSON.stringify(next.preparadas),
                    next.domiciliario_id, next.visita_activa, next.visita_iniciada, next.etapa_indice, JSON.stringify(next.saldo_etapa)]);
            }
            const result = role === 1 ? { solicitud_id: pedidoId, estado: order.estado, farmacia_id: order.farmacia_id } :
                role === 5 || receptor ? { solicitud_id: pedidoId, estado: order.estado, visita_id: order.visita_activa } : snapshot(order);
            if(comprobanteId)result.comprobante_id=comprobanteId;
            if(detalleEntregaConfirmada)result.entrega=detalleEntregaConfirmada;
            await db.query(`INSERT INTO dispensacion_eventos (solicitud_id,clave,actor_id,accion,entrada,resultado)
                VALUES ($1,$2,$3,$4,$5,$6)`, [pedidoId, clave, actor.id, accion, JSON.stringify(data), JSON.stringify(result)]);
            const publico = { ...result };
            if (confirmarEntrega) delete publico.entrega;
            if(comprobanteId)notificarFarmacia=["Comprobante de entrega recibido","El comprobante está disponible en el detalle de la solicitud.",`comprobante:${comprobanteId}`];
            if(notificarFarmacia&&require("../config/farmacia-notificaciones").habilitadas()){
                const [titulo,mensaje,referencia]=notificarFarmacia;
                const created=await require("../repositories/farmacia-notificacion-eventos.repository").registrarEvento(
                    db,order.farmacia_id,"SOLICITUD_ESTADO",titulo,mensaje,`solicitud:${pedidoId}:${referencia}`);
                if(created)return {...publico,destinatarios:[order.farmacia_id]};
            }
            return publico;
        });
    }

    function descontar(next) {
        dentroDe(next.preparadas, next.saldo);
        dentroDe(next.preparadas, next.saldo_etapa);
        const saldo = { ...next.saldo };
        const saldoEtapa = { ...next.saldo_etapa };
        for (const [key, n] of Object.entries(next.preparadas)) {
            saldo[key] -= n;
            saldoEtapa[key] -= n;
        }
        next.saldo_etapa = saldoEtapa;
        next.saldo = saldo;
        next.estado = Object.values(saldo).some(n => n > 0) ? "PARCIAL" : "ENTREGADA";
        if (next.estado === "PARCIAL" && Object.values(saldoEtapa).every(n => n === 0)) {
            next.etapa_indice++;
            next.saldo_etapa = next.plan[next.etapa_indice];
        }
        next.preparadas = {};
    }

    async function guardarConstancias(db, order, actor, calidad) {
        for (const [tipo, texto] of Object.entries(textos)) {
            const documento = JSON.stringify({
                tipo, version, texto, visita_id: order.visita_activa, solicitud_id: order.solicitud_id,
                firmante_id: actor, calidad, metodo: "SESION_AUTENTICADA", declarado_at: new Date().toISOString(),
                ...(tipo === "RECEPCION" ? { cantidades: order.preparadas } : {})
            });
            const hash = createHash("sha256").update(documento).digest("hex");
            const result = await db.query(`INSERT INTO dispensacion_constancias
                (visita_id,tipo,solicitud_id,firmante_id,version,documento,sha256)
                VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING tipo`,
            [order.visita_activa, tipo, order.solicitud_id, actor, version, documento, hash]);
            if (!result.rows.length) fail("La visita ya tiene una constancia.", 409);
        }
    }

    function verificarCaptura(actor, pedidoId, visitaId, token) {
        try {
            const claims = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256"], audience: captureAudience });
            if (claims.sub === String(actor.id) && claims.sv === actor.sv &&
                claims.pedido === pedidoId && claims.visita === visitaId) return;
        } catch {
            // La sesión de autenticación y el permiso de captura se verifican por separado.
        }
        fail("La sesión de cámara es inválida o venció. Abre la cámara nuevamente.", 409);
    }

    async function iniciarCaptura(actor, pedidoId, input) {
        campos(input, ["visita_id"]);
        const visitaId = claveVisita(input.visita_id);
        return tx(async db => {
            if (await actorVigente(db, actor) !== 5) fail("Operación no autorizada.", 403);
            const member = await miembroFarmacia(db, actor.id);
            if (member?.perfil !== "DOMICILIARIO") fail("Membresía no vigente.", 403);
            const visita = await one(db, `SELECT d.visita_iniciada, d.estado, d.vence_at > clock_timestamp() AS vigente,
                (s.solo_formula OR ${confirmacionesVisita}) AS confirmada
                FROM dispensaciones_etapas d JOIN solicitudes s ON s.id=d.solicitud_id
                WHERE d.solicitud_id=$1 AND d.visita_activa=$2 AND d.domiciliario_id=$3 AND d.farmacia_id=$4`,
            [pedidoId, visitaId, actor.id, member.farmacia_id]);
            if (!visita) fail("Visita no disponible.", 404);
            if (!visita.visita_iniciada || visita.estado !== "EN_REPARTO" || !visita.vigente || !visita.confirmada) {
                fail("La visita no cumple las condiciones para finalizar.", 409);
            }
            return { captura: jwt.sign({ pedido: pedidoId, visita: visitaId, sv: actor.sv }, process.env.JWT_SECRET,
                { algorithm: "HS256", audience: captureAudience, subject: String(actor.id), expiresIn: "5m" }) };
        });
    }

    async function misVisitas(actor, resumen = false, filtros = {}) {
        const pagina = filtros.pagina === undefined ? 1 : id(filtros.pagina);
        const buscar = filtros.buscar === undefined ? "" : text(filtros.buscar, "Búsqueda", 100, false);
        const estado = filtros.estado ?? "";
        if (pagina > 100000 || !["", "PARCIAL", "ENTREGADA"].includes(estado)) fail("Filtros inválidos.");
        return tx(async db => {
            if (await actorVigente(db, actor) !== 5) fail("Operación no autorizada.", 403);
            const member = await miembroFarmacia(db, actor.id);
            if (member?.perfil !== "DOMICILIARIO") fail("Membresía no vigente.", 403);
            const { rows } = await db.query(`SELECT d.solicitud_id, d.visita_activa AS visita_id,
                d.visita_iniciada AS iniciada, d.vence_at, s.direccion, s.solo_formula,
                concat_ws(' ', u.nombre, u.apellido) AS destinatario,
                (d.visita_iniciada AND d.vence_at > clock_timestamp() AND
                    (s.solo_formula OR ${confirmacionesVisita})) AS puede_finalizar,
                (SELECT count(*)::int FROM dispensacion_adjuntos a
                 WHERE a.solicitud_id=d.solicitud_id AND a.visita_id=d.visita_activa) AS adjuntos
                FROM dispensaciones_etapas d JOIN solicitudes s ON s.id=d.solicitud_id JOIN usuarios u ON u.id=s.usuario_id
                WHERE d.domiciliario_id=$1 AND d.farmacia_id=$2 AND d.estado='EN_REPARTO'
                ORDER BY d.solicitud_id${resumen ? "" : " LIMIT 100"}`, [actor.id, member.farmacia_id]);
            if (!resumen) return rows;
            const activas = await one(db, `SELECT count(*) FILTER (WHERE NOT visita_iniciada)::int asignadas,
                    count(*) FILTER (WHERE visita_iniciada)::int en_camino
                    FROM dispensaciones_etapas WHERE domiciliario_id=$1 AND farmacia_id=$2 AND estado='EN_REPARTO'`,
                    [actor.id, member.farmacia_id]);
            const scope = "a.domiciliario_id=$1 AND a.farmacia_id=$2";
            const from = `FROM dispensacion_eventos e JOIN dispensacion_adjuntos a ON ${pruebaDeEntrega}
                JOIN solicitudes s ON s.id=e.solicitud_id JOIN usuarios u ON u.id=s.usuario_id WHERE ${scope}`;
            const destinatario = "concat_ws(' ', u.nombre, u.apellido)";
            const filtro = `AND ($3='' OR strpos(lower(${destinatario}), lower($3))>0 OR strpos(e.solicitud_id::text,$3)>0)
                AND ($4='' OR e.resultado->>'estado'=$4)`;
            const params = [actor.id, member.farmacia_id];
            const total = await one(db, `SELECT count(*)::int AS cantidad ${from}`, params);
            const coincidencias = await one(db, `SELECT count(*)::int AS cantidad ${from} ${filtro}`, [...params, buscar, estado]);
            const completadas = await db.query(`SELECT e.solicitud_id,e.fecha,e.resultado->>'estado' AS estado,
                    a.id AS comprobante_id,${destinatario} AS destinatario ${from} ${filtro}
                    ORDER BY e.fecha DESC,e.solicitud_id DESC,e.clave DESC LIMIT 10 OFFSET $5`,
                    [...params, buscar, estado, (pagina - 1) * 10]);
            return { visitas: rows, completadas: completadas.rows, resumen: {
                ...activas, completadas: total.cantidad
            }, paginas: Math.ceil(coincidencias.cantidad / 10) };
        });
    }

    async function adjuntarVisita(actor, pedidoId, input) {
        campos(input, ["visita_id", "nombre", "contenido"]);
        const visitaId = claveVisita(input.visita_id);
        const nombre = text(input.nombre, "Nombre del archivo", 120);
        const encoded = input.contenido;
        if (!/\.pdf$/i.test(nombre) || /[\p{C}/\\]/u.test(nombre) || typeof encoded !== "string" ||
            encoded.length > 6990508 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) fail("Adjunta un PDF de hasta 5 MB.");
        const contenido = Buffer.from(encoded, "base64");
        if (contenido.length > 5242880 || contenido.subarray(0, 5).toString() !== "%PDF-" ||
            !contenido.subarray(-1024).includes(Buffer.from("%%EOF"))) fail("El archivo PDF no es válido.");
        if (process.env.NODE_ENV === "production" || process.env.CLAMSCAN_PATH) {
            await require('./private-file-scanner.service').scanBuffer(contenido, '.pdf');
        }
        const hash = createHash("sha256").update(contenido).digest("hex");
        return tx(async db => {
            if (await actorVigente(db, actor) !== 5) fail("Operación no autorizada.", 403);
            const solicitud=await one(db, "SELECT solo_formula FROM solicitudes WHERE id=$1 FOR UPDATE", [pedidoId]);
            const order = await one(db, `SELECT ${stageColumns}, vence_at <= clock_timestamp() AS vencida FROM dispensaciones_etapas WHERE solicitud_id=$1`, [pedidoId]);
            const member = await miembroFarmacia(db, actor.id);
            if (!order || member?.perfil !== "DOMICILIARIO" || member.farmacia_id !== order.farmacia_id) fail("Visita no disponible.", 404);
            const previo = await one(db, `SELECT id,nombre,fecha FROM dispensacion_adjuntos
                WHERE solicitud_id=$1 AND visita_id=$2 AND sha256=$3 AND domiciliario_id=$4 AND farmacia_id=$5`,
                [pedidoId, visitaId, hash, actor.id, member.farmacia_id]);
            if (previo) return previo;
            if (order.domiciliario_id !== actor.id || order.visita_activa !== visitaId) fail("Visita no disponible.", 404);
            if (order.estado !== "EN_REPARTO" || !order.visita_iniciada || order.vencida) fail("La visita debe estar iniciada y vigente.", 409);
            if(solicitud?.solo_formula&&!await require("../validators/vitalix-identidad.validator").validateContent(contenido))
                fail("El comprobante PDF no es válido.");
            const total = await one(db, `SELECT count(*)::int AS cantidad FROM dispensacion_adjuntos
                WHERE solicitud_id=$1 AND visita_id=$2`, [pedidoId, visitaId]);
            if (total.cantidad >= 5) fail("Cada visita admite hasta cinco documentos.", 409);
            return one(db, `INSERT INTO dispensacion_adjuntos
                (id,solicitud_id,visita_id,farmacia_id,domiciliario_id,nombre,sha256,contenido)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,nombre,fecha`,
                [randomUUID(), pedidoId, visitaId, member.farmacia_id, actor.id, nombre, hash, contenido]);
        });
    }

    async function adjuntosPaciente(actor, pedidoId, archivoId) {
        return tx(async db => {
            if (await actorVigente(db, actor) !== 2) fail("Operación no autorizada.", 403);
            const pedido = await one(db, "SELECT id FROM solicitudes WHERE id=$1 AND usuario_id=$2", [pedidoId, actor.id]);
            if (!pedido) fail("Solicitud no disponible.", 404);
            if (archivoId) {
                const archivo = await one(db, `SELECT contenido FROM dispensacion_adjuntos a
                    WHERE solicitud_id=$1 AND id=$2 AND NOT EXISTS(SELECT 1 FROM dispensacion_eventos e
                    WHERE ${pruebaDeEntrega})`, [pedidoId, claveVisita(archivoId)]);
                if (!archivo) fail("Documento no disponible.", 404);
                return Buffer.from(archivo.contenido);
            }
            const { rows } = await db.query(`SELECT id,nombre,fecha FROM dispensacion_adjuntos a
                WHERE solicitud_id=$1 AND NOT EXISTS(SELECT 1 FROM dispensacion_eventos e
                WHERE ${pruebaDeEntrega})
                ORDER BY fecha DESC,id`, [pedidoId]);
            return rows;
        });
    }

    async function consultar(actor, pedidoId) {
        return tx(async db => {
            const role = await actorVigente(db, actor);
            const order = await one(db, `SELECT ${joinedStageColumns},d.vence_at <= clock_timestamp() AS vencida,s.usuario_id
                FROM dispensaciones_etapas d JOIN solicitudes s ON s.id=d.solicitud_id
                WHERE d.solicitud_id=$1`, [pedidoId]);
            if (!order) fail("Solicitud no disponible.", 404);
            const ips = role === 4 ? await miembroIps(db, actor.id) : null;
            if (role === 1 || (ips?.ips_id === order.ips_id && !ips.clinico)) {
                return { solicitud_id: pedidoId, estado: order.estado, farmacia_id: order.farmacia_id, vencida: order.vencida };
            }
            const own = role === 2 && order.usuario_id === actor.id;
            const member = role === 3 && await miembroFarmacia(db, actor.id);
            if (!own && ips?.ips_id !== order.ips_id && (!member || member.farmacia_id !== order.farmacia_id)) {
                fail("Solicitud no disponible.", 404);
            }
            const medicamentos=ips?.clinico&&order.estado==="DOCUMENTADA"?(await db.query(
                "SELECT medicamento_id,cantidad FROM detalle_solicitud WHERE solicitud_id=$1 ORDER BY id",[pedidoId])).rows:undefined;
            return { ...snapshot(order), vencida: order.vencida, medicamentos };
        });
    }

    async function documentos(actor, pedidoId, copia) {
        return tx(async db => {
            if (await actorVigente(db, actor) !== 2) fail("Operación no autorizada.", 403);
            const order = await one(db, `SELECT ${joinedStageColumns},s.usuario_id=$2 AS titular
                FROM dispensaciones_etapas d JOIN solicitudes s ON s.id=d.solicitud_id
                WHERE d.solicitud_id=$1 AND (s.usuario_id=$2 OR EXISTS (
                    SELECT 1 FROM dispensacion_receptores r WHERE r.solicitud_id=d.solicitud_id AND r.receptor_id=$2
                    AND (r.visita_id=d.visita_activa OR EXISTS (
                        SELECT 1 FROM dispensacion_constancias c WHERE c.visita_id=r.visita_id AND c.firmante_id=$2
                    ))
                ))`, [pedidoId, actor.id]);
            if (!order) fail("Solicitud no disponible.", 404);
            if (copia) {
                const { rows } = await db.query(`SELECT tipo,version,documento,sha256,fecha
                    FROM dispensacion_constancias WHERE solicitud_id=$1 AND ($3 OR firmante_id=$2)
                    ORDER BY fecha,tipo LIMIT 200`, [pedidoId, actor.id, order.titular]);
                return rows;
            }
            if (order.estado !== "EN_REPARTO" || !order.visita_iniciada) fail("Visita no disponible.", 409);
            if (!order.titular && !await one(db, "SELECT 1 FROM dispensacion_receptores WHERE visita_id=$1 AND receptor_id=$2",
                [order.visita_activa, actor.id])) fail("Visita no disponible.", 404);
            return { version, textos, cantidades: order.preparadas, visita_id: order.visita_activa, titular: order.titular };
        });
    }

    const perfilDomiciliario = createCourierProfile({ tx, one, miembroFarmacia, campos, sendMail });
    return { configurarIps, habilitarFarmacia, domiciliariosFarmacia, habilitarIps, procesar, emitirAutorizacion, autorizacionesPendientes, consultar, misVisitas, iniciarCaptura, documentos, adjuntarVisita, adjuntosPaciente, autorizacionesIps, autorizacionPdf, comprobantesIps, comprobantesPedido, historialEntregas, documentoHistorial, enviarEvidenciaSinPedido, evidenciasSinPedido, descargarEvidenciaSinPedido, perfilDomiciliario };
}

module.exports = { createDispensacion };
