const fs = require('node:fs/promises');
const path = require('node:path');
const root = require('../config/formulas-privadas');

const remote = () => Boolean(process.env.PRIVATE_STORAGE_URL);
const maxBytes = 5 * 1024 * 1024;

function validName(name) {
    return typeof name === 'string' && /^[a-z0-9][a-z0-9._-]{0,254}$/i.test(name);
}

function assertName(name) {
    if (!validName(name)) throw Object.assign(new Error('Archivo no disponible.'), { code: 'ENOENT' });
}

async function request(method, name, buffer, mime) {
    assertName(name);
    const endpoint = new URL(process.env.PRIVATE_STORAGE_URL);
    if (endpoint.protocol !== 'https:' || !/^\w+\.supabase\.co$/.test(endpoint.hostname) || endpoint.origin !== process.env.PRIVATE_STORAGE_URL) {
        throw new Error('URL de almacenamiento inválida.');
    }
    const bucket = encodeURIComponent(process.env.PRIVATE_STORAGE_BUCKET);
    const access = method === 'HEAD' ? 'info/authenticated/' : method === 'GET' ? 'authenticated/' : '';
    const response = await fetch(`${endpoint.origin}/storage/v1/object/${access}${bucket}/${encodeURIComponent(name)}`, {
        method, body: buffer, redirect: 'error',
        signal: AbortSignal.timeout(15000),
        headers: {
            apikey: process.env.PRIVATE_STORAGE_KEY,
            ...(buffer && { 'Content-Type': mime, 'x-upsert': 'false' })
        }
    }).catch(() => null);
    if (response?.ok) return response;
    const missing = response?.status === 404;
    await response?.body?.cancel();
    throw Object.assign(new Error('Archivo privado no disponible.'), missing ? { code: 'ENOENT', status: 404 } : { status: 503 });
}

async function locate(name) {
    if (!validName(name)) return null;
    try {
        if (remote()) {
            await request('HEAD', name);
            return name;
        }
        const directory = await fs.realpath(root);
        const file = path.join(directory, name);
        return await fs.realpath(file) === file && (await fs.stat(file)).isFile() ? file : null;
    } catch (error) {
        if (['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) return null;
        throw error;
    }
}

async function read(file) {
    if (!remote()) return fs.readFile(file);
    const response = await request('GET', file);
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
        size += chunk.length;
        if (size > maxBytes) throw Object.assign(new Error('Archivo privado inválido.'), { status: 503 });
        chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
}

async function write(name, bytes, mime) {
    assertName(name);
    if (remote()) {
        const response = await request('POST', name, bytes, mime);
        await response.body?.cancel();
        return;
    }
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    const file = path.join(root, name);
    const handle = await fs.open(file, 'wx', 0o600);
    try {
        try { await handle.writeFile(bytes); }
        finally { await handle.close(); }
    } catch (error) {
        await fs.unlink(file).catch(() => {});
        throw error;
    }
}

async function remove(name) {
    assertName(name);
    if (remote()) {
        const response = await request('DELETE', name);
        await response.body?.cancel();
        return;
    }
    await fs.unlink(path.join(root, name));
}

async function send(req, res, file) {
    const buffer = await read(file);
    res.set('Accept-Ranges', 'bytes');
    const ranges = req.range(buffer.length);
    if (ranges === -1) {
        res.set('Content-Range', `bytes */${buffer.length}`);
        return res.status(416).end();
    }
    if (ranges?.type === 'bytes' && ranges.length === 1) {
        const [{ start, end }] = ranges;
        res.set('Content-Range', `bytes ${start}-${end}/${buffer.length}`);
        return res.status(206).send(buffer.subarray(start, end + 1));
    }
    return res.send(buffer);
}

module.exports = { remote, locate, read, write, remove, send };
