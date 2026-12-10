const path = require('node:path');

const storage = require('./private-object-storage');
const extensions = {
    'application/pdf': '.pdf',
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp'
};

async function archivoPrivado(formula) {
    const name = formula.nombre_archivo;
    if (typeof name !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.(pdf|png|jpg|webp)$/i.test(name)
        || path.extname(name).toLowerCase() !== extensions[formula.tipo_mime]) return null;
    return storage.locate(name);
}

async function formulasDisponibles(formulas, { tolerarFallaAlmacenamiento = false } = {}) {
    const results = await Promise.all(formulas.map(async ({ nombre_archivo, ...formula }) => {
        try {
            return await archivoPrivado({ nombre_archivo, tipo_mime: formula.tipo_mime }) ? formula : null;
        } catch (error) {
            if (tolerarFallaAlmacenamiento && error.status === 503) return null;
            throw error;
        }
    }));
    return results.filter(Boolean);
}

module.exports = { archivoPrivado, formulasDisponibles };
