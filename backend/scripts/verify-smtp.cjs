const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, "../.env"), quiet: true });
const nodemailer = require("nodemailer");

async function main() {
    const { SMTP_HOST, SMTP_USER, SMTP_PASSWORD } = process.env;
    const port = Number(process.env.SMTP_PORT || 465);
    const secure = String(process.env.SMTP_SECURE || "true").toLowerCase() === "true";
    if (!SMTP_HOST || !SMTP_USER || !SMTP_PASSWORD || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error("SMTP configuration is incomplete.");
    }
    const transport = nodemailer.createTransport({
        host: SMTP_HOST, port, secure,
        auth: { user: SMTP_USER, pass: SMTP_PASSWORD },
        connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000
    });
    try {
        await transport.verify();
        process.stdout.write("SMTP transport verified; no message sent.\n");
    } finally {
        transport.close();
    }
}

main().catch(error => {
    const code = /^[A-Z0-9_-]{1,32}$/i.test(String(error?.code || "")) ? error.code : "UNKNOWN";
    process.stderr.write(`SMTP verification failed (${code}); check the Render environment configuration.\n`);
    process.exitCode = 1;
});
