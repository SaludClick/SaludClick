const http = require("node:http");
const { createHash, timingSafeEqual } = require("node:crypto");
const { scanBuffer } = require("../src/services/private-file-scanner.service");

const token = process.env.PRIVATE_SCAN_TOKEN;
if (!/^[a-f0-9]{64}$/i.test(token || "") || process.env.PRIVATE_SCAN_URL) {
    throw new Error("Configura PRIVATE_SCAN_TOKEN y deja PRIVATE_SCAN_URL vacío en el escáner.");
}
process.env.PRIVATE_SCANNER_WORKER = "true";
const authorization = Buffer.from(`Bearer ${token}`);
const maxBytes = 5 * 1024 * 1024;
let busy = false;

const server = http.createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const supplied = Buffer.from(req.headers.authorization || "");
    const size = Number(req.headers["content-length"]);
    if (req.method !== "POST" || req.url !== "/scan") return res.writeHead(404).end();
    if (supplied.length !== authorization.length || !timingSafeEqual(supplied, authorization)) return res.writeHead(401).end();
    if (!Number.isInteger(size) || size < 1 || size > maxBytes) return res.writeHead(413).end();
    if (busy) return res.writeHead(503).end();
    busy = true;
    try {
        const buffer = Buffer.alloc(size);
        let offset = 0;
        for await (const chunk of req) {
            if (offset + chunk.length > size) return res.writeHead(413).end();
            offset += chunk.copy(buffer, offset);
        }
        if (offset !== size) return res.writeHead(400).end();
        const digest = createHash("sha256").update(buffer).digest("hex");
        await scanBuffer(buffer).catch(error => {
            if (error.status !== 400) throw error;
            res.writeHead(422, { "X-Scan-SHA256": digest }).end();
        });
        if (!res.writableEnded) res.writeHead(204, { "X-Scan-SHA256": digest }).end();
    } catch {
        if (!res.writableEnded) res.writeHead(503).end();
    } finally {
        busy = false;
    }
});
server.requestTimeout = 15000;
server.headersTimeout = 10000;
server.listen(Number(process.env.PORT || 10000), "0.0.0.0");
