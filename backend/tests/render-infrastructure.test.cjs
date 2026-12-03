const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { productionConfigurationErrors, verifyPrivateStorage } = require("../src/config/production-readiness");
const storage = require("../src/services/private-object-storage");
const { scanBuffer } = require("../src/services/private-file-scanner.service");

const env = {
    NODE_ENV: "production", RENDER: "true",
    JWT_SECRET: "x".repeat(48),
    DATABASE_URL: "postgresql://test:test@database.example/salud",
    FRONTEND_URL: "https://saludclick.vercel.app",
    CORS_ORIGINS: "https://saludclick.vercel.app",
    REDIS_URL: "redis://internal",
    GOOGLE_CLIENT_ID: "test.apps.googleusercontent.com",
    RECAPTCHA_SECRET_KEY: "x".repeat(24),
    RECAPTCHA_ALLOWED_HOSTNAMES: "saludclick.vercel.app",
    PRIVATE_STORAGE_URL: "https://testproject.supabase.co",
    PRIVATE_STORAGE_BUCKET: "saludclick-privado",
    PRIVATE_STORAGE_KEY: `sb_secret_${"x".repeat(24)}`,
    PRIVATE_SCAN_URL: "https://scanner.example/scan",
    PRIVATE_SCAN_TOKEN: "a".repeat(64),
    RESEND_API_KEY: "re_test", RESEND_FROM: "test@example.com"
};

test("Render exige Storage y correo por API y valida el escáner si se configura", async t => {
    assert.deepEqual(productionConfigurationErrors(env), []);
    assert.deepEqual(productionConfigurationErrors({ ...env, PRIVATE_SCAN_URL: "", PRIVATE_SCAN_TOKEN: "" }), []);
    assert.match(productionConfigurationErrors({ ...env, PRIVATE_SCAN_URL: "" }).join(), /PRIVATE_SCAN_URL/);
    assert.match(productionConfigurationErrors({ ...env, PRIVATE_SCAN_TOKEN: "" }).join(), /PRIVATE_SCAN_TOKEN/);
    assert.match(productionConfigurationErrors({ ...env, PRIVATE_SCAN_URL: "http://scanner.example/scan" }).join(), /PRIVATE_SCAN_URL/);
    assert.match(productionConfigurationErrors({ ...env, PRIVATE_STORAGE_KEY: "", RESEND_API_KEY: "" }).join(), /PRIVATE_STORAGE_KEY.*RESEND_API_KEY/);
    const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ public: true }));
    await assert.rejects(verifyPrivateStorage(env), /privado/);
    fetch.mock.mockImplementation(async () => Response.json({ public: false }));
    await verifyPrivateStorage(env);
});

test("Render sin escáner rechaza archivos sin intentar guardarlos ni analizarlos", async t => {
    const values = { RENDER: "true", PRIVATE_SCAN_URL: "", PRIVATE_SCANNER_WORKER: "" };
    for (const [name, value] of Object.entries(values)) {
        const previous = process.env[name];
        process.env[name] = value;
        t.after(() => previous === undefined ? delete process.env[name] : process.env[name] = previous);
    }
    const runner = t.mock.fn();
    const mkdir = t.mock.fn();
    await assert.rejects(scanBuffer(Buffer.from("PDF ficticio"), ".pdf", { runner, fsPromises: { mkdir } }),
        { status: 503, message: /carga de archivos está deshabilitada/ });
    assert.equal(runner.mock.callCount(), 0);
    assert.equal(mkdir.mock.callCount(), 0);
});

test("Storage conserva los nombres y usa operaciones autenticadas", async t => {
    for (const key of ["PRIVATE_STORAGE_URL", "PRIVATE_STORAGE_BUCKET", "PRIVATE_STORAGE_KEY"]) {
        const previous = process.env[key];
        process.env[key] = env[key];
        t.after(() => previous === undefined ? delete process.env[key] : process.env[key] = previous);
    }
    const data = Buffer.from("documento sintético");
    const name = "original.pdf";
    const requests = t.mock.method(globalThis, "fetch", async (_url, options) =>
        options.method === "GET" ? new Response(data) : new Response(null, { status: 200 }));
    await storage.write(name, data, "application/pdf");
    assert.equal(await storage.locate(name), name);
    assert.deepEqual(await storage.read(name), data);
    await storage.remove(name);
    assert.equal(await storage.locate("../original.pdf"), null);
    assert.deepEqual(requests.mock.calls.map(call => new URL(call.arguments[0]).pathname), [
        "/storage/v1/object/saludclick-privado/original.pdf",
        "/storage/v1/object/info/authenticated/saludclick-privado/original.pdf",
        "/storage/v1/object/authenticated/saludclick-privado/original.pdf",
        "/storage/v1/object/saludclick-privado/original.pdf"
    ]);
    assert.ok(requests.mock.calls.every(call => call.arguments[1].headers.apikey === env.PRIVATE_STORAGE_KEY));
});

test("el escáner remoto solo acepta un resultado limpio ligado al contenido", async t => {
    for (const key of ["PRIVATE_SCAN_URL", "PRIVATE_SCAN_TOKEN"]) {
        const previous = process.env[key];
        process.env[key] = env[key];
        t.after(() => previous === undefined ? delete process.env[key] : process.env[key] = previous);
    }
    const bytes = Buffer.from("contenido sintético");
    const digest = createHash("sha256").update(bytes).digest("hex");
    const mock = t.mock.method(globalThis, "fetch", async (_url, options) => {
        assert.deepEqual(options.body, bytes);
        assert.equal(options.redirect, "error");
        return new Response(null, { status: 204, headers: { "X-Scan-SHA256": digest } });
    });
    assert.equal(await scanBuffer(bytes), true);
    mock.mock.mockImplementation(async () => new Response(null, { status: 422, headers: { "X-Scan-SHA256": digest } }));
    await assert.rejects(scanBuffer(bytes), { status: 400 });
    mock.mock.mockImplementation(async () => new Response(null, { status: 204 }));
    await assert.rejects(scanBuffer(bytes), { status: 503 });
    mock.mock.mockImplementation(async () => { throw new Error("offline"); });
    await assert.rejects(scanBuffer(bytes), { status: 503 });
});
