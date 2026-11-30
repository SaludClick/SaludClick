const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const uploadDir = require("../config/formulas-privadas");

function scanError(status) {
    return Object.assign(new Error(status === 400
        ? "El archivo fue rechazado por el análisis de seguridad."
        : "No se pudo verificar el archivo. Inténtalo más tarde."), { status });
}

function runClamScan(file, {
    spawnProcess = spawn,
    binary = process.env.CLAMSCAN_PATH || (process.platform === "win32" ? "clamscan" : "/usr/bin/clamscan"),
    databaseDir = process.env.CLAMAV_DB_DIR,
    timeout = Number(process.env.CLAMAV_SCAN_TIMEOUT_MS || 30000)
} = {}) {
    return new Promise((resolve, reject) => {
        const args = ["--no-summary", "--infected"];
        if (databaseDir) args.push(`--database=${databaseDir}`);
        args.push(file);
        let settled = false;
        const child = spawnProcess(binary, args, { stdio: ["ignore", "ignore", "ignore"], windowsHide: true });
        const timer = setTimeout(() => {
            child.kill("SIGKILL");
            finish(new Error("ClamAV scan timed out."));
        }, timeout);
        const finish = (error, code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (error) reject(error);
            else resolve(code);
        };
        child.once("error", error => finish(error));
        child.once("close", code => finish(null, code));
    });
}

async function scanBuffer(buffer, extension = ".bin", {
    root = uploadDir,
    runner = runClamScan,
    fsPromises = fs,
    uuid = crypto.randomUUID
} = {}) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw scanError(400);
    const ext = /^\.[a-z0-9]{1,8}$/i.test(extension) ? extension.toLowerCase() : ".bin";
    const quarantine = path.join(root, "quarantine");
    await fsPromises.mkdir(root, { recursive: true, mode: 0o700 });
    await fsPromises.chmod(root, 0o700);
    await fsPromises.mkdir(quarantine, { recursive: true, mode: 0o700 });
    await fsPromises.chmod(quarantine, 0o700);
    const staged = path.join(quarantine, `${uuid()}.scan`);
    try { await fsPromises.writeFile(staged, buffer, { flag: "wx", mode: 0o600 }); }
    catch { throw scanError(503); }

    let result;
    try { result = await runner(staged); }
    catch {
        await fsPromises.rename(staged, path.join(quarantine, `${uuid()}.unscanned`)).catch(() => {});
        throw scanError(503);
    }
    if (result === 0) {
        await fsPromises.unlink(staged);
        return true;
    }
    await fsPromises.rename(staged, path.join(quarantine, `${uuid()}${result === 1 ? ext : ".unscanned"}`)).catch(() => {});
    throw scanError(result === 1 ? 400 : 503);
}

module.exports = { scanBuffer, runClamScan };
