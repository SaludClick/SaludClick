const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const helmet = require("helmet");

function inlineScriptHashes() {
    const roots = [
        path.resolve(__dirname, "../../../frontend/dist"),
        path.resolve(__dirname, "../../../frontend/public")
    ];
    const hashes = new Set();
    const visit = directory => {
        if (!fs.existsSync(directory)) return;
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            const file = path.join(directory, entry.name);
            if (entry.isDirectory()) visit(file);
            else if (entry.isFile() && entry.name.endsWith(".html")) {
                const html = fs.readFileSync(file, "utf8");
                for (const match of html.matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
                    const body = match[1];
                    if (body.trim()) hashes.add(`'sha256-${crypto.createHash("sha256").update(body).digest("base64")}'`);
                }
            }
        }
    };
    visit(roots.find(fs.existsSync) || roots[1]);
    return [...hashes];
}

module.exports = helmet({
    contentSecurityPolicy: {
        useDefaults: false,
        directives: {
            defaultSrc: ["'self'"],
            baseUri: ["'none'"],
            frameAncestors: ["'self'"],
            objectSrc: ["'none'"],
            scriptSrc: ["'self'", ...inlineScriptHashes(), "https://accounts.google.com", "https://www.google.com", "https://www.gstatic.com", "https://cdn.jsdelivr.net", "https://cdnjs.cloudflare.com"],
            scriptSrcAttr: ["'none'"],
            styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", "https://cdn.jsdelivr.net", "https://cdnjs.cloudflare.com"],
            fontSrc: ["'self'", "data:", "https://fonts.gstatic.com", "https://cdnjs.cloudflare.com"],
            imgSrc: ["'self'", "data:", "blob:", "https:"],
            connectSrc: ["'self'", "https:", "wss:"],
            frameSrc: ["'self'", "https://accounts.google.com", "https://www.google.com", "https://www.gstatic.com", "https://recaptcha.google.com", "blob:"],
            workerSrc: ["'self'", "blob:"],
            formAction: ["'self'", "https://accounts.google.com"]
        }
    },
    crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
    crossOriginResourcePolicy: false,
    strictTransportSecurity: process.env.NODE_ENV === "production"
        ? { maxAge: 15552000, includeSubDomains: false }
        : false,
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },
    xFrameOptions: { action: "sameorigin" }
});
