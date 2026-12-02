const crypto = require("crypto");

const orderRepository = require("../repositories/order.repository");

async function solicitarFormula(usuarioId, input, key) {
    require('../config/farmacia-solicitudes').disponibles();
    const file = input.formulaPdf;
    const solicitudId = input.solicitudId;
    if (solicitudId != null && (!Number.isSafeInteger(solicitudId) || solicitudId < 1 || solicitudId > 2147483647)) {
        throw serviceError('Selecciona una solicitud válida.');
    }
    if (Object.keys(input).some(field => !['formulaPdf','solicitudId'].includes(field)) || !file || typeof file.nombre !== 'string' ||
        !/\.pdf$/i.test(file.nombre) || file.nombre.length > 180 || /[\p{C}/\\]/u.test(file.nombre) ||
        typeof file.contenido !== 'string' || file.contenido.length > 6990508 ||
        file.contenido.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(file.contenido)) {
        throw serviceError('Adjunta únicamente una fórmula médica en PDF de hasta 5 MB.');
    }
    const pdf = Buffer.from(file.contenido, 'base64');
    if (pdf.length > 5 * 1024 * 1024 || !await require('../validators/vitalix-identidad.validator').validateContent(pdf)) {
        throw serviceError('La fórmula PDF no es válida o supera 5 MB.');
    }
    if (process.env.NODE_ENV === 'production' || process.env.CLAMSCAN_PATH) {
        await require('./private-file-scanner.service').scanBuffer(pdf, '.pdf');
    }
    const hash = crypto.createHash('sha256').update(JSON.stringify(['formulaPdf', file.nombre])).update(pdf).digest('hex');
    return orderRepository.crearSolicitudFormula(usuarioId, key.toLowerCase(), hash, file.nombre, pdf, solicitudId);
}

function serviceError(message, status = 400) {
    return Object.assign(new Error(message), { status });
}

// =================================================
// LIMPIAR ITEMS
// =================================================

function limpiarItems(items) {
    if (
        !Array.isArray(items) ||
        !items.length ||
        items.length > 50
    ) {
        throw serviceError(
            "El pedido debe contener al menos un medicamento."
        );
    }

    const vistos = new Set();

    return items.map((item) => {
        const medicamento_id = Number(
            item.id ?? item.medicamento_id
        );

        const cantidad = Number(item.cantidad);

        if (
            !Number.isInteger(medicamento_id) ||
            medicamento_id < 1 ||
            !Number.isInteger(cantidad) ||
            cantidad < 1 ||
            cantidad > 99
        ) {
            throw serviceError(
                "Los medicamentos o cantidades del pedido no son válidos."
            );
        }

        if (vistos.has(medicamento_id)) {
            throw serviceError(
                "No se permiten medicamentos duplicados en el pedido."
            );
        }

        vistos.add(medicamento_id);

        return {
            medicamento_id,
            cantidad
        };
    });
}

// =================================================
// SIMULAR PAGO
// =================================================

function simularPago({
    numero,
    vencimiento,
    cvv,
    titular
}) {
    const digits = String(numero || "")
        .replace(/\D/g, "");

    const exp = String(vencimiento || "").trim();

    const security = String(cvv || "").trim();

    if (
        !titular ||
        !/^\d{16}$/.test(digits) ||
        !/^\d{2}\/\d{2}$/.test(exp) ||
        !/^\d{3,4}$/.test(security)
    ) {
        throw serviceError(
            "Completa los datos de la tarjeta de prueba correctamente."
        );
    }

    const month = Number(exp.slice(0, 2));

    if (month < 1 || month > 12) {
        throw serviceError(
            "La fecha de vencimiento no es válida."
        );
    }

    // Pasarela 100% simulada.
    // Nunca se almacena el número completo ni el CVV.

    const approved =
        digits === "4242424242424242" ||
        digits === "5555555555554444";

    const marca =
        digits.startsWith("4")
            ? "VISA"
            : digits.startsWith("5")
                ? "MASTERCARD"
                : "TARJETA";

    if (!approved) {
        return {
            estado: "RECHAZADO",
            metodo: "TARJETA",
            marca,
            ultimos_digitos: digits.slice(-4),
            referencia: `SIM-${crypto
                .randomBytes(6)
                .toString("hex")
                .toUpperCase()}`
        };
    }

    return {
        estado: "APROBADO",
        metodo: "TARJETA",
        marca,
        ultimos_digitos: digits.slice(-4),
        referencia: `SIM-${crypto
            .randomBytes(6)
            .toString("hex")
            .toUpperCase()}`
    };
}

