(function () {
    // colaboracion-boletin.html: recoger un texto (pegado, escrito o de un archivo),
    // dejar que su autor lo repase y enviarlo a Supabase.
    //
    // Los límites de verdad están en colaboraciones_setup.sql; los de aquí solo
    // sirven para avisar antes y mejor.
    //
    // Regla de oro: no perder nunca el texto. Se guarda un borrador en el navegador
    // y solo se borra cuando ha llegado todo.
    //
    // Necesita /fiesta-config.js, js/clean.js y js/colaboracion-convertir.js antes.

    var MAX_ARCHIVO = 5 * 1024 * 1024;  // el mismo tope que tiene el bucket
    var MAX_HTML = 60000;               // el mismo tope que tiene la tabla
    var MAX_LADO = 2000;                // px del lado largo de la imagen
    var CLAVE_BORRADOR = 'colab-borrador';
    var ESPERA_FILA = 30000;            // ms
    var ESPERA_ARCHIVO = 120000;

    var form = document.getElementById('colab-form');
    var noDisponible = document.getElementById('colab-no-disponible');

    // En un móvil antiguo clean.js no carga (usa expresiones regulares que Safari no
    // entiende hasta iOS 16.4): se queda el aviso con el formulario de Google.
    if (!form || typeof cleanHtml !== 'function' || !window.ColabConvertir
        || typeof FIESTA_SUPABASE_URL === 'undefined' || !FIESTA_SUPABASE_URL) {
        return;
    }

    var editor = document.getElementById('colab-editor');
    var palabras = document.getElementById('colab-palabras');
    var grupoCampos = document.getElementById('colab-campos');
    var inputArchivo = document.getElementById('colab-archivo');
    var fichaArchivo = document.getElementById('colab-archivo-ficha');
    var avisos = document.getElementById('colab-avisos');
    var inputImagen = document.getElementById('colab-imagen');
    var fichaImagen = document.getElementById('colab-imagen-ficha');
    var campoPie = document.getElementById('colab-pie-campo');
    var campoTrampa = document.getElementById('colab-trampa');
    var recuperado = document.getElementById('colab-recuperado');
    var btnEnviar = document.getElementById('colab-enviar');
    var estado = document.getElementById('colab-estado');
    var gracias = document.getElementById('colab-gracias');

    var campos = {
        titulo: document.getElementById('colab-titulo'),
        pseudonimo: document.getElementById('colab-pseudonimo'),
        contacto: document.getElementById('colab-contacto'),
        pie: document.getElementById('colab-pie'),
        web: document.getElementById('colab-web')
    };

    var archivo = null;         // File original, se manda siempre tal cual
    var imagen = null;          // Blob ya reducido
    var lectura = 0;            // para descartar una conversión si se elige otro archivo
    var leyendo = false;
    var enviando = false;
    var intento = null;         // { id, huella }: un reintento idéntico repite el id
    var pendientes = null;      // archivos por subir cuando el texto ya ha llegado
    var temporizador = null;

    noDisponible.hidden = true;
    form.hidden = false;
    document.execCommand('defaultParagraphSeparator', false, 'p');
    recuperarBorrador();
    contarPalabras();

    // ----- Editor -----

    // Lo pegado entra ya limpio: de Word o de una web vienen estilos, imágenes y
    // a saber qué más.
    editor.addEventListener('paste', function (evento) {
        evento.preventDefault();
        insertar(evento.clipboardData);
    });

    editor.addEventListener('drop', function (evento) {
        evento.preventDefault();

        if (evento.dataTransfer.files.length) {
            elegirArchivo(evento.dataTransfer.files[0]);
        } else {
            insertar(evento.dataTransfer);
        }
    });

    editor.addEventListener('dragover', function (evento) {
        evento.preventDefault();
    });

    // Los eventos input del editor también suben hasta el formulario
    form.addEventListener('input', alCambiar);

    var botonesFormato = {};

    ['bold', 'italic'].forEach(function (orden) {
        var boton = document.getElementById('colab-' + orden);
        botonesFormato[orden] = boton;
        boton.setAttribute('aria-pressed', 'false');

        // mousedown: si el botón se lleva el foco, se pierde la selección
        boton.addEventListener('mousedown', function (evento) {
            evento.preventDefault();
        });

        boton.addEventListener('click', function () {
            editor.focus();
            document.execCommand(orden);
            marcarFormato();
        });
    });

    // N y K se quedan pulsados mientras el cursor (o lo seleccionado) está en
    // negrita o cursiva, para saber cómo saldrá lo que se escriba.
    function marcarFormato() {
        var seleccion = document.getSelection();
        // Hace falta mirar el foco: al pasar a otro campo, Safari deja la
        // selección dentro del editor.
        var dentro = document.activeElement === editor
            && !!(seleccion && seleccion.rangeCount && editor.contains(seleccion.anchorNode));

        Object.keys(botonesFormato).forEach(function (orden) {
            var activo = false;

            if (dentro) {
                try {
                    activo = document.queryCommandState(orden);
                } catch (error) {
                    // navegador sin queryCommandState: el botón se queda sin marcar
                }
            }

            botonesFormato[orden].setAttribute('aria-pressed', activo ? 'true' : 'false');
        });
    }

    document.addEventListener('selectionchange', marcarFormato);
    // Ctrl+B / Ctrl+I con el cursor quieto no cambian la selección
    editor.addEventListener('keyup', marcarFormato);
    editor.addEventListener('blur', marcarFormato);

    function insertar(datos) {
        var html = datos.getData('text/html');
        var limpio = html ? cleanHtml(html) : '';

        if (!limpio) {
            limpio = cleanHtml(plainToHtml(datos.getData('text/plain')));
        }

        if (!limpio || !editor.isContentEditable) {
            return;
        }

        // Un solo párrafo se inserta como texto suelto, para no partir la frase
        // en la que se está pegando.
        if (limpio.lastIndexOf('<p>') === 0) {
            limpio = limpio.slice(3, -4);
        }

        editor.focus();
        document.execCommand('insertHTML', false, limpio);
        alCambiar();
    }

    // Lo que se guarda y se envía: lo del editor, limpio otra vez (al editar, cada
    // navegador mete sus propias etiquetas).
    function htmlDelEditor() {
        return cleanHtml(editor.innerHTML);
    }

    function contarPalabras() {
        // Un espacio entre bloques: si no, "fin</p><p>Otro" cuenta como una palabra
        var texto = htmlDelEditor().replace(/<\/p>|<br>/g, ' ').replace(/<[^>]+>/g, '').trim();
        var total = texto ? texto.split(/\s+/).length : 0;
        palabras.textContent = total + (total === 1 ? ' palabra' : ' palabras');
    }

    function alCambiar() {
        clearTimeout(temporizador);
        temporizador = setTimeout(function () {
            contarPalabras();
            guardarBorrador();
        }, 400);
    }

    // ----- Archivo -----

    // Se vacía al abrir el selector: si no, elegir otra vez el mismo archivo (por
    // ejemplo, tras corregirlo) no lanza change.
    [inputArchivo, inputImagen].forEach(function (input) {
        input.addEventListener('click', function () {
            input.value = '';
        });
    });

    inputArchivo.addEventListener('change', function () {
        if (inputArchivo.files[0]) {
            elegirArchivo(inputArchivo.files[0]);
        }
    });

    async function elegirArchivo(file) {
        if (enviando || pendientes) {
            return;
        }

        var extension = ColabConvertir.extensionDe(file.name);

        if (!Object.prototype.hasOwnProperty.call(ColabConvertir.TIPOS, extension)) {
            avisar([ayudaFormato(extension)]);
            return;
        }

        if (!file.size) {
            avisar(['Ese archivo está vacío. Si lo tienes en la nube, descárgalo antes al dispositivo.']);
            return;
        }

        if (file.size > MAX_ARCHIVO) {
            avisar(['Ese archivo pesa ' + enMegas(file.size) + ' y el máximo son 5 MB. '
                + 'Si lleva fotos dentro, quítalas, o pega solo el texto aquí abajo.']);
            return;
        }

        var sustituir = htmlDelEditor() === '' || window.confirm(
            'Ya hay un texto escrito. ¿Lo cambio por el del archivo?\n\n'
            + 'Si cancelas, se queda tu texto y el archivo se envía como adjunto.');

        var turno = ++lectura;
        archivo = file;
        pintarFicha(fichaArchivo, file.name + ' (' + enMegas(file.size) + ')', quitarArchivo);

        if (!sustituir) {
            leer(false);
            avisar([]);
            return;
        }

        leer(true);
        avisar(['Leyendo el archivo…']);

        var mensajes;

        try {
            var resultado = await ColabConvertir.aHtml(file);

            if (turno !== lectura) {
                return;
            }

            if (!resultado.html) {
                mensajes = ['No he encontrado texto en el archivo (¿está escaneado?). Se enviará tal cual, como adjunto. '
                    + 'Si puedes, pega el texto aquí abajo.'];
            } else if (resultado.html.length > MAX_HTML) {
                mensajes = ['El texto es demasiado largo para mostrarlo aquí. Se enviará el archivo tal cual, como adjunto.'];
            } else {
                editor.innerHTML = resultado.html;      // ya viene de cleanHtml
                contarPalabras();
                guardarBorrador();
                mensajes = ['Así ha quedado tu texto. Repásalo y corrige lo que haga falta antes de enviarlo.']
                    .concat(resultado.avisos);
            }
        } catch (error) {
            if (turno !== lectura) {
                return;
            }

            console.error('No se ha podido convertir el archivo:', error);
            mensajes = [error.sinLibreria
                ? 'No se ha podido descargar lo necesario para leer el archivo. Comprueba tu conexión y vuelve a elegirlo, o envíalo así: me llegará como adjunto.'
                : 'No he podido leer el archivo (¿está dañado o tiene contraseña?). Se enviará tal cual, como adjunto. Si puedes, pega el texto aquí abajo.'];
        }

        leer(false);
        avisar(mensajes);
    }

    // Mientras se lee no se puede escribir: el texto del archivo lo pisaría
    function leer(si) {
        leyendo = si;
        btnEnviar.disabled = si;
        editor.contentEditable = si ? 'false' : 'true';
    }

    function quitarArchivo() {
        lectura++;
        archivo = null;
        inputArchivo.value = '';
        fichaArchivo.hidden = true;
        leer(false);
        avisar([]);
    }

    function ayudaFormato(extension) {
        var como = {
            doc: 'Ábrelo en Word y guárdalo como .docx.',
            pages: 'En Pages: Archivo > Exportar a > Word.',
            rtf: 'Ábrelo en Word o LibreOffice y guárdalo como .docx.',
            gdoc: 'En Google Docs: Archivo > Descargar > Word (.docx).'
        };

        return 'Ese formato no lo puedo leer. Valen .txt, .md, .docx, .odt y .pdf. '
            + (Object.prototype.hasOwnProperty.call(como, extension)
                ? como[extension]
                : 'También puedes pegar el texto aquí abajo.');
    }

    // ----- Imagen -----

    inputImagen.addEventListener('change', async function () {
        var file = inputImagen.files[0];

        if (!file || enviando || pendientes) {
            return;
        }

        try {
            var blob = await reducir(file);

            if (blob.size > MAX_ARCHIVO) {
                throw new Error('La imagen reducida pesa demasiado');
            }

            imagen = blob;
            pintarFicha(fichaImagen, file.name, quitarImagen, URL.createObjectURL(blob));
            campoPie.hidden = false;
        } catch (error) {
            console.error('No se ha podido leer la imagen:', error);
            quitarImagen();
            fichaImagen.hidden = false;
            fichaImagen.textContent = 'No he podido leer esa imagen. Prueba con una en JPG o PNG.';
        }
    });

    function quitarImagen() {
        imagen = null;
        inputImagen.value = '';
        fichaImagen.hidden = true;
        campoPie.hidden = true;
    }

    // Igual que en fiesta-api.js: recomprimir aligera la foto y borra los EXIF,
    // incluidas las coordenadas GPS. Aquí algo más grande, para maquetarla.
    async function reducir(file) {
        var bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });

        try {
            var escala = Math.min(1, MAX_LADO / Math.max(bitmap.width, bitmap.height));
            var canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(bitmap.width * escala));
            canvas.height = Math.max(1, Math.round(bitmap.height * escala));

            var ctx = canvas.getContext('2d');
            ctx.fillStyle = '#fff';     // el JPG no tiene transparencia: saldría negra
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

            var blob = await new Promise(function (resolve) {
                canvas.toBlob(resolve, 'image/jpeg', 0.88);
            });

            if (!blob) {
                throw new Error('canvas.toBlob no ha devuelto nada');
            }

            return blob;
        } finally {
            bitmap.close();
        }
    }

    // ----- Envío -----

    form.addEventListener('submit', function (evento) {
        evento.preventDefault();

        if (enviando || leyendo) {
            return;
        }

        if (pendientes) {
            subirPendientes();
        } else {
            enviar();
        }
    });

    async function enviar() {
        var html = htmlDelEditor();
        var fila = {
            titulo: campos.titulo.value.trim(),
            pseudonimo: campos.pseudonimo.value.trim(),
            contacto: campos.contacto.value.trim(),
            html: html || null,
            imagen_pie: (imagen && campos.pie.value.trim()) || null,
            web: campos.web.value || null
        };

        // El atributo required deja pasar un campo con solo espacios
        var vacio = ['titulo', 'pseudonimo', 'contacto'].filter(function (nombre) {
            return !fila[nombre];
        })[0];

        if (vacio) {
            decir('Falta rellenar un campo obligatorio.', true);
            campos[vacio].focus();
            return;
        }

        if (fila.contacto.length < 3) {
            decir('Pon un contacto con el que pueda responderte.', true);
            campos.contacto.focus();
            return;
        }

        if (!html && !archivo) {
            decir('Falta el texto: pégalo, escríbelo o elige un archivo.', true);
            editor.focus();
            return;
        }

        if (html.length > MAX_HTML) {
            decir('El texto es demasiado largo (el máximo son unas 10.000 palabras). Envíamelo en varias partes.', true);
            return;
        }

        // Mismo contenido, mismo id: si el envío anterior llegó pero se perdió la
        // respuesta, la base de datos contesta "duplicado" y no se guarda dos veces.
        // Si ha cambiado algo, es otro envío.
        var huella = JSON.stringify([
            fila,
            archivo && [archivo.name, archivo.size, archivo.lastModified],
            imagen && imagen.size
        ]);

        if (!intento || intento.huella !== huella) {
            intento = { id: uuid(), huella: huella };
        }

        fila.id = intento.id;

        var subidas = [];

        if (archivo) {
            var extension = ColabConvertir.extensionDe(archivo.name);
            fila.archivo_ruta = fila.id + '/original.' + extension;
            fila.archivo_nombre = archivo.name.slice(-200);
            subidas.push({
                ruta: fila.archivo_ruta,
                cuerpo: archivo,
                tipo: ColabConvertir.TIPOS[extension],
                que: 'el archivo'
            });
        }

        if (imagen) {
            fila.imagen_ruta = fila.id + '/imagen.jpg';
            subidas.push({ ruta: fila.imagen_ruta, cuerpo: imagen, tipo: 'image/jpeg', que: 'la imagen' });
        }

        guardarBorrador();
        ocupado(true);
        decir('Enviando el texto…');

        try {
            await guardarFila(fila);
        } catch (error) {
            console.error('Error enviando la colaboración:', error);

            var motivo = explicar(error);
            ocupado(false);
            decir(motivo.texto + ' Tu texto sigue aquí, no se ha perdido nada.', true, motivo.formulario);
            return;
        }

        // Primero el texto, que es lo importante, y después los archivos: Storage solo
        // admite los que ya estén anunciados en una fila.
        pendientes = subidas;
        await subirPendientes();
    }

    async function subirPendientes() {
        ocupado(true);

        while (pendientes.length) {
            decir('Enviando ' + pendientes[0].que + '…');

            try {
                await subirObjeto(pendientes[0]);
            } catch (error) {
                console.error('Error subiendo un archivo:', error);

                var faltan = pendientes.map(function (subida) {
                    return subida.que;
                }).join(' y ');

                // Los campos se quedan bloqueados: el texto ya está guardado y
                // cambiarlo ahora no serviría de nada.
                enviando = false;
                btnEnviar.disabled = false;
                btnEnviar.textContent = 'Reintentar';
                decir((htmlDelEditor() ? 'Tu texto ya me ha llegado, pero falta ' : 'Tus datos ya me han llegado, pero falta ')
                    + faltan + '. Pulsa «Reintentar» sin cerrar la página. '
                    + 'Si sigue fallando, avísame y me lo mandas por otro lado.', true);
                return;
            }

            pendientes.shift();
        }

        terminar();
    }

    function terminar() {
        clearTimeout(temporizador);
        form.hidden = true;         // a partir de aquí ya no se guarda borrador
        olvidarBorrador();
        gracias.hidden = false;
        gracias.focus();
    }

    function ocupado(si) {
        enviando = si;
        btnEnviar.disabled = si;
        grupoCampos.disabled = si;
        editor.contentEditable = si ? 'false' : 'true';     // fieldset no lo bloquea
    }

    // ----- Supabase -----

    async function pedir(ruta, espera, cabeceras, cuerpo) {
        var control = new AbortController();
        var reloj = setTimeout(function () {
            control.abort();
        }, espera);

        cabeceras.apikey = FIESTA_SUPABASE_ANON_KEY;
        cabeceras.Authorization = 'Bearer ' + FIESTA_SUPABASE_ANON_KEY;

        try {
            var respuesta = await fetch(FIESTA_SUPABASE_URL + ruta, {
                method: 'POST',
                headers: cabeceras,
                body: cuerpo,
                signal: control.signal
            });

            if (respuesta.ok) {
                return;
            }

            var texto = await respuesta.text();
            var error = new Error('Supabase respondió ' + respuesta.status + ': ' + texto);
            error.estado = respuesta.status;
            error.datos = {};

            try {
                error.datos = JSON.parse(texto) || {};
            } catch (e) {
                // una página de error en HTML, por ejemplo
            }

            throw error;
        } finally {
            clearTimeout(reloj);
        }
    }

    async function guardarFila(fila) {
        try {
            await pedir('/rest/v1/colaboraciones', ESPERA_FILA, {
                'Content-Type': 'application/json',
                Prefer: 'return=minimal'
            }, JSON.stringify(fila));
        } catch (error) {
            // 23505 = esa fila ya existe: llegó en el intento anterior
            if (!error.datos || error.datos.code !== '23505') {
                throw error;
            }
        }
    }

    async function subirObjeto(subida) {
        try {
            await pedir('/storage/v1/object/colaboraciones/' + subida.ruta, ESPERA_ARCHIVO,
                { 'Content-Type': subida.tipo }, subida.cuerpo);
        } catch (error) {
            // Ya subido en el intento anterior. Storage manda el 409 a veces como
            // estado y a veces dentro del cuerpo.
            if (error.estado !== 409 && !(error.datos && String(error.datos.statusCode) === '409')) {
                throw error;
            }
        }
    }

    // Los nombres colab_* son los de los check de colaboraciones_setup.sql
    var CAMPOS_MAL = {
        colab_titulo: 'El título no es válido (máximo 120 letras).',
        colab_pseudonimo: 'El pseudónimo no es válido (máximo 60 letras).',
        colab_contacto: 'El contacto no es válido (entre 3 y 120 letras).',
        colab_html_largo: 'El texto es demasiado largo (el máximo son unas 10.000 palabras).',
        colab_imagen: 'El pie de la imagen es demasiado largo (máximo 300 letras).'
    };

    // { texto, formulario }: formulario es true si reintentar no arregla nada y
    // conviene mandar al formulario de Google.
    function explicar(error) {
        if (!error.estado) {
            return { texto: 'No he podido conectar. Comprueba tu conexión y vuelve a pulsar «Enviar».' };
        }

        var mensaje = String(error.datos.message || '');

        if (mensaje.indexOf('colab_trampa') !== -1) {
            // Un gestor de contraseñas ha rellenado el campo invisible: se enseña
            campoTrampa.classList.remove('colab-trampa');
            campos.web.removeAttribute('tabindex');
            return { texto: 'Tu navegador ha rellenado solo un campo que debe ir vacío. Bórralo (está encima del botón) y vuelve a enviar.' };
        }

        for (var nombre in CAMPOS_MAL) {
            if (mensaje.indexOf(nombre) !== -1) {
                return { texto: CAMPOS_MAL[nombre] };
            }
        }

        if (mensaje === 'buzon_limite_diario') {
            return { texto: 'Hoy ya han llegado demasiados textos y el buzón se ha cerrado hasta mañana.', formulario: true };
        }

        if (mensaje === 'buzon_lleno') {
            return { texto: 'El buzón está lleno hasta que lo vacíe.', formulario: true };
        }

        if (error.estado === 401 || error.estado === 403 || error.estado === 404) {
            return { texto: 'El buzón está cerrado ahora mismo.', formulario: true };
        }

        return { texto: 'El servidor ha dado un error. Prueba otra vez dentro de un rato.', formulario: true };
    }

    // ----- Borrador -----

    // Los archivos no caben en localStorage: al recargar hay que volver a elegirlos.
    function guardarBorrador() {
        if (form.hidden || pendientes) {
            return;
        }

        var borrador = {
            titulo: campos.titulo.value,
            pseudonimo: campos.pseudonimo.value,
            contacto: campos.contacto.value,
            pie: campos.pie.value,
            html: htmlDelEditor()
        };

        var hayAlgo = Object.keys(borrador).some(function (clave) {
            return borrador[clave];
        });

        if (!hayAlgo) {
            olvidarBorrador();
            return;
        }

        // localStorage puede lanzar (Safari en modo privado, o lleno)
        try {
            localStorage.setItem(CLAVE_BORRADOR, JSON.stringify(borrador));
        } catch (error) {
            console.warn('No se ha podido guardar el borrador:', error);
        }
    }

    function recuperarBorrador() {
        var borrador = null;

        try {
            borrador = JSON.parse(localStorage.getItem(CLAVE_BORRADOR));
        } catch (error) {
            // nada
        }

        if (!borrador) {
            return;
        }

        ['titulo', 'pseudonimo', 'contacto', 'pie'].forEach(function (nombre) {
            campos[nombre].value = borrador[nombre] || '';
        });

        editor.innerHTML = cleanHtml(String(borrador.html || ''));
        recuperado.hidden = false;
    }

    function olvidarBorrador() {
        try {
            localStorage.removeItem(CLAVE_BORRADOR);
        } catch (error) {
            // nada
        }
    }

    document.getElementById('colab-empezar').addEventListener('click', function () {
        if (!window.confirm('¿Borrar el borrador y empezar de cero?')) {
            return;
        }

        clearTimeout(temporizador);
        form.reset();
        editor.textContent = '';
        quitarArchivo();
        quitarImagen();
        recuperado.hidden = true;
        olvidarBorrador();
        contarPalabras();
    });

    document.getElementById('colab-otro').addEventListener('click', function () {
        location.reload();
    });

    // En el móvil la página puede morir al cambiar de aplicación, sin más avisos
    window.addEventListener('pagehide', guardarBorrador);
    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden') {
            guardarBorrador();
        }
    });

    // ----- Varios -----

    function decir(texto, esError, conFormulario) {
        estado.textContent = texto;
        estado.classList.toggle('colab-estado--error', !!esError);

        if (conFormulario) {
            var enlace = document.createElement('a');
            enlace.href = '#colab-idea';
            enlace.textContent = 'También puedes escribirme por el formulario de Google.';
            estado.appendChild(document.createTextNode(' '));
            estado.appendChild(enlace);
        }
    }

    function avisar(textos) {
        avisos.textContent = '';
        avisos.hidden = !textos.length;

        textos.forEach(function (texto) {
            var p = document.createElement('p');
            p.textContent = texto;
            avisos.appendChild(p);
        });
    }

    // El nombre del archivo lo pone cualquiera: siempre textContent
    function pintarFicha(ficha, texto, alQuitar, miniatura) {
        ficha.textContent = '';
        ficha.hidden = false;

        if (miniatura) {
            var img = document.createElement('img');
            img.alt = '';
            img.onload = function () {
                URL.revokeObjectURL(miniatura);
            };
            img.src = miniatura;
            ficha.appendChild(img);
        }

        var nombre = document.createElement('span');
        nombre.textContent = texto;
        ficha.appendChild(nombre);

        var quitar = document.createElement('button');
        quitar.type = 'button';
        quitar.className = 'colab-quitar';
        quitar.setAttribute('aria-label', 'Quitar ' + texto);
        quitar.textContent = '✕';
        quitar.addEventListener('click', alQuitar);
        ficha.appendChild(quitar);
    }

    function enMegas(bytes) {
        return bytes < 1024 * 1024
            ? Math.max(1, Math.round(bytes / 1024)) + ' KB'
            : (bytes / 1024 / 1024).toFixed(1).replace('.', ',') + ' MB';
    }

    // crypto.randomUUID solo existe en https o localhost; probando desde el móvil
    // por http://IP-de-la-red hace falta el respaldo (como en fiesta-api.js).
    function uuid() {
        if (typeof crypto.randomUUID === 'function') {
            return crypto.randomUUID();
        }

        var bytes = crypto.getRandomValues(new Uint8Array(16));
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;

        return Array.from(bytes, function (b) {
            return b.toString(16).padStart(2, '0');
        }).join('').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
    }
})();
