const { createHash } = require('node:crypto');
const { PDFDocument, PDFDict, PDFArray, PDFName, PDFStream } = require('pdf-lib');
const v = require('./administrative.validator');

const maxBytes = 5 * 1024 * 1024;
const activeNames = new Set([
    'JavaScript', 'JS', 'Launch', 'EmbeddedFiles', 'EmbeddedFile', 'RichMedia',
    'OpenAction', 'AA', 'SubmitForm', 'ImportData', 'GoToR', 'GoToE', 'XFA',
    'URI', 'Rendition', 'Movie', 'Sound', '3D', 'FileAttachment'
]);

async function validateContent(pdf) {
    const body = (Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf)).toString('latin1');
    const trailer = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(body);
    const xref = Number(trailer?.[1]);
    if (!/^%PDF-(?:1\.[0-7]|2\.0)(?:\r\n?|\n)/.test(body) || !trailer || xref < 9 ||
        xref >= trailer.index || !/^(?:xref\b|\d+\s+\d+\s+obj\b)/.test(body.slice(xref, xref + 80))) return false;
    try {
        const document = await PDFDocument.load(pdf, { throwOnInvalidObject: true, updateMetadata: false });
        const pending = document.context.enumerateIndirectObjects().map(([, object]) => object);
        while (pending.length) {
            const object = pending.pop();
            if (object instanceof PDFName && activeNames.has(object.decodeText())) return false;
            if (object instanceof PDFDict) {
                for (const [key, value] of object.entries()) pending.push(key, value);
            }
            if (object instanceof PDFArray) {
                for (let i = 0; i < object.size(); i++) pending.push(object.get(i));
            }
            if (object instanceof PDFStream) pending.push(object.dict);
        }
        return document.getPageCount() > 0;
    } catch {
        return false;
    }
}

async function solicitud(input) {
    const { nombre, contenido } = input?.documento || {};
    const datos = input?.datos;
    let normalizados = {};
    if (datos !== undefined) {
        const { password, estado, rol_id, ...campos } = v.altaCuenta(datos);
        normalizados = { ...campos, tipo_alta: datos.tipo_alta };
    }
    if (typeof nombre !== 'string' || nombre.length > 120 || !/\.pdf$/i.test(nombre) ||
        /[\p{C}/\\]/u.test(nombre) || typeof contenido !== 'string' ||
        contenido.length > 4 * Math.ceil(maxBytes / 3) || contenido.length % 4 !== 0 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(contenido)) v.fail('Adjunta un PDF de hasta 5 MB.');
    const pdf = Buffer.from(contenido, 'base64');
    if (pdf.length > maxBytes || !await validateContent(pdf)) {
        v.fail('El PDF no es válido o contiene funciones no admitidas.');
    }
    const huella = createHash('sha256').update(JSON.stringify([normalizados, nombre])).update(pdf).digest('hex');
    return { datos: normalizados, nombre, pdf, huella };
}

function datosAlta(datos) {
    const { cedula, tipo_documento, ...base } = datos;
    return v.altaCuenta(datos.tipo_alta === 'PACIENTE' ? { ...base, cedula, tipo_documento } : base);
}

module.exports = { solicitud, datosAlta, validateContent };
