const {SIGUIENTE}=require('../config/farmacia-solicitudes');
function operacion(pedido) {
    const bloqueos=[];
    if(!pedido.detalles.length)bloqueos.push('SIN_MEDICAMENTOS');
    if(!pedido.estado_dispensacion&&pedido.detalles.some(d=>d.medicamento.requiere_formula!==false))bloqueos.push('VALIDACION_FARMACEUTICA_PENDIENTE');
    if(pedido.solo_formula && !require('../config/farmacia-stock').habilitado())bloqueos.push('STOCK_PROPIO_NO_ACREDITADO');
    return {bloqueos,siguienteEstado:bloqueos.length||pedido.solo_formula||pedido.estado_dispensacion?null:SIGUIENTE[pedido.estado]||null};
}
module.exports={operacion};
