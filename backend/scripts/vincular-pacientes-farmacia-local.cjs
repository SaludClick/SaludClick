const path = require('node:path');
const { linkPatients } = require('../src/repositories/administrative-patient-link.repository');

async function main() {
    require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
    const actor = Number(process.argv[2]);
    const url = new URL(process.env.DATABASE_URL);
    if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
        throw new Error('La reparación solo admite una base SaludClick local.');
    }
    if (!Number.isSafeInteger(actor) || actor < 1 || actor > 2147483647) {
        throw new Error('Indica el ID de un administrador local activo como argumento.');
    }

    const pool = require('../src/config/database');
    const prisma = require('../src/config/prisma');
    try {
        const count = await prisma.$transaction(async db => {
            const admins = await db.$queryRawUnsafe(
                "SELECT id FROM usuarios WHERE id=$1 AND rol_id=1 AND estado='ACTIVO' FOR SHARE", actor);
            if (admins.length !== 1) throw new Error('El administrador local no está activo.');
            return linkPatients(db, actor, null);
        }, { isolationLevel: 'Serializable', timeout: 60000 });
        console.log(`Cuentas vinculadas: ${count}`);
    } finally {
        await prisma.$disconnect();
        if (!pool.ending) await pool.end();
        await require('../src/config/eps-prisma').cerrarConexionEPS();
    }
}

main().catch(error => {
    console.error('No se completó la reparación local.', error.code || error.codigo || error.message);
    process.exitCode = 1;
});
