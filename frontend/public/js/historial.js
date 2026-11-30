import { checkAuthGuard, initAuth } from "./auth.js";
import { apiFetch } from "./api.js";
import { estadoSolicitudFormula } from "./pedido-temporal.js";

if (checkAuthGuard()) {
  document.addEventListener("DOMContentLoaded", async () => {
    initAuth();

    const tabla = document.getElementById("tablaHistorial");

    if (!tabla) {
      return;
    }

    // =================================================
    // FORMATO DE DINERO
    // =================================================

    function formatoDinero(valor) {
      return new Intl.NumberFormat("es-CO", {
        style: "currency",
        currency: "COP",
        maximumFractionDigits: 0,
      }).format(Number(valor) || 0);
    }

    // =================================================
    // FORMATO DE FECHA
    // =================================================

    function formatoFecha(fecha) {
      if (!fecha) {
        return "Sin fecha";
      }

      const fechaObjeto = new Date(fecha);

      if (Number.isNaN(fechaObjeto.getTime())) {
        return fecha;
      }

      return fechaObjeto.toLocaleString("es-CO", {
        dateStyle: "short",
        timeStyle: "short",
      });
    }

    // =================================================
    // TEXTO DEL ESTADO
    // =================================================

    function textoEstado(estado) {
      const estadoNormalizado = String(estado || "").toUpperCase();

      const estados = {
        APROBADA: "Aprobada",
        APROBADO: "Aprobado",
        PENDIENTE: "Pendiente",
        CANCELADA: "Cancelada",
        CANCELADO: "Cancelado",
        RECHAZADA: "Rechazada",
        RECHAZADO: "Rechazado",
        ENTREGADA: "Entregada",
        ENTREGADO: "Entregado",
        PREPARANDO: "En preparación",
        LISTA: "Lista para entrega",
      };

      return estados[estadoNormalizado] || estado || "Sin estado";
    }

    // =================================================
    // CLASE DEL ESTADO
    // =================================================

    function claseEstado(estado) {
      const estadoNormalizado = String(estado || "").toUpperCase();

      if (
        estadoNormalizado === "APROBADA" ||
        estadoNormalizado === "APROBADO"
      ) {
        return "estado-aprobado";
      }

      if (estadoNormalizado === "PENDIENTE") {
        return "estado-pendiente";
      }

      if (
        estadoNormalizado === "CANCELADA" ||
        estadoNormalizado === "CANCELADO" ||
        estadoNormalizado === "RECHAZADA" ||
        estadoNormalizado === "RECHAZADO"
      ) {
        return "estado-cancelado";
      }

      return "";
    }

    // =================================================
    // CREAR MODAL
    // =================================================

    function crearModal() {
      if (document.getElementById("modalDetallePedido")) {
        return;
      }

      const modal = document.createElement("div");

      modal.id = "modalDetallePedido";
      modal.className = "modal-pedido";

      modal.innerHTML = `
        <div class="modal-pedido-contenido">

          <button
            type="button"
            class="modal-pedido-cerrar"
            id="cerrarModalPedido"
            aria-label="Cerrar"
          >
            <i class="fa-solid fa-xmark"></i>
          </button>

          <div class="modal-pedido-header">
            <div class="modal-pedido-icon">
              <i class="fa-solid fa-receipt"></i>
            </div>

            <div>
              <h2 id="modalPedidoTitulo">Detalle del pedido</h2>
              <p id="modalPedidoSubtitulo"></p>
            </div>
          </div>

          <div id="modalPedidoContenido">
            Cargando...
          </div>

        </div>
      `;

      document.body.appendChild(modal);

      document
        .getElementById("cerrarModalPedido")
        .addEventListener("click", cerrarModal);

      modal.addEventListener("click", (event) => {
        if (event.target === modal) {
          cerrarModal();
        }
      });
    }

    function abrirModal() {
      const modal = document.getElementById("modalDetallePedido");

      if (modal) {
        modal.classList.add("activo");
        document.body.classList.add("modal-abierto");
      }
    }

    function cerrarModal() {
      const modal = document.getElementById("modalDetallePedido");

      if (modal) {
        modal.classList.remove("activo");
        document.body.classList.remove("modal-abierto");
      }
    }

    // =================================================
    // VER DETALLE
    // =================================================

    async function verDetallePedido(pedido) {
      crearModal();

      const contenido = document.getElementById("modalPedidoContenido");
      const titulo = document.getElementById("modalPedidoTitulo");
      const subtitulo = document.getElementById("modalPedidoSubtitulo");

      titulo.textContent = `Pedido #${pedido.id}`;
      subtitulo.textContent = formatoFecha(pedido.fecha);

      contenido.innerHTML = `
        <div class="detalle-cargando">
          <i class="fa-solid fa-spinner fa-spin"></i>
          Cargando detalles...
        </div>
      `;

      abrirModal();

      try {
        const respuesta = await apiFetch(`/api/pedidos/${pedido.id}`);

        const detalle = Array.isArray(respuesta.pedido)
          ? respuesta.pedido
          : [];

        if (!detalle.length) {
          contenido.innerHTML = `
            <div class="detalle-vacio">
              <i class="fa-solid fa-circle-info"></i>
              <p>No se encontraron medicamentos para este pedido.</p>
            </div>
          `;

          return;
        }

        let total = 0;

        const medicamentosHTML = detalle.filter(item => item.medicamento_id != null || item.nombre)
          .map((item) => {
            const cantidad = Number(item.cantidad) || 0;

            const precio =
              Number(
                item.precio ??
                  item.precio_unitario ??
                  item.price ??
                  item.price_unit
              ) || 0;

            const subtotal =
              Number(item.subtotal) || precio * cantidad;

            total += subtotal;

            return `
              <div class="detalle-medicamento">
                <div class="detalle-medicamento-info">
                  <strong>${escapeHTML(item.nombre || "Medicamento")}</strong>
                  <span>Cantidad: ${cantidad}</span>
                </div>

                <div class="detalle-medicamento-precio">
                  ${formatoDinero(subtotal)}
                </div>
              </div>
            `;
          })
          .join("");

        contenido.innerHTML = `
          <div class="detalle-resumen">

            <div class="detalle-dato">
              <span>Estado</span>
              <strong class="${claseEstado(pedido.estado)}">
                ${escapeHTML(pedido.solo_formula ? estadoSolicitudFormula(detalle[0]?.estado_dispensacion) : textoEstado(pedido.estado))}
              </strong>
            </div>

            <div class="detalle-dato">
              <span>Fecha</span>
              <strong>${escapeHTML(formatoFecha(pedido.fecha))}</strong>
            </div>

          </div>

          <h3 class="detalle-titulo">
            Medicamentos
          </h3>

          <div class="detalle-medicamentos">
            ${medicamentosHTML || 'Pendiente de revisión por la farmacia.'}
          </div>

          <div class="detalle-total">
            <span>Total de la compra</span>
            <strong>${formatoDinero(pedido.total ?? total)}</strong>
          </div>
        `;
      } catch (error) {
        console.error(
          `Error al consultar el pedido #${pedido.id}:`,
          error
        );

        contenido.innerHTML = `
          <div class="detalle-error">
            <i class="fa-solid fa-circle-exclamation"></i>
            <p>No fue posible consultar los detalles del pedido.</p>
          </div>
        `;
      }
    }

    // =================================================
    // ESCAPAR HTML
    // =================================================

    function escapeHTML(valor) {
      return String(valor ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;");
    }

    // =================================================
    // ELIMINAR PEDIDO
    // =================================================

    async function eliminarPedido(pedido) {
      const confirmar = window.confirm(
        `¿Estás seguro de que deseas eliminar el pedido #${pedido.id}?\n\nEsta acción no se puede deshacer.`
      );

      if (!confirmar) {
        return;
      }

      try {
        await apiFetch(`/api/pedidos/${pedido.id}`, {
          method: "DELETE",
        });

        alert(`El pedido #${pedido.id} fue eliminado correctamente.`);

        await cargarHistorial();
      } catch (error) {
        console.error(
          `Error al eliminar el pedido #${pedido.id}:`,
          error
        );

        alert(
          `No fue posible eliminar el pedido #${pedido.id}.\n\n${error.message}`
        );
      }
    }

    // =================================================
    // CARGAR MEDICAMENTOS RESUMIDOS
    // =================================================

    async function cargarMedicamentosPedido(pedidoId, celda) {
      try {
        const respuesta = await apiFetch(`/api/pedidos/${pedidoId}`);

        const detalle = Array.isArray(respuesta.pedido)
          ? respuesta.pedido
          : [];

        if (!detalle.length) {
          celda.textContent = `Pedido #${pedidoId}`;
          return;
        }

        const medicamentos = detalle.filter(item => item.medicamento_id != null || item.nombre).map((item) => {
          return `${item.nombre || "Medicamento"} x${item.cantidad || 0}`;
        });

        celda.textContent = medicamentos.join(", ") || 'Fórmula médica';
      } catch (error) {
        console.error(
          `No se pudo consultar el detalle del pedido #${pedidoId}:`,
          error
        );

        celda.textContent = `Pedido #${pedidoId}`;
      }
    }

    // =================================================
    // CARGAR HISTORIAL
    // =================================================

    async function cargarHistorial() {
      tabla.replaceChildren();

      try {
        const respuesta = await apiFetch("/api/pedidos");

        const pedidos = Array.isArray(respuesta.pedidos)
          ? respuesta.pedidos
          : [];

        // =========================================
        // SIN PEDIDOS
        // =========================================

        if (!pedidos.length) {
          const fila = tabla.insertRow();
          const celda = fila.insertCell();

          celda.colSpan = 5;
          celda.className = "historial-vacio";

          celda.innerHTML = `
            <i class="fa-solid fa-receipt"></i>
            <span>No tienes pedidos registrados todavía.</span>
          `;

          return;
        }

        // =========================================
        // MOSTRAR PEDIDOS
        // =========================================

        pedidos.forEach((pedido) => {
          const fila = tabla.insertRow();

          // ID
          const id = fila.insertCell();
          id.textContent = `#${pedido.id}`;

          // MEDICAMENTOS
          const medicamento = fila.insertCell();
          medicamento.textContent = "Cargando...";

          cargarMedicamentosPedido(
            pedido.id,
            medicamento
          );

          // FECHA
          const fecha = fila.insertCell();
          fecha.textContent = formatoFecha(pedido.fecha);

          // ESTADO
          const estado = fila.insertCell();

          estado.textContent = pedido.solo_formula ? estadoSolicitudFormula(pedido.estado_dispensacion) : textoEstado(pedido.estado);
          if(pedido.solo_formula)estado.dataset.solicitudFormula=String(pedido.id);

          estado.className = claseEstado(
            pedido.estado
          );

          // ACCIONES
          const acciones = fila.insertCell();

          acciones.className =
            "historial-acciones";

          acciones.innerHTML = `
            <button
              type="button"
              class="btn-ver-pedido"
              title="Ver detalles"
            >
              <i class="fa-solid fa-eye"></i>
              <span>Ver detalles</span>
            </button>

            <button
              type="button"
              class="btn-eliminar-pedido"
              title="Eliminar pedido"
            >
              <i class="fa-solid fa-trash"></i>
              <span>Eliminar</span>
            </button>
          `;

          const botonVer =
            acciones.querySelector(
              ".btn-ver-pedido"
            );

          const botonEliminar =
            acciones.querySelector(
              ".btn-eliminar-pedido"
            );

          botonVer.addEventListener(
            "click",
            () => verDetallePedido(pedido)
          );

          botonEliminar.addEventListener(
            "click",
            () => eliminarPedido(pedido)
          );
        });
      } catch (error) {
        console.error(
          "Error al cargar historial:",
          error
        );

        const fila = tabla.insertRow();
        const celda = fila.insertCell();

        celda.colSpan = 5;
        celda.className = "historial-error";

        celda.textContent =
          `No se pudo consultar el historial: ${error.message}`;
      }
    }

    // =================================================
    // INICIAR
    // =================================================

    crearModal();

    await cargarHistorial();
    let checkingStates=false;
    async function actualizarEstadosFormula(){
      if(checkingStates||document.hidden||!tabla.querySelector('[data-solicitud-formula]'))return;
      checkingStates=true;
      try{
        const {pedidos}=await apiFetch('/api/pedidos');
        for(const pedido of pedidos){
          if(!pedido.solo_formula||!Number.isSafeInteger(pedido.id))continue;
          const cell=tabla.querySelector(`[data-solicitud-formula="${pedido.id}"]`);
          if(cell)cell.textContent=estadoSolicitudFormula(pedido.estado_dispensacion);
        }
      }catch{/* Preserve the last confirmed state during a network interruption. */}
      finally{checkingStates=false;}
    }
    window.setInterval(actualizarEstadosFormula,15000);
    document.addEventListener('visibilitychange',actualizarEstadosFormula);

    // =================================================
    // ACTUALIZAR AL VOLVER A LA PÁGINA
    // =================================================

    window.addEventListener("pageshow", async () => {
      await cargarHistorial();
    });

    // ESC PARA CERRAR MODAL
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        cerrarModal();
      }
    });
  });
}
