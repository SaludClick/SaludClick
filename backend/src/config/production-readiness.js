const path = require("node:path");
const fs = require("node:fs/promises");

function productionConfigurationErrors(env = process.env, root = path.resolve(__dirname, "../..")) {
    if (env.NODE_ENV !== "production") return [];
    const errors = [];
    if (!env.JWT_SECRET || Buffer.byteLength(env.JWT_SECRET, "utf8") < 32) {
        errors.push("JWT_SECRET debe contener al menos 32 bytes aleatorios.");
    }

    const origins = String(env.CORS_ORIGINS || "").split(",").map(value => value.trim()).filter(Boolean);
    if (!origins.length || origins.some(value => {
        try { const url = new URL(value); return url.protocol !== "https:" || url.origin !== value || url.username || url.password; }
        catch { return true; }
    })) errors.push("CORS_ORIGINS debe contener orígenes HTTPS explícitos y válidos.");

    const uploadDir = env.PRIVATE_UPLOADS_DIR;
    const publicDirs = [path.resolve(root, "../frontend/public"), path.resolve(root, "../frontend/dist")];
    if (!uploadDir || !path.isAbsolute(uploadDir) || publicDirs.some(dir => {
        const relative = path.relative(dir, path.resolve(uploadDir));
        return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
    })) errors.push("PRIVATE_UPLOADS_DIR debe ser una ruta absoluta fuera del directorio público.");

    try {
        const redis = new URL(env.REDIS_URL || "");
        if (!(["redis:", "rediss:"].includes(redis.protocol) && redis.hostname)) throw new Error();
    } catch { errors.push("REDIS_URL debe ser una URL redis:// o rediss:// válida."); }

    for (const [name, value] of [["CLAMSCAN_PATH", env.CLAMSCAN_PATH || "/usr/bin/clamscan"], ["CLAMAV_DB_DIR", env.CLAMAV_DB_DIR]]) {
        if (!value || !path.isAbsolute(value)) errors.push(`${name} debe ser una ruta absoluta.`);
    }
    const timeout = Number(env.CLAMAV_SCAN_TIMEOUT_MS || 30000);
    if (!Number.isInteger(timeout) || timeout < 1000 || timeout > 120000) errors.push("CLAMAV_SCAN_TIMEOUT_MS debe ser un entero entre 1000 y 120000.");

    if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(String(env.GOOGLE_CLIENT_ID || ""))) {
        errors.push("GOOGLE_CLIENT_ID debe ser el cliente OAuth de Google autorizado.");
    }
    if (!env.RECAPTCHA_SECRET_KEY || env.RECAPTCHA_SECRET_KEY.length < 20 || /\s/.test(env.RECAPTCHA_SECRET_KEY)) {
        errors.push("RECAPTCHA_SECRET_KEY debe estar configurada correctamente.");
    }
    const hostnames = String(env.RECAPTCHA_ALLOWED_HOSTNAMES || "").split(",").map(value => value.trim()).filter(Boolean);
    if (!hostnames.length || hostnames.some(host => !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(host))) {
        errors.push("RECAPTCHA_ALLOWED_HOSTNAMES debe listar hosts válidos sin protocolo.");
    }

    const smtpPort = Number(env.SMTP_PORT || 465);
    const smtpHostValid = typeof env.SMTP_HOST === "string" && /^[a-z0-9.-]+$/i.test(env.SMTP_HOST) && !env.SMTP_HOST.startsWith(".") && !env.SMTP_HOST.endsWith(".");
    if (!smtpHostValid || !Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535 ||
        !env.SMTP_USER || !env.SMTP_PASSWORD || !["true", "false"].includes(String(env.SMTP_SECURE || "true"))) {
        errors.push("SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER y SMTP_PASSWORD deben estar configurados correctamente.");
    }
    const from = env.MAIL_FROM || env.SMTP_USER || "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(from)) errors.push("MAIL_FROM o SMTP_USER debe ser un correo válido.");
    return errors;
}

async function verifyPrivateUploadsMount(env = process.env) {
    if (env.RENDER !== "true") return;
    const directory = path.resolve(env.PRIVATE_UPLOADS_DIR || "");
    if (directory !== "/var/data/saludclick") throw new Error("PRIVATE_UPLOADS_DIR debe usar el punto persistente /var/data/saludclick en Render.");
    const [target, parent] = await Promise.all([fs.stat(directory), fs.stat(path.dirname(directory))]);
    if (!target.isDirectory() || target.dev === parent.dev) throw new Error("PRIVATE_UPLOADS_DIR no está respaldado por el disco persistente de Render.");
    await fs.chmod(directory, 0o700);
}

module.exports = { productionConfigurationErrors, verifyPrivateUploadsMount };