// =================================================
// CREAR PEDIDO
// =================================================

async function crearPedido(usuarioId, data, idempotencyKey) {
    if (data && Object.hasOwn(data, 'formulaPdf')) return solicitarFormula(usuarioId, data, idempotencyKey);
    const key = String(idempotencyKey || "").trim().toLowerCase();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(key)) {
        throw serviceError("La clave Idempotency-Key debe ser un UUID válido.");
    }

    const tipoEntrega =
        data.tipoEntrega === "DOMICILIO"
            ? "DOMICILIO"
            : "RECOGER";

    const direccion =
        String(data.direccion || "").trim();

    if (
        tipoEntrega === "DOMICILIO" &&
        direccion.length < 8
    ) {
        throw serviceError(
            "La dirección es obligatoria para domicilio."
        );
    }

    const items = limpiarItems(data.items);
    const observaciones = String(
        data.observaciones || ""
    ).trim();
    const formula = data.formula;
    if (formula !== undefined && (
        !formula || !Number.isSafeInteger(formula.id) || formula.id < 1 ||
        typeof formula.permiteDescarga !== 'boolean'
    )) {
        throw serviceError('Selecciona una fórmula PDF válida e indica el permiso de descarga.');
    }
    const consentimiento = formula && { id: formula.id, permiteDescarga: formula.permiteDescarga };
    const idempotencyHash = crypto
        .createHash("sha256")
        .update(JSON.stringify({
            tipoEntrega,
            direccion,
            observaciones,
            ...(consentimiento && { formula: consentimiento }),
            items: [...items].sort(
                (a, b) => a.medicamento_id - b.medicamento_id
            )
        }))
        .digest("hex");

    const existing = await orderRepository.buscarPedidoIdempotente(
        usuarioId,
        key,
        idempotencyHash
    );
    if (existing) return existing;
    if (consentimiento && !require('../config/farmacia-solicitudes').habilitadas()) {
        throw serviceError('La autorización de fórmulas en pedidos no está disponible.');
    }

    const meds =
        await orderRepository.listarMedicamentos(
            items.map((i) => i.medicamento_id)
        );

    const mapa = new Map(
        meds.map((m) => [m.id, m])
    );

    if (meds.length !== items.length) {
        throw serviceError(
            "Uno de los medicamentos no existe."
        );
    }

    let total = 0;

    const calculados = items.map((item) => {
        const med = mapa.get(
            item.medicamento_id
        );

        if (med.estado !== "DISPONIBLE") {
            throw serviceError(
                `${med.nombre} no está disponible.`
            );
        }

        if (med.stock < item.cantidad) {
            throw serviceError(
                `Stock insuficiente para ${med.nombre}.`
            );
        }

        const precio = Number(med.precio);

        const subtotal = Number(
            (precio * item.cantidad).toFixed(2)
        );

        total += subtotal;

        return {
            ...item,
            precio,
            subtotal
        };
    });

    total = Number(total.toFixed(2));

    const pago = simularPago(
        data.pago || {}
    );

    if (pago.estado !== "APROBADO") {
        throw serviceError(
            `Pago rechazado. Referencia: ${pago.referencia}`
        );
    }

    const result =
        await orderRepository.crearPedidoConPago({
            usuarioId,
            tipoEntrega,
            direccion,
            observaciones,
            formula: consentimiento,
            items: calculados,
            total,
            pago,
            idempotencyKey: key,
            idempotencyHash
        });

    if (result.replayed) return result;

    return {
        ...result,
        total,
        pago
    };
}

// =================================================
// ELIMINAR PEDIDO
// =================================================

async function eliminarPedido(
    usuarioId,
    pedidoId
) {
    return await orderRepository.eliminarPedidoUsuario(
        usuarioId,
        pedidoId
    );
}

// =================================================
// EXPORTAR
// =================================================

module.exports = {
    crearPedido,

    listarPedidos:
        orderRepository.listarPedidosUsuario,

    detallePedido:
        orderRepository.detallePedidoUsuario,

    eliminarPedido
};
