const { fail } = require("../validators/administrative.validator");
const { leer } = require("../repositories/afiliados-origen.repository");
const { clave } = require("./farmacia-identidad.rules");

const convenios = `SELECT ie.eps_id FROM ips_eps ie JOIN eps_entidades e ON e.id=ie.eps_id
    WHERE ie.ips_id=$1 AND ie.activa AND e.activa`;
const consultas = {
    farmacias: `SELECT concat_ws(' ',u.nombre,u.apellido) AS farmacia,e.nombre AS eps,u.ciudad
        FROM eps_farmacias f JOIN usuarios u ON u.id=f.farmacia_id JOIN eps_entidades e ON e.id=f.eps_id
        WHERE f.eps_id IN (${convenios}) AND f.activa AND u.rol_id=3 AND u.estado='ACTIVO'
        AND strpos(lower(concat_ws(' ',u.nombre,u.apellido,e.nombre)),lower($2))>0
        ORDER BY u.nombre,u.apellido,f.id`,
    inventario: `SELECT m.nombre AS medicamento,concat_ws(' ',u.nombre,u.apellido) AS farmacia,
        x.stock,x.minimo,x.actualizado_at AS fecha
        FROM eps_existencias x JOIN eps_farmacias f ON f.id=x.vinculo_id
        JOIN usuarios u ON u.id=f.farmacia_id JOIN medicamentos m ON m.id=x.medicamento_id
        WHERE f.eps_id IN (${convenios}) AND f.activa AND u.rol_id=3 AND u.estado='ACTIVO'
        AND strpos(lower(concat_ws(' ',m.nombre,m.principio_activo,m.registro_sanitario,u.nombre,u.apellido)),lower($2))>0
        ORDER BY m.nombre,x.id`,
    notificaciones: `SELECT ev.accion AS evento,d.solicitud_id AS solicitud,ev.fecha
        FROM dispensacion_eventos ev JOIN dispensaciones_etapas d ON d.solicitud_id=ev.solicitud_id
        WHERE d.ips_id=$1 AND strpos(lower(concat_ws(' ',ev.accion,d.solicitud_id)),lower($2))>0
        ORDER BY ev.fecha DESC,ev.solicitud_id DESC,ev.clave`,
};

