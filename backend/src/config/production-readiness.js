const path = require("node:path");
const fs = require("node:fs/promises");
const { validarUrlActivacion } = require("./activation-url");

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

    const render = env.RENDER === "true";
    if (render) {
        try {
            const database = new URL(env.DATABASE_URL);
            if (!["postgres:", "postgresql:"].includes(database.protocol) || !database.hostname || database.pathname.length < 2) throw new Error();
        } catch { errors.push("DATABASE_URL debe usar la conexión PostgreSQL de Neon existente."); }
    }
    const cloudStorage = render || Boolean(env.PRIVATE_STORAGE_URL);
    if (cloudStorage) {
        if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(env.PRIVATE_STORAGE_URL || "")) errors.push("PRIVATE_STORAGE_URL debe ser el origen HTTPS del proyecto Supabase.");
        if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(env.PRIVATE_STORAGE_BUCKET || "")) errors.push("PRIVATE_STORAGE_BUCKET debe identificar el bucket privado.");
        if (!/^sb_secret_[A-Za-z0-9_-]{20,}$/.test(env.PRIVATE_STORAGE_KEY || "")) errors.push("PRIVATE_STORAGE_KEY debe ser una clave sb_secret de Supabase.");
    }
    if (render || env.FRONTEND_URL) {
        try {
            if (!origins.includes(validarUrlActivacion(env).origin)) throw new Error();
        } catch { errors.push("FRONTEND_URL debe ser una URL HTTPS incluida en CORS_ORIGINS."); }
    }
    const uploadDir = env.PRIVATE_UPLOADS_DIR;
    const publicDirs = [path.resolve(root, "../frontend/public"), path.resolve(root, "../frontend/dist")];
    if (!cloudStorage && (!uploadDir || !path.isAbsolute(uploadDir) || publicDirs.some(dir => {
        const relative = path.relative(dir, path.resolve(uploadDir));
        return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
    }))) errors.push("PRIVATE_UPLOADS_DIR debe ser una ruta absoluta fuera del directorio público.");

    try {
        const redis = new URL(env.REDIS_URL || "");
        if (!(["redis:", "rediss:"].includes(redis.protocol) && redis.hostname)) throw new Error();
    } catch { errors.push("REDIS_URL debe ser una URL redis:// o rediss:// válida."); }

    if (env.PRIVATE_SCAN_URL || env.PRIVATE_SCAN_TOKEN) {
        try {
            const url = new URL(env.PRIVATE_SCAN_URL);
            if (url.protocol !== "https:" || url.pathname !== "/scan" || url.username || url.password || url.search || url.hash) throw new Error();
        } catch { errors.push("PRIVATE_SCAN_URL debe ser una URL HTTPS terminada en /scan."); }
        if (!/^[a-f0-9]{64}$/i.test(env.PRIVATE_SCAN_TOKEN || "")) errors.push("PRIVATE_SCAN_TOKEN debe tener 64 caracteres hexadecimales.");
    } else if (!render) {
        for (const [name, value] of [["CLAMSCAN_PATH", env.CLAMSCAN_PATH || "/usr/bin/clamscan"], ["CLAMAV_DB_DIR", env.CLAMAV_DB_DIR]]) {
            if (!value || !path.isAbsolute(value)) errors.push(`${name} debe ser una ruta absoluta.`);
        }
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

    if (render || env.RESEND_API_KEY || env.RESEND_FROM) {
        if (!/^re_[A-Za-z0-9_-]+$/.test(env.RESEND_API_KEY || "")) errors.push("RESEND_API_KEY debe contener la clave de envío de Resend.");
        if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(env.RESEND_FROM || "")) errors.push("RESEND_FROM debe ser un correo del dominio verificado.");
        return errors;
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

async function verifyPrivateStorage(env = process.env) {
    if (env.NODE_ENV !== "production") return;
    if (!env.PRIVATE_STORAGE_URL) {
        await fs.mkdir(env.PRIVATE_UPLOADS_DIR, { recursive: true, mode: 0o700 });
        await fs.chmod(env.PRIVATE_UPLOADS_DIR, 0o700);
        return;
    }
    const response = await fetch(`${env.PRIVATE_STORAGE_URL}/storage/v1/bucket/${encodeURIComponent(env.PRIVATE_STORAGE_BUCKET)}`, {
        headers: { apikey: env.PRIVATE_STORAGE_KEY },
        redirect: "error",
        signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Almacenamiento privado inaccesible.");
    }
    if ((await response.json()).public !== false) throw new Error("El bucket debe ser privado.");
}

module.exports = { productionConfigurationErrors, verifyPrivateStorage };
