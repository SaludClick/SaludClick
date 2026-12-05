import { apiFetch } from './api.js';

export const documentTypes = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
export const formulaBlob = id => apiFetch('/api/formulas/' + id, {cache: 'no-store'}, 'blob');

function documentUrl(blob) {
    if (!documentTypes.has(blob.type)) throw new Error('El archivo no tiene un formato de visualización permitido.');
    const url = URL.createObjectURL(blob);
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    return url;
}

export async function previewDocument(load) {
    const preview = window.open('about:blank', '_blank');
    if (!preview) throw new Error('Permite las ventanas emergentes para abrir el documento.');
    preview.opener = null;
    try {
        preview.location.replace(documentUrl(await load()));
    } catch (error) {
        preview.close();
        throw error;
    }
}

export async function downloadDocument(id, name) {
    const blob = await apiFetch('/api/formulas/' + id + '?descarga=1', {cache: 'no-store'}, 'blob');
    if (!blob.size) throw new Error('El documento original está vacío.');
    const link = document.createElement('a');
    link.href = documentUrl(blob);
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
}
