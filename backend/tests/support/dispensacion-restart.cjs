const express = require("express");
const { Pool } = require("pg");
const { createRouter } = require("../../src/routes/dispensacion.routes");
const { createDispensacion } = require("../../src/services/dispensacion.service");

const port = Number(process.argv[2]);
const database = new Pool({ host: "127.0.0.1", port, user: "saludclick_test", database: "saludclick_dispensacion_test" });
const app = express();
app.use(createRouter({ service: createDispensacion(database), enabled: () => true }));
const server = app.listen(0, "127.0.0.1", () => process.send({ port: server.address().port, pid: process.pid }));

process.once("message", () => {
    server.close(async () => {
        await database.end();
        process.disconnect();
    });
    server.closeAllConnections();
});
