const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const { createHash } = require("node:crypto");
const { fail, text } = require("../validators/administrative.validator");

const audience = "saludclick:domiciliario:correo";
const fields = "id,nombre,apellido,correo,telefono,rol_id,estado";
const hasPassword = account => /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(account.password || "");

function createCourierProfile({ tx, one, miembroFarmacia, campos,
    sendMail = (...args) => require("./auth.service").enviarCorreoCuenta(...args) }) {
    async function cuenta(db, actor) {
        if ((actor.rol_id ?? actor.rol) !== 5) fail("Operación no autorizada.", 403);
        const account = await one(db, `SELECT ${fields},password,google_subject FROM usuarios
            WHERE id=$1 AND rol_id=5 AND estado='ACTIVO' AND session_version=$2 FOR UPDATE`, [actor.id, actor.sv]);
        if (!account) fail("La sesión no está vigente.", 401);
        if ((await miembroFarmacia(db, actor.id))?.perfil !== "DOMICILIARIO") fail("Membresía no vigente.", 403);
        return account;
    }

    function perfil({ password, google_subject, ...account }) {
        return { ...account, password_local: hasPassword({ password }) };
    }

    async function validarActual(actual, account) {
        if (typeof actual !== "string" || !actual || Buffer.byteLength(actual) > 72) {
            fail("Ingresa tu contraseña actual.");
        }
        if (!await bcrypt.compare(actual, account.password)) fail("La contraseña actual es incorrecta.", 403);
    }

    async function revocar(db, actor) {
        await db.query("DELETE FROM tokens_recuperacion WHERE usuario_id=$1", [actor.id]);
    }

    async function correoDisponible(db, account, correo) {
        if (correo === account.correo.toLowerCase()) fail("El correo nuevo debe ser distinto del actual.");
        if (await one(db, "SELECT 1 FROM usuarios WHERE lower(correo)=$1 AND id<>$2", [correo, account.id])) {
            fail("Ese correo no está disponible.", 409);
        }
    }

    return {
        consultar: actor => tx(async db => perfil(await cuenta(db, actor))),
        actualizar(actor, input) {
            campos(input, ["nombre", "apellido", "telefono"]);
            const nombre = text(input.nombre, "Nombres", 100);
            const apellido = text(input.apellido, "Apellidos", 100);
            const telefono = text(input.telefono, "Teléfono", 20, false);
            if ([nombre, apellido, telefono].some(value => /[\p{C}]/u.test(value)) ||
                (telefono && (!/^\+?[\d ()-]+$/.test(telefono) || !/\d/.test(telefono)))) fail("Revisa los datos de contacto.");
            return tx(async db => {
                const account = await cuenta(db, actor);
                const saved = await one(db, `UPDATE usuarios SET nombre=$2,apellido=$3,telefono=$4,updated_at=now()
                    WHERE id=$1 RETURNING ${fields}`, [account.id, nombre, apellido, telefono || null]);
                return { ...saved, password_local: hasPassword(account) };
            });
        },
        solicitarCorreo(actor, input) {
            campos(input, ["correo", "actual"]);
            const correo = text(input.correo, "Correo", 150).toLowerCase();
            if (!/^[a-z0-9._%+-]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(correo)) {
                fail("Correo inválido.");
            }
            return tx(async db => {
                const account = await cuenta(db, actor);
                if (hasPassword(account)) await validarActual(input.actual, account);
                else if (!account.google_subject) fail("La cuenta no tiene un método válido para solicitar el cambio.", 409);
                await correoDisponible(db, account, correo);
                return jwt.sign({ correo, anterior: account.correo, sv: actor.sv }, process.env.JWT_SECRET,
                    { algorithm: "HS256", audience, subject: String(actor.id), expiresIn: "10m" });
            }).then(async codigo => {
                try {
                    await sendMail({ to: correo, subject: "Verifica tu nuevo correo en SaludClick",
                        text: "Pega este código en Mi perfil de SaludClick. Caduca en 10 minutos.\n\n" + codigo },
                    createHash("sha256").update(codigo).digest("hex"));
                } catch {
                    fail("No se pudo enviar el código. Inténtalo más tarde.", 503);
                }
                return { mensaje: "Enviamos un código al nuevo correo. Pégalo aquí para confirmar el cambio." };
            });
        },
        confirmarCorreo(actor, input) {
            campos(input, ["codigo"]);
            const codigo = text(input.codigo, "Código", 1500);
            return tx(async db => {
                const account = await cuenta(db, actor);
                let claims;
                try {
                    claims = jwt.verify(codigo, process.env.JWT_SECRET, {
                        algorithms: ["HS256"], audience, subject: String(actor.id)
                    });
                } catch { fail("El código no es válido o venció.", 409); }
                if (claims.sv !== actor.sv || claims.anterior !== account.correo) fail("El código ya no está vigente.", 409);
                await correoDisponible(db, account, claims.correo);
                await db.query(`UPDATE usuarios SET correo=$2,correo_verificado_at=clock_timestamp(),
                    session_version=session_version+1,updated_at=now() WHERE id=$1`, [account.id, claims.correo]);
                await revocar(db, actor);
                return { mensaje: "Correo verificado y actualizado. Vuelve a iniciar sesión con tu nuevo correo." };
            });
        },
        cambiarPassword(actor, input) {
            campos(input, ["actual", "nueva", "confirmacion"]);
            if (typeof input.nueva !== "string" || input.nueva.length < 12 || Buffer.byteLength(input.nueva) > 72) {
                fail("Usa una contraseña nueva de al menos 12 caracteres y máximo 72 bytes.");
            }
            if (input.nueva !== input.confirmacion) fail("Las contraseñas nuevas no coinciden.");
            return tx(async db => {
                const account = await cuenta(db, actor);
                if (!hasPassword(account)) fail("Esta cuenta no tiene una contraseña local que puedas cambiar.", 409);
                await validarActual(input.actual, account);
                if (await bcrypt.compare(input.nueva, account.password)) fail("La contraseña nueva debe ser distinta de la actual.");
                const hash = await bcrypt.hash(input.nueva, 12);
                await db.query(`UPDATE usuarios SET password=$2,session_version=session_version+1,
                    updated_at=now() WHERE id=$1`, [account.id, hash]);
                await revocar(db, actor);
                return { mensaje: "Contraseña actualizada. Vuelve a iniciar sesión." };
            });
        }
    };
}

module.exports = { createCourierProfile };
