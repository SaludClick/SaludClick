const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { scanBuffer } = require("../src/services/private-file-scanner.service");

async function temporaryRoot() {
    return fs.mkdtemp(path.join(os.tmpdir(), "saludclick-av-test-"));
}

test("ClamAV limpio borra el temporal privado luego del análisis", async t => {
    const root = await temporaryRoot();
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await scanBuffer(Buffer.from("fake pdf"), ".pdf", { root, runner: async file => {
        assert.equal((await fs.readFile(file)).toString(), "fake pdf");
        return 0;
    }});
    assert.deepEqual(await fs.readdir(path.join(root, "quarantine")), []);
});

test("ClamAV infectado conserva el archivo en cuarentena y lo rechaza", async t => {
    const root = await temporaryRoot();
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await assert.rejects(scanBuffer(Buffer.from("test"), ".pdf", { root, runner: async () => 1 }), error => error.status === 400);
    const [name] = await fs.readdir(path.join(root, "quarantine"));
    assert.match(name, /^[0-9a-f-]+\.pdf$/i);
    if (process.platform !== "win32") {
        assert.equal((await fs.stat(path.join(root, "quarantine", name))).mode & 0o777, 0o600);
    }
});

test("ClamAV no disponible conserva el archivo sin permitir su aceptación", async t => {
    const root = await temporaryRoot();
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await assert.rejects(scanBuffer(Buffer.from("test"), ".jpg", { root, runner: async () => { throw new Error("unavailable"); } }), error => error.status === 503);
    const [name] = await fs.readdir(path.join(root, "quarantine"));
    assert.match(name, /^[0-9a-f-]+\.unscanned$/i);
});
