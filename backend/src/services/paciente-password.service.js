const bcrypt = require('bcrypt');
const { PublicError } = require('../utils/public-error');
const { validarPasswordPaciente } = require('../validators/auth.validator');

function error(status, message) {
    return Object.assign(new PublicError(message), { status });
}

async function cambiarPassword(user, input, pool = require('../config/database')) {
    const { actual, nueva, confirmacion } = input || {};
    if (typeof actual !== 'string' || !actual || Buffer.byteLength(actual) > 72) {
        throw error(400, 'Ingresa una contraseña actual válida.');
    }
    validarPasswordPaciente(nueva);
    if (nueva !== confirmacion) throw error(400, 'Las contraseñas nuevas no coinciden.');
    const connection = await pool.connect();
    try {
        await connection.query('BEGIN');
        const { rows: [account] } = await connection.query(
            "SELECT password, google_subject FROM usuarios WHERE id = $1 AND rol_id = 2 AND estado = 'ACTIVO' AND session_version = $2 FOR UPDATE",
            [user.id, user.sv]
        );
        if (!account) throw error(401, 'La sesión ya no está vigente.');
        if (account.google_subject && !/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(account.password || '')) {
            throw error(409, 'Esta cuenta usa Google y no tiene una contraseña local que puedas cambiar.');
        }
        if (!await bcrypt.compare(actual, account.password || '')) {
            throw error(403, 'La contraseña actual es incorrecta.');
        }
        if (await bcrypt.compare(nueva, account.password)) {
            throw error(400, 'La contraseña nueva debe ser distinta de la actual.');
        }
        const hash = await bcrypt.hash(nueva, 12);
        await connection.query(
            'UPDATE usuarios SET password = $2, session_version = session_version + 1, updated_at = NOW() WHERE id = $1',
            [user.id, hash]
        );
        await connection.query('DELETE FROM tokens_recuperacion WHERE usuario_id = $1', [user.id]);
        await connection.query('COMMIT');
    } catch (failure) {
        await connection.query('ROLLBACK');
        throw failure;
    } finally {
        connection.release();
    }
}

module.exports = { cambiarPassword };
