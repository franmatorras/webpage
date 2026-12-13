(function () {
    'use strict';

    // Botón "Ver envíos" en el menú de arriba de la web, solo para las cuentas
    // lectoras del buzón (colaboraciones_setup.sql, apartado 7). Con envíos sin
    // marcar como recibidos lleva una carpeta con un papel y cuántos son.
    //
    // Lo carga /global.js, y solo si este navegador tiene sesión de FRAN-BASKET:
    // al resto de visitantes no les cuesta nada. Quién lo ve lo decide la base de
    // datos (colaboraciones_pendientes() devuelve null a quien no es lector).

    var SUPABASE_JS = {
        src: 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.js',
        integrity: 'sha384-0w2KAL2YHP6wKOkUDzkCDGgVvfmHnj02DHeQ6XcHOgTfFsGyonKOpShMH1x6nk9o'   // el mismo que buzon.html
    };

    // Carpeta marrón con un folio asomando
    var ICONO =
        '<svg class="buzon-boton-icono" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
        '<path d="M2 6.5A1.5 1.5 0 0 1 3.5 5H9l2 2h9.5A1.5 1.5 0 0 1 22 8.5V18a1.5 1.5 0 0 1-1.5 1.5h-17A1.5 1.5 0 0 1 2 18z" fill="#c8913a"/>' +
        '<g transform="rotate(-8 11.5 9)"><rect x="6" y="2.5" width="11" height="12" rx="1" fill="#fff"/>' +
        '<path d="M8 5.5h6.5M8 8h7M8 10.5h5" stroke="#8a9592" stroke-width="1.2" stroke-linecap="round"/></g>' +
        '<path d="M2 10.5A1.5 1.5 0 0 1 3.5 9h17A1.5 1.5 0 0 1 22 10.5V18a1.5 1.5 0 0 1-1.5 1.5h-17A1.5 1.5 0 0 1 2 18z" fill="#f0c060"/>' +
        '</svg>';

    function cargarScript(src, integrity) {
        return new Promise(function (resolve, reject) {
            var s = document.createElement('script');
            s.src = src;
            if (integrity) {
                s.integrity = integrity;
                s.crossOrigin = 'anonymous';
            }
            s.onload = resolve;
            s.onerror = function () { reject(new Error('No se ha podido cargar ' + src)); };
            document.head.appendChild(s);
        });
    }

    // Espera a que la página haya cargado sus propios scripts: si ya trae
    // /fiesta-config.js, no hay que cargarlo otra vez (usa const y daría error).
    function paginaLista() {
        return new Promise(function (resolve) {
            if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', resolve, { once: true });
            else resolve();
        });
    }

    async function iniciar() {
        await paginaLista();
        var lista = document.querySelector('header nav ul');
        if (!lista) return;

        if (typeof FIESTA_SUPABASE_URL === 'undefined') await cargarScript('/fiesta-config.js');
        if (!window.supabase) await cargarScript(SUPABASE_JS.src, SUPABASE_JS.integrity);

        // Los mismos ajustes que baske/js/baske.js. autoRefreshToken tiene que
        // ir a true: con false, supabase-js borra una sesión caducada en vez de
        // renovarla, y eso te sacaría de FRAN-BASKET.
        var cliente = window.supabase.createClient(FIESTA_SUPABASE_URL, FIESTA_SUPABASE_ANON_KEY, {
            auth: { storageKey: 'fran-basket-auth', persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
        });
        var r = await cliente.rpc('colaboraciones_pendientes');
        if (r.error || typeof r.data !== 'number') return;   // no es lector (o algo ha fallado): no se pinta nada
        pintar(lista, r.data);
    }

    function pintar(lista, n) {
        var li = document.createElement('li');
        li.className = 'buzon-boton';
        var a = document.createElement('a');
        a.href = '/projects/boletines/buzon.html';
        a.textContent = 'Ver envíos';

        if (n > 0) {
            var texto = n + (n === 1 ? ' envío sin recibir' : ' envíos sin recibir');
            var marca = document.createElement('span');
            marca.className = 'buzon-boton-pendientes';
            marca.innerHTML = ICONO;   // texto fijo de este archivo
            marca.appendChild(document.createTextNode(String(n)));
            a.appendChild(marca);
            a.setAttribute('aria-label', 'Ver envíos (' + texto + ')');
            a.title = texto;

            // En el móvil, con el menú plegado, un punto en ☰
            var menu = document.querySelector('header .nav-toggle');
            if (menu) {
                menu.classList.add('buzon-boton-aviso');
                menu.setAttribute('aria-label', (menu.getAttribute('aria-label') || 'Menú') + ' (' + texto + ')');
            }
        }

        li.appendChild(a);
        lista.appendChild(li);
    }

    iniciar().catch(function (e) {
        console.warn('Botón del buzón:', e);
    });
})();