const normalizar = value => (value || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

async function consultarAfiliados(db, ipsId, { buscar, pagina, eps = "", estado = "", ficha = "" }) {
    if ([eps, estado, ficha].some(value => typeof value !== "string" || /[\u0000-\u001f\u007f]/.test(value)) ||
        eps.length > 80 || estado.length > 80 || ficha.length > 256) {
        fail("Filtros de afiliados inválidos.");
    }
    const { rows: epsVigentes } = await db.query(`SELECT id,nombre FROM eps_entidades
        WHERE id IN (${convenios}) ORDER BY nombre,id`, [ipsId]);
    const nombres = new Map(epsVigentes.map(row => [row.id, row.nombre]));
    if (eps && !nombres.has(eps)) fail("EPS no disponible en tu convenio.", 404);
    if (!nombres.size) {
        if (ficha) fail("Afiliado no encontrado.", 404);
        return { filas: [], total: 0, pagina: 1, paginas: 1, eps: [], estados: [] };
    }

    const { afiliados } = await leer();
    const autorizados = afiliados.filter(row => nombres.has(row.eps_id));
    const { rows: cuentas } = await db.query(`SELECT a.eps_id,a.afiliado_id,u.tipo_documento,u.cedula
        FROM afiliado_cuentas_origen a JOIN usuarios u ON u.id=a.usuario_id
        WHERE a.eps_id IN (${convenios}) AND a.verificado_at IS NOT NULL AND u.rol_id=2`, [ipsId]);
    const identidad = (epsId, afiliadoId, tipo, documento) => JSON.stringify([epsId, afiliadoId, clave(tipo, documento)]);
    const vinculadas = new Set(cuentas.filter(row => clave(row.tipo_documento,row.cedula))
        .map(row => identidad(row.eps_id,row.afiliado_id,row.tipo_documento,row.cedula)));
    const resumir = row => ({
        id: row.id, paciente: [row.nombres, row.apellidos].filter(Boolean).join(" "),
        tipo_documento: row.tipo_documento, cedula: row.documento, eps: nombres.get(row.eps_id),
        estado: row.estado, cuenta: vinculadas.has(identidad(row.eps_id,row.id,row.tipo_documento,row.documento))
            ? "Con cuenta" : "Sin cuenta vinculada"
    });
    if (ficha) {
        const row = autorizados.find(item => item.id === ficha);
        if (!row) fail("Afiliado no encontrado.", 404);
        const { eps: _eps, ...datos } = row;
        return { ficha: { ...datos, ...resumir(row) } };
    }
    const term = normalizar(buscar);
    const coincidencias = autorizados.filter(row => (!eps || row.eps_id === eps) &&
        (!estado || normalizar(row.estado) === normalizar(estado)) &&
        normalizar([row.nombres, row.apellidos, row.documento].join(" ")).includes(term));
    coincidencias.sort((a, b) => (a.apellidos || "").localeCompare(b.apellidos || "", "es") ||
        (a.nombres || "").localeCompare(b.nombres || "", "es") || a.id.localeCompare(b.id));
    const paginas = Math.max(1, Math.ceil(coincidencias.length / 10));
    const actual = Math.min(Number(pagina), paginas);
    return {
        filas: coincidencias.slice((actual - 1) * 10, actual * 10).map(resumir),
        total: coincidencias.length, pagina: actual, paginas, siguiente: actual < paginas,
        eps: epsVigentes, estados: [...new Set(autorizados.map(row => row.estado).filter(Boolean))].sort()
    };
}

function crearConsultaIps(pool) {
    return async (actor, modulo, filtros) => {
        if (!Object.hasOwn(consultas, modulo) && !["afiliados", "perfil", "reportes"].includes(modulo)) {
            fail("Módulo no encontrado.", 404);
        }
        const { buscar = "", pagina = "1", desde = "", hasta = "", ...otros } = filtros;
        const fechaValida = fecha => fecha === "" || (typeof fecha === "string" &&
            /^\d{4}-\d{2}-\d{2}$/.test(fecha) && new Date(fecha).toJSON()?.slice(0, 10) === fecha);
        if (Object.keys(otros).some(key => modulo !== "afiliados" || !["eps", "estado", "ficha"].includes(key)) ||
            typeof buscar !== "string" || buscar.length > 120 ||
            typeof pagina !== "string" || !/^[1-9]\d{0,4}$/.test(pagina) ||
            !fechaValida(desde) || !fechaValida(hasta) || (desde && hasta && desde > hasta)) {
            fail("Filtros de consulta inválidos.");
        }

        const db = await pool.connect();
        try {
            await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
            const { rows: [ips] } = await db.query(`SELECT i.id,i.nombre,i.nit,a.clinico FROM ips_accesos a
                JOIN ips_entidades i ON i.id=a.ips_id JOIN usuarios u ON u.id=a.usuario_id
                WHERE a.usuario_id=$1 AND a.activo AND i.activa AND u.rol_id=4 AND u.estado='ACTIVO'
                AND u.session_version=$2 AND (a.revocado_at IS NULL OR to_timestamp($3)>a.revocado_at)`,
            [actor.id, actor.sv, actor.iat]);
            if (!ips) fail("Se requiere una vinculación IPS activa.", 403);
            if (modulo === "afiliados" && !ips.clinico) fail("Se requiere una vinculación clínica activa.", 403);

            let result;
            if (modulo === "afiliados") {
                result = await consultarAfiliados(db, ips.id, { buscar, pagina, ...otros });
            } else if (modulo === "perfil") {
                const { rows } = await db.query(`SELECT nombre FROM eps_entidades WHERE id IN (${convenios}) ORDER BY nombre`, [ips.id]);
                result = { filas: [{ nombre: ips.nombre, nit: ips.nit, convenios: rows.map(row => row.nombre).join(", ") }] };
            } else if (modulo === "reportes") {
                const { rows } = await db.query(`SELECT d.estado,count(*)::int AS total
                    FROM dispensaciones_etapas d WHERE d.ips_id=$1 AND d.autorizacion_fecha IS NOT NULL
                    AND ($2::date IS NULL OR (d.autorizacion_fecha AT TIME ZONE 'America/Bogota')::date >= $2)
                    AND ($3::date IS NULL OR (d.autorizacion_fecha AT TIME ZONE 'America/Bogota')::date <= $3)
                    GROUP BY d.estado ORDER BY d.estado`, [ips.id, desde || null, hasta || null]);
                result = { filas: rows };
            } else {
                const { rows } = await db.query(`${consultas[modulo]} LIMIT 26 OFFSET $3`, [ips.id, buscar.trim(), (Number(pagina) - 1) * 25]);
                result = { filas: rows.slice(0, 25), siguiente: rows.length > 25 };
            }
            await db.query("COMMIT");
            return result;
        } catch (error) {
            await db.query("ROLLBACK");
            throw error;
        } finally {
            db.release();
        }
    };
}

module.exports = { crearConsultaIps };
