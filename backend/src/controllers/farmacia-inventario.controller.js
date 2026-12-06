const { error } = require('./farmacia-operacion.controller');
const { createInventoryService } = require('../services/farmacia-inventario.service');
const stock = require('../config/farmacia-stock');

async function responder(req, res, operation) {
    res.set('Cache-Control', 'no-store');
    try {
        if (req.path.startsWith('/existencias')) stock.disponible();
        await operation(createInventoryService(), req.farmacia.id);
    } catch (e) {
        error(res, e);
    }
}

module.exports = {
    listar(req, res) {
        return responder(req, res, async (service, id) => res.json({ ok: true, ...await service.listar(id, req.query) }));
    },
    exportar(req, res) {
        return responder(req, res, async (service, id) => {
            const buffer = await service.exportar(id, req.query);
            res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
            res.attachment(`Inventario_SaludClick_${new Date().toISOString().slice(0, 10)}.xlsx`);
            res.send(buffer);
        });
    }
};
