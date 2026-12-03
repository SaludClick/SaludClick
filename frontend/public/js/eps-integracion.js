import { apiFetch } from './api.js';
import { checkAuthGuard, getCurrentUser } from './auth.js';
const node = (tag, text, cls) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = String(text ?? 'Sin registrar');
  if (cls) e.className = cls;
  return e;
};
export function mountIntegration(root) {
  if (root.dataset.mounted) return;
  root.dataset.mounted = 'true';
  const user = getCurrentUser(),
    role = Number(user?.rol_id ?? user?.rol);
  if (![1, 2, 3].includes(role)) {
    root.hidden = true;
    return;
  }
  const message = node('p', ''),
    panel = node('div');
  message.setAttribute('role', 'status');
  message.setAttribute('aria-live', 'polite');
  let notificationsRoot = null,
    timer = null,
    notificationLoading = false;
  let opened = false,
    busy = false;
  const request = (path, body, method = 'PUT') =>
    apiFetch(
      '/api/integracion' + path,
      body === undefined ? {} : { method, body: JSON.stringify(body) },
    );
  const fail = (e) => {
    message.textContent = e.message;
    message.setAttribute('role', 'alert');
  };
  function button(label, fn) {
    const b = node('button', label, role === 1 ? 'ad-button' : 'btn-outline');
    b.type = 'button';
    b.addEventListener('click', async () => {
      if (!checkAuthGuard()) return;
      b.disabled = true;
      try {
        await fn();
      } catch (e) {
        fail(e);
      } finally {
        b.disabled = false;
      }
    });
    return b;
  }
  function form(title, fields, save) {
    const dialog = node('dialog');
    const h = node('h2', title),
      f = node('form', undefined, role === 1 ? 'ad-form' : 'profile-form'),
      error = node('p', '');
    error.setAttribute('role', 'alert');
    for (const field of fields) {
      const [name, label, type, value = '', required = true] = field,
        wrap = node('label', label);
      let input;
      if (Array.isArray(type)) {
        input = node('select');
        for (const [key, text] of type) {
          const option = node('option', text);
          option.value = key;
          input.append(option);
        }
      } else {
        input = node(type === 'textarea' ? 'textarea' : 'input');
        if (type !== 'textarea') input.type = type;
      }
      input.name = name;
      input.required = required;
      input.value = value ?? '';
      if (type === 'number') input.min = ['stock', 'minimo'].includes(name) ? '0' : '1';
      input.maxLength = type === 'textarea' ? 1000 : 255;
      wrap.append(input);
      f.append(wrap);
    }
    const submit = node('button', 'Guardar', role === 1 ? 'ad-primary' : 'btn-primary');
    submit.type = 'submit';
    f.append(error, submit);
    let saving = false;
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (saving || !checkAuthGuard()) return;
      saving = true;
      submit.disabled = true;
      error.textContent = '';
      try {
        await save(Object.fromEntries(new FormData(f)));
        dialog.close();
        await load();
      } catch (e) {
        error.textContent = e.message;
      } finally {
        saving = false;
        submit.disabled = false;
      }
    });
    dialog.append(
      h,
      f,
      button('Cerrar', () => dialog.close()),
    );
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    root.append(dialog);
    dialog.showModal();
  }
  function group(title) {
    const section = node('section', undefined, role === 1 ? 'ad-card' : 'card');
    section.append(node('h3', title));
    panel.append(section);
    return section;
  }
  async function rows(target, path, headers, map, page = 1) {
    target.replaceChildren(node('p', 'Cargando...'));
    const data = await request(path + (path.includes('?') ? '&' : '?') + 'pagina=' + page);
    target.replaceChildren();
    if (!data.datos.length) target.append(node('p', 'No hay registros para tu cuenta o convenio.'));
    else {
      const wrap = node('div', undefined, role === 1 ? 'ad-table-wrap' : 'orders-table-wrapper'),
        table = node('table', undefined, role === 1 ? undefined : 'orders-table'),
        thead = node('thead'),
        tr = node('tr');
      for (const label of headers) {
        const th = node('th', label);
        th.scope = 'col';
        tr.append(th);
      }
      thead.append(tr);
      table.append(thead);
      const body = node('tbody');
      for (const row of data.datos) {
        const tr = node('tr');
        for (const value of map(row)) {
          const td = node('td');
          if (value instanceof Node) td.append(value);
          else td.textContent = String(value ?? 'Sin registrar');
          tr.append(td);
        }
        body.append(tr);
      }
      table.append(body);
      wrap.append(table);
      target.append(wrap);
    }
    if (data.paginacion) {
      const p = data.paginacion,
        bar = node('div', undefined, role === 1 ? 'ad-pagination' : 'pagination');
      const prev = button('Anterior', () => rows(target, path, headers, map, p.pagina - 1)),
        next = button('Siguiente', () => rows(target, path, headers, map, p.pagina + 1));
      prev.disabled = p.pagina <= 1;
      next.disabled = p.pagina >= p.paginas;
      bar.append(
        prev,
        node('span', p.total + ' registros / ' + p.pagina + ' de ' + p.paginas),
        next,
      );
      target.append(bar);
    }
    return data;
  }
  const number = (value) => Number(value);
  const yesNo = [
    ['true', 'Activo'],
    ['false', 'Inactivo'],
  ];
  function entityForm(row) {
    const fields = [
      ...(!row ? [['id', 'Identificador IPS', 'text']] : []),
      ['nombre', 'Nombre IPS', 'text', row?.nombre],
      ['nit', 'NIT', 'text', row?.nit, false],
      ['correo', 'Correo', 'email', row?.correo, false],
      ['telefono', 'Teléfono', 'tel', row?.telefono, false],
      ['direccion', 'Dirección', 'text', row?.direccion, false],
      ['ciudad', 'Ciudad', 'text', row?.ciudad],
      ...(row ? [['activa', 'Estado', yesNo, String(row.activa)]] : []),
    ];
    form(row ? 'Actualizar IPS' : 'Registrar IPS', fields, (data) =>
      request(
        '/admin/eps' + (row ? '/' + encodeURIComponent(row.id) : ''),
        { ...data, ...(row ? { activa: data.activa === 'true', version: row.version } : {}) },
        row ? 'PUT' : 'POST',
      ),
    );
  }
  async function admin() {
    const g = group('Entidades y vinculaciones IPS');
    g.append(button('Registrar entidad IPS', () => entityForm()));
    const list = node('div');
    g.append(list);
    await rows(list, '/admin/eps', ['IPS', 'Estado', 'Accesos / farmacias', 'Gestión'], (r) => {
      const actions = node('div', undefined, 'ad-actions');
      actions.append(
        button('Editar', () => entityForm(r)),
        button('Supervisión', async () => {
          const detail = await request('/admin/eps/' + encodeURIComponent(r.id) + '/resumen');
          const d = node('dialog');
          d.append(node('h2', 'Supervisión de ' + r.nombre));
          for (const [key, value] of Object.entries(detail.estadisticas))
            d.append(node('p', key + ': ' + value));
          for (const x of detail.accesos)
            d.append(
              node('p', 'Cuenta IPS #' + x.usuario_id + ' / ' + (x.activo ? 'Activa' : 'Inactiva')),
            );
          for (const x of detail.farmacias)
            d.append(
              node(
                'p',
                'Convenio #' + x.id + ' / Farmacia #' + x.farmacia_id + ' / versión ' + x.version,
              ),
            );
          const meta = node('div');
          d.append(
            meta,
            button('Cerrar', () => d.close()),
          );
          d.addEventListener('close', () => d.remove(), { once: true });
          root.append(d);
          d.showModal();
          await rows(
            meta,
            '/admin/eps/' + encodeURIComponent(r.id) + '/autorizaciones',
            ['Autorización', 'Estado', 'Responsable'],
            (a) => ['#' + a.id, a.estado, '#' + a.responsable_id],
          );
        }),
        button('Cuenta IPS', () =>
          form(
            'Vincular o suspender cuenta IPS',
            [
              ['usuario_id', 'ID de cuenta IPS existente', 'number'],
              ['activo', 'Acceso', yesNo, 'true'],
            ],
            (d) =>
              request('/admin/eps/' + encodeURIComponent(r.id) + '/acceso', {
                usuario_id: number(d.usuario_id),
                activo: d.activo === 'true',
              }),
          ),
        ),
        button('Paciente', () =>
          form(
            'Vincular identidad autorizada',
            [
              ['afiliado_id', 'ID de afiliado de esta IPS', 'text'],
              ['usuario_id', 'ID de cuenta de paciente existente', 'number'],
            ],
            (d) =>
              request('/admin/eps/' + encodeURIComponent(r.id) + '/paciente', {
                afiliado_id: d.afiliado_id,
                usuario_id: number(d.usuario_id),
              }),
          ),
        ),
        button('Farmacia', () =>
          form(
            'Gestionar convenio de farmacia',
            [
              ['farmacia_id', 'ID de cuenta de farmacia', 'number'],
              ['activa', 'Convenio', yesNo, 'true'],
              ['version', 'Versión actual si existe', 'number', '', false],
            ],
            (d) =>
              request('/admin/eps/' + encodeURIComponent(r.id) + '/farmacia', {
                farmacia_id: number(d.farmacia_id),
                activa: d.activa === 'true',
                ...(d.version ? { version: number(d.version) } : {}),
              }),
          ),
        ),
      );
      return [
        r.nombre + ' / ' + r.id,
        r.activa ? 'Activa' : 'Inactiva',
        r._count.accesos + ' / ' + r._count.farmacias,
        actions,
      ];
    });
  }
  async function patient() {
    const af = await request('/paciente/afiliacion'),
      g = group('Mi afiliacion');
    if (!af.afiliacion)
      g.append(
        node(
          'p',
          'No hay una cuenta de afiliacion verificada. Solicita su vinculacion a Administracion.',
        ),
      );
    else {
      const a = af.afiliacion;
      g.append(
        node(
          'p',
          (a.eps?.nombre || 'IPS sin datos de contacto') + ' / ' + a.estado + ' / ' + a.regimen,
        ),
      );
    }
    const link = node('a', 'Crear solicitud con el proceso existente', 'btn-outline');
    link.href = '/pages/medicamentos.html';
    g.append(link);
    const auth = group('Mis autorizaciones');
    await rows(
      auth,
      '/paciente/autorizaciones',
      ['Autorizacion', 'Estado', 'Concepto / motivo', 'Farmacia'],
      (r) => [
        '#' + r.id,
        r.estado,
        r.concepto + ' / ' + r.motivo,
        r.farmacia_vinculo?.farmacia.nombre || 'Sin asignar',
      ],
    );
    const orders = group('Mis solicitudes y resultados');
    await rows(orders, '/paciente/solicitudes', ['Solicitud', 'Estado', 'Autorizaciones'], (r) => [
      '#' + r.id,
      r.estado,
      r.autorizaciones_eps.map((a) => '#' + a.id + ' ' + a.estado).join(', ') ||
        'Sin autorizacion IPS',
    ]);
  }
  async function pharmacy() {
    const [{ datos: convenios }, { operacionHabilitada }] = await Promise.all([
      request('/farmacia/convenios'),
      apiFetch('/api/farmacia/verificar-acceso'),
    ]);
    const g = group('Existencias de mis convenios IPS');
    g.append(
      node(
        'p',
        operacionHabilitada
          ? 'Registra cantidades reales del convenio.'
          : 'Las existencias y solicitudes del convenio est?n disponibles para consulta.',
      ),
    );
    const saveStock = (row) =>
      form(
        'Existencias del convenio',
        [
          [
            'vinculo_id',
            'Convenio IPS',
            convenios.map((c) => [String(c.id), c.eps.nombre]),
            String(row?.vinculo_id || convenios[0]?.id || ''),
          ],
          [
            'medicamento_id',
            'ID del medicamento del catalogo',
            'number',
            row?.medicamento_id || '',
          ],
          ['stock', 'Existencias reales', 'number', row?.stock ?? ''],
          ['minimo', 'Umbral de alerta', 'number', row?.minimo ?? ''],
        ],
        (d) =>
          request('/farmacia/existencias', {
            vinculo_id: number(d.vinculo_id),
            medicamento_id: number(d.medicamento_id),
            stock: number(d.stock),
            minimo: number(d.minimo),
            ...(row ? { actualizado_at: row.actualizado_at } : {}),
          }),
      );
    if (!convenios.length) g.append(node('p', 'No tienes convenios IPS activos.'));
    if (operacionHabilitada && convenios.length) {
      g.append(button('Registrar existencias', () => saveStock()));
    }
    const stock = node('div');
    g.append(stock);
    await rows(
      stock,
      '/farmacia/existencias',
      ['Medicamento', 'IPS', 'Stock / minimo', 'Accion'],
      (r) => [
        r.medicamento.nombre,
        r.vinculo.eps.nombre,
        r.stock + ' / ' + r.minimo,
        operacionHabilitada ? button('Actualizar', () => saveStock(r)) : 'Consulta',
      ],
    );
    const auth = group('Autorizaciones IPS asignadas');
    await rows(
      auth,
      '/farmacia/autorizaciones',
      ['Autorizacion / IPS', 'Paciente', 'Solicitud / estado', 'Medicamentos', 'Proceso'],
      (r) => {
        const next = { APROBADA: 'PREPARANDO', PREPARANDO: 'LISTA', LISTA: 'ENTREGADA' }[
          r.solicitud?.estado
        ];
        return [
          '#' + r.id + ' / ' + r.eps.nombre,
          r.afiliado.nombres + ' ' + r.afiliado.apellidos,
          r.solicitud_id + ' / ' + (r.solicitud?.estado || 'Sin solicitud'),
          r.solicitud?.detalles.map((d) => d.medicamento.nombre + ' x' + d.cantidad).join(', '),
          next && operacionHabilitada
            ? button('Avanzar a ' + next, async () => {
                await request(
                  '/farmacia/solicitudes/' + r.solicitud_id + '/estado',
                  { estadoActual: r.solicitud.estado, estado: next },
                  'PATCH',
                );
                await load();
              })
            : 'Consulta',
        ];
      },
    );
  }
  async function notifications() {
    const g = notificationsRoot?.isConnected
      ? notificationsRoot
      : (notificationsRoot = group('Notificaciones del proceso IPS'));
    g.replaceChildren(node('h3', 'Notificaciones del proceso IPS'));
    const result = await request('/notificaciones?estado=PENDIENTE');
    g.append(node('p', 'Pendientes: ' + result.paginacion.total));
    const list = node('div');
    g.append(list);
    await rows(list, '/notificaciones', ['Aviso', 'Fecha', 'Estado', role === 1 ? 'Acción' : 'Accion'], (r) => [
      r.titulo,
      new Date(r.created_at).toLocaleString('es-CO'),
      r.leida_at ? (role === 1 ? 'Leída' : 'Leida') : 'Pendiente',
      r.leida_at
        ? ''
        : button(role === 1 ? 'Marcar leída' : 'Marcar leida', async () => {
            await request('/notificaciones/' + r.id + '/leida', {}, 'PATCH');
            await load();
          }),
    ]);
  }
  async function load() {
    if (busy || !opened || !checkAuthGuard()) return;
    busy = true;
    message.textContent = 'Cargando...';
    panel.setAttribute('aria-busy', 'true');
    panel.replaceChildren();
    notificationsRoot = null;
    try {
      await notifications();
      if (role === 1) await admin();
      if (role === 2) await patient();
      if (role === 3) await pharmacy();
      message.textContent = role === 1 ? 'Datos de integración actualizados.' : 'Datos de integracion actualizados.';
      message.setAttribute('role', 'status');
    } catch (e) {
      fail(e);
    } finally {
      busy = false;
      panel.setAttribute('aria-busy', 'false');
    }
  }
  const open = button(role === 1 ? 'Abrir integración IPS' : 'Abrir integracion IPS', async () => {
    opened = true;
    open.textContent = role === 1 ? 'Actualizar integración IPS' : 'Actualizar integracion IPS';
    await load();
    timer ??= setInterval(async () => {
      if (
        document.hidden ||
        !opened ||
        busy ||
        notificationLoading ||
        !notificationsRoot?.isConnected
      )
        return;
      notificationLoading = true;
      try {
        await notifications();
      } catch (e) {
        fail(e);
      } finally {
        notificationLoading = false;
      }
    }, 45000);
  });
  root.append(open, message, panel);
  window.addEventListener('pagehide', () => {
    clearInterval(timer);
    timer = null;
    panel.replaceChildren();
    opened = false;
  });
  window.addEventListener('storage', () => {
    if (!getCurrentUser()) {
      panel.replaceChildren();
      opened = false;
      root.querySelectorAll('dialog').forEach((d) => d.close());
    }
  });
}
function start() {
  for (const root of document.querySelectorAll('[data-eps-integration]')) mountIntegration(root);
}
if (document.readyState === 'loading')
  document.addEventListener('DOMContentLoaded', start, { once: true });
else start();
