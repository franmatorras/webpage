(function () {
    'use strict';

    // Buzón privado (projects/boletines/buzon.html): lee los envíos de
    // colaboracion-boletin.html, deja descargar sus archivos y borrarlos.
    //
    // Usa la sesión de FRAN-BASKET (misma storageKey que baske/js/baske.js): si
    // ya has entrado allí, aquí entras directamente. Pero ser miembro no basta:
    // solo leen las cuentas apuntadas en buzon.lectores (colaboraciones_setup.sql,
    // apartado 7). Esta página solo pinta lo que la base de datos le deja ver.
    //
    // Necesita cargados antes: supabase-js (UMD), /fiesta-config.js y clean.js.

    var BUCKET = 'colaboraciones';
    var MAX_GUARDADAS = 40;   // el mismo tope que buzon.limitar() en el SQL

    var estado = document.getElementById('buzon-estado');
    var lista = document.getElementById('buzon-lista');
    var sesionEl = document.getElementById('buzon-sesion');

    function decir(texto, esError) {
        estado.textContent = texto || '';
        estado.classList.toggle('colab-estado--error', !!esError);
    }

    if (!window.supabase || typeof window.cleanHtml !== 'function' || typeof FIESTA_SUPABASE_URL === 'undefined') {
        decir('No se ha podido cargar la página: recarga, o prueba con otro navegador.', true);
        return;
    }

    var cliente = window.supabase.createClient(FIESTA_SUPABASE_URL, FIESTA_SUPABASE_ANON_KEY, {
        auth: { storageKey: 'fran-basket-auth', persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
    });

    // El login de FRAN-BASKET vuelve aquí después de entrar (?volver=, ver baske/js/login.js)
    var LOGIN = new URL('../../baske/index.html', location.href).href;
    function irALogin() {
        location.replace(LOGIN + '?volver=' + encodeURIComponent(location.pathname + location.search));
    }

    var fmtFecha = new Intl.DateTimeFormat('es-ES', {
        day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid'
    });
    function fecha(texto) { return fmtFecha.format(new Date(texto)); }

    function traducir(e) {
        var msg = (e && (e.message || e.error_description || e.error)) || String(e);
        if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) return 'No hay conexión con el servidor. Revisa tu internet y vuelve a intentarlo.';
        if (/JWT expired/i.test(msg)) return 'La sesión ha caducado: recarga la página para volver a entrar.';
        if (/colaboraciones_soy_lector|colaboraciones_marcar|recibida_en/i.test(msg)) return 'Falta volver a ejecutar colaboraciones_setup.sql en Supabase (apartado 7).';
        if (/row-level security|permission denied/i.test(msg)) return 'Tu cuenta no tiene permiso para esto.';
        return msg;
    }

    // Todo lo que viene de la base de datos entra como texto (textContent),
    // salvo el html del envío, que pasa antes por cleanHtml.
    function crear(tag, clase, texto) {
        var e = document.createElement(tag);
        if (clase) e.className = clase;
        if (texto != null) e.textContent = texto;
        return e;
    }

    function boton(texto, clase, alPulsar) {
        var b = crear('button', clase || null, texto);
        b.type = 'button';
        b.addEventListener('click', alPulsar);
        return b;
    }

    function nombreSeguro(t) {
        return String(t || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'archivo';
    }

    // Un espacio entre bloques: si no, "fin</p><p>Otro" cuenta como una palabra
    // (igual que en colaboracion.js)
    // La misma carpeta con folio que el botón "Ver envíos" (buzon-boton.js)
    var ICONO_CARPETA =
        '<svg class="colab-chip-icono" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
        '<path d="M2 6.5A1.5 1.5 0 0 1 3.5 5H9l2 2h9.5A1.5 1.5 0 0 1 22 8.5V18a1.5 1.5 0 0 1-1.5 1.5h-17A1.5 1.5 0 0 1 2 18z" fill="#c8913a"/>' +
        '<g transform="rotate(-8 11.5 9)"><rect x="6" y="2.5" width="11" height="12" rx="1" fill="#fff"/>' +
        '<path d="M8 5.5h6.5M8 8h7M8 10.5h5" stroke="#8a9592" stroke-width="1.2" stroke-linecap="round"/></g>' +
        '<path d="M2 10.5A1.5 1.5 0 0 1 3.5 9h17A1.5 1.5 0 0 1 22 10.5V18a1.5 1.5 0 0 1-1.5 1.5h-17A1.5 1.5 0 0 1 2 18z" fill="#f0c060"/>' +
        '</svg>';

    function palabras(html) {
        return (html.replace(/<\/p>|<br>/g, ' ').replace(/<[^>]+>/g, '').match(/\S+/g) || []).length;
    }

    // ------------------------------------------------------------------
    // Carga
    // ------------------------------------------------------------------
    var filas = [];
    var presentes = null;   // Set de rutas que existen en Storage, o null si no se ha podido saber

    async function iniciar() {
        var r = await cliente.auth.getSession();
        var sesion = r.data && r.data.session;
        if (!sesion) { irALogin(); return; }
        pintarSesion(sesion.user);

        var soy = await cliente.rpc('colaboraciones_soy_lector');
        if (soy.error) throw soy.error;
        if (soy.data !== true) {
            decir('Esta página no es para tu cuenta.');
            return;
        }
        await cargar();

        cliente.auth.onAuthStateChange(function (evento) {
            if (evento === 'SIGNED_OUT') irALogin();
        });
    }

    function pintarSesion(usuario) {
        var nombre = String(usuario.email || '').replace(/@fran-basket\.invalid$/, '');
        sesionEl.textContent = 'Has entrado como ' + nombre + ' · ';
        sesionEl.appendChild(boton('Salir', 'colab-enlace', async function () {
            await cliente.auth.signOut();   // sale también de FRAN-BASKET: es la misma sesión
        }));
        sesionEl.hidden = false;
    }

    async function cargar() {
        decir('Cargando…');
        var r = await cliente.from('colaboraciones')
            .select('id, creada_en, titulo, pseudonimo, contacto, html, archivo_ruta, archivo_nombre, imagen_ruta, imagen_pie, recibida_en')
            .order('creada_en', { ascending: false });
        if (r.error) throw r.error;
        filas = r.data || [];
        presentes = await comprobarArchivos(filas);
        pintarLista();
    }

    // Un listado por carpeta (como mucho 40): así se ve si algún archivo no llegó
    async function comprobarArchivos(filas) {
        var conArchivos = filas.filter(function (f) { return f.archivo_ruta || f.imagen_ruta; });
        try {
            var res = await Promise.all(conArchivos.map(function (f) {
                return cliente.storage.from(BUCKET).list(f.id);
            }));
            var set = new Set();
            res.forEach(function (r, i) {
                if (r.error) throw r.error;
                (r.data || []).forEach(function (o) { set.add(conArchivos[i].id + '/' + o.name); });
            });
            return set;
        } catch (e) {
            console.warn('No se ha podido comprobar qué archivos han llegado', e);
            return null;
        }
    }

    function llego(ruta) { return presentes ? presentes.has(ruta) : null; }

    // ------------------------------------------------------------------
    // Lista
    // ------------------------------------------------------------------
    function pintarContador() {
        var n = filas.length;
        if (!n) { decir('No hay envíos.'); return; }
        var pendientes = filas.filter(function (f) { return !f.recibida_en; }).length;
        var texto = n + (n === 1 ? ' envío' : ' envíos') + (pendientes ? ', ' + pendientes + ' sin recibir.' : '.');
        if (n >= MAX_GUARDADAS) texto += ' El buzón está lleno y no admite más: borra los que ya hayas publicado.';
        else if (n >= MAX_GUARDADAS - 5) texto += ' Quedan ' + (MAX_GUARDADAS - n) + ' huecos antes de que el buzón se cierre.';
        decir(texto, n >= MAX_GUARDADAS);
    }

    function pintarLista() {
        lista.textContent = '';
        filas.forEach(function (f) { lista.appendChild(pintarEnvio(f)); });
        pintarContador();
    }

    function chip(texto, falta) {
        return crear('span', 'colab-chip' + (falta ? ' colab-chip--falta' : ''), texto);
    }

    function pintarEnvio(f) {
        var det = crear('details', 'colab-envio');
        var sum = crear('summary');
        sum.appendChild(crear('span', 'colab-envio-titulo', f.titulo));
        sum.appendChild(crear('span', 'colab-pista', f.pseudonimo + ' · ' + fecha(f.creada_en)));
        var chips = crear('span', 'colab-chips');
        var pendiente = crear('span', 'colab-chip colab-chip--pendiente');
        pendiente.innerHTML = ICONO_CARPETA;   // texto fijo de este archivo
        pendiente.appendChild(document.createTextNode('Sin recibir'));
        chips.appendChild(pendiente);
        f.ui = { det: det, pendiente: pendiente };
        if (!f.html) chips.appendChild(chip('Sin texto convertido'));
        if (f.archivo_ruta) chips.appendChild(llego(f.archivo_ruta) === false ? chip('Falta el archivo', true) : chip('Archivo'));
        if (f.imagen_ruta) chips.appendChild(llego(f.imagen_ruta) === false ? chip('Falta la imagen', true) : chip('Imagen'));
        sum.appendChild(chips);
        det.appendChild(sum);
        pintarMarca(f);

        // El contenido se pinta al abrirlo por primera vez (la imagen se descarga entonces)
        det.addEventListener('toggle', function () {
            if (det.open && !det.dataset.pintado) {
                det.dataset.pintado = '1';
                det.appendChild(pintarCuerpo(f, det));
            }
        });
        return det;
    }

    function dato(dl, nombre, valor) {
        dl.appendChild(crear('dt', null, nombre));
        var dd = crear('dd');
        if (valor instanceof Node) dd.appendChild(valor); else dd.textContent = valor;
        dl.appendChild(dd);
        return dd;
    }

    function pintarCuerpo(f, det) {
        var cuerpo = crear('div', 'colab-envio-cuerpo');
        var aviso = crear('p', 'colab-estado');
        aviso.setAttribute('role', 'status');

        var dl = crear('dl', 'colab-datos');
        dato(dl, 'Contacto', f.contacto);
        dato(dl, 'Enviado', fecha(f.creada_en));
        f.ui.recibido = dato(dl, 'Recibido', '');

        if (f.archivo_ruta) {
            if (llego(f.archivo_ruta) === false) {
                dato(dl, 'Archivo', f.archivo_nombre + ' (no llegó a subirse)');
            } else {
                var bArchivo = boton('Descargar ' + f.archivo_nombre, 'colab-enlace', function () {
                    descargar(f, f.archivo_ruta, nombreSeguro(f.archivo_nombre), bArchivo, aviso);
                });
                dato(dl, 'Archivo', bArchivo);
            }
        }
        dato(dl, 'Id', f.id).className = 'colab-pista';
        cuerpo.appendChild(dl);

        if (f.imagen_ruta) cuerpo.appendChild(pintarImagen(f, aviso));

        var texto = crear('div', 'colab-texto');
        var html = f.html ? cleanHtml(f.html) : '';
        if (html) {
            texto.innerHTML = html;   // seguro: cleanHtml lo reconstruye desde cero con texto escapado
            var n = palabras(html);
            cuerpo.appendChild(crear('p', 'colab-pista', n + (n === 1 ? ' palabra' : ' palabras')));
        } else {
            texto.appendChild(crear('p', 'colab-pista', 'No se pudo convertir a texto: mira el archivo original.'));
        }
        cuerpo.appendChild(texto);

        var acciones = crear('div', 'colab-acciones');
        if (html) {
            var bCopiar = boton('Copiar HTML', null, function () { copiar(f, html, bCopiar, aviso); });
            acciones.appendChild(bCopiar);
        }
        f.ui.marcar = boton('', null, function () { marcar(f, !f.recibida_en, aviso); });
        acciones.appendChild(f.ui.marcar);
        var bBorrar = boton('Borrar envío', 'colab-borrar', function () { borrar(f, det, bBorrar, aviso); });
        acciones.appendChild(bBorrar);
        cuerpo.appendChild(acciones);
        cuerpo.appendChild(aviso);
        pintarMarca(f);
        return cuerpo;
    }

    // Todo lo que depende de la marca de recibido, en la cabecera y (si ya se ha
    // abierto) dentro del envío
    function pintarMarca(f) {
        var recibida = !!f.recibida_en;
        f.ui.det.classList.toggle('colab-envio--pendiente', !recibida);
        f.ui.pendiente.hidden = recibida;
        if (f.ui.recibido) f.ui.recibido.textContent = recibida ? fecha(f.recibida_en) : 'Todavía no';
        if (f.ui.marcar) f.ui.marcar.textContent = recibida ? 'Marcar como no recibido' : 'Marcar como recibido';
    }

    function pintarImagen(f, aviso) {
        var fig = crear('figure', 'colab-figura');
        if (llego(f.imagen_ruta) === false) {
            fig.appendChild(crear('p', 'colab-pista', 'La imagen no llegó a subirse.'));
        } else {
            var img = crear('img');
            img.alt = f.imagen_pie || 'Imagen enviada con el texto';
            fig.appendChild(img);
            cliente.storage.from(BUCKET).download(f.imagen_ruta).then(function (r) {
                if (r.error) throw r.error;
                img.src = URL.createObjectURL(r.data);
            }).catch(function (e) {
                img.remove();
                fig.insertBefore(crear('p', 'colab-pista', 'No se ha podido cargar la imagen: ' + traducir(e)), fig.firstChild);
            });
            var bImagen = boton('Descargar imagen', 'colab-enlace', function () {
                descargar(f, f.imagen_ruta, 'imagen - ' + nombreSeguro(f.pseudonimo) + '.jpg', bImagen, aviso);
            });
            fig.appendChild(bImagen);
        }
        if (f.imagen_pie) fig.appendChild(crear('figcaption', null, f.imagen_pie));
        return fig;
    }

    // ------------------------------------------------------------------
    // Acciones
    // ------------------------------------------------------------------
    function avisar(el, texto, esError) {
        el.textContent = texto || '';
        el.classList.toggle('colab-estado--error', !!esError);
    }

    // Marca o desmarca en la base de datos (la hora la pone el servidor).
    // Devuelve false si no se ha podido, y lo dice en el aviso del envío.
    async function marcar(f, recibida, aviso) {
        var b = f.ui.marcar;
        if (b) b.disabled = true;
        try {
            var r = await cliente.rpc('colaboraciones_marcar', { p_id: f.id, p_recibida: recibida });
            if (r.error) throw r.error;
            f.recibida_en = r.data;
            pintarMarca(f);
            pintarContador();
            return true;
        } catch (e) {
            console.error(e);
            avisar(aviso, 'No se ha podido ' + (recibida ? 'marcar como recibido' : 'desmarcar') + ': ' + traducir(e), true);
            return false;
        } finally {
            if (b) b.disabled = false;
        }
    }

    // Descargar o copiar un envío cuenta como recibirlo
    function marcarSolo(f, aviso) {
        if (!f.recibida_en) marcar(f, true, aviso);
    }

    async function descargar(f, ruta, nombre, b, aviso) {
        b.disabled = true;
        avisar(aviso, '');
        try {
            var r = await cliente.storage.from(BUCKET).download(ruta);
            if (r.error) throw r.error;
            var url = URL.createObjectURL(r.data);
            var a = crear('a');
            a.href = url;
            a.download = nombre;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
            marcarSolo(f, aviso);
        } catch (e) {
            console.error(e);
            avisar(aviso, 'No se ha podido descargar: ' + traducir(e), true);
        } finally {
            b.disabled = false;
        }
    }

    async function copiar(f, html, b, aviso) {
        var ok = false;
        try {
            await navigator.clipboard.writeText(html);
            ok = true;
        } catch (e) {
            // Navegadores sin portapapeles moderno
            var area = crear('textarea');
            area.value = html;
            area.setAttribute('readonly', '');
            area.style.position = 'absolute';
            area.style.left = '-9999px';
            document.body.appendChild(area);
            area.select();
            try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
            area.remove();
        }
        b.textContent = ok ? 'Copiado' : 'No se ha podido copiar';
        if (ok) marcarSolo(f, aviso);
        setTimeout(function () { b.textContent = 'Copiar HTML'; }, 2000);
    }

    // Primero los archivos y luego la fila: si algo falla a medias, la fila sigue
    // ahí y se puede volver a intentar sabiendo de quién era la carpeta.
    async function borrar(f, det, b, aviso) {
        if (!confirm('¿Borrar «' + f.titulo + '» de ' + f.pseudonimo + '?\n\nSe borran el texto y sus archivos. No se puede deshacer.')) return;
        b.disabled = true;
        avisar(aviso, 'Borrando…');
        try {
            var rutas = [f.archivo_ruta, f.imagen_ruta].filter(Boolean);
            if (rutas.length) {
                var s = await cliente.storage.from(BUCKET).remove(rutas);
                if (s.error) throw s.error;
                var borrados = (s.data || []).map(function (o) { return o.name; });
                var quedan = rutas.filter(function (ruta) { return llego(ruta) !== false && borrados.indexOf(ruta) < 0; });
                if (quedan.length && presentes) throw new Error('No se han podido borrar los archivos. No se ha borrado nada más.');
            }
            var r = await cliente.from('colaboraciones').delete({ count: 'exact' }).eq('id', f.id);
            if (r.error) throw r.error;
            if (r.count !== 1) throw new Error('La base de datos no ha borrado nada: ¿sigue tu cuenta en la lista de lectores?');

            filas = filas.filter(function (x) { return x.id !== f.id; });
            det.remove();
            pintarContador();
        } catch (e) {
            console.error(e);
            avisar(aviso, 'No se ha podido borrar: ' + traducir(e), true);
            b.disabled = false;
        }
    }

    iniciar().catch(function (e) {
        console.error(e);
        decir('No se han podido cargar los envíos: ' + traducir(e), true);
    });
})();
