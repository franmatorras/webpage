(function () {
    // Convierte el archivo que elige un colaborador en HTML limpio, para
    // colaboracion-boletin.html. Se expone como window.ColabConvertir.
    //
    // Todo pasa por cleanHtml (js/clean.js) antes de salir de aquí: el archivo lo
    // escribe cualquiera y la web comparte origen con las sesiones de FRAN-BASKET.
    //
    // Necesita js/clean.js cargado antes.

    // Cada librería se descarga solo si se elige ese formato. Versión exacta y
    // hash: si el CDN sirviera otra cosa, el navegador la rechaza. Al cambiar de
    // versión hay que recalcular el hash:
    //   curl -s URL | openssl dgst -sha384 -binary | openssl base64 -A
    // pdf.js se queda en la 5: la 6 ya no funciona en iPhone con iOS 17 o anterior.
    var CDN = 'https://cdn.jsdelivr.net/npm/';
    var LIBRERIAS = {
        mammoth: {
            url: CDN + 'mammoth@1.13.1/mammoth.browser.min.js',
            hash: 'sha384-bQoq4ieEm8Csj50AInBmWbAeEP4t5EXnDZS9LUXf3XyBh09kWLkOpaMb7BxarpIL'
        },
        markdownit: {
            url: CDN + 'markdown-it@15.0.3/dist/browser/markdown-it.umd.min.js',
            hash: 'sha384-ARStLecQmtLYjBgfD3+w+irhiSoLTnFk/ne6c0gRWQKQtC9791ZLMQ9D3OaBISt3'
        },
        JSZip: {
            url: CDN + 'jszip@3.10.2/dist/jszip.min.js',
            hash: 'sha384-DdGlNq+wVXAn83gXqwyeFHB7iyXy6L0rLrNzgDmhKWPjiJLg9vj6qosYmZmkMfQ+'
        }
    };
    var PDF = {
        url: CDN + 'pdfjs-dist@5.4.624/legacy/build/pdf.min.mjs',
        hash: 'sha384-gODqfmmCm8sQcm/+GXB2MnmEwN/km42l7yz7UyPMxW/N1naqsTlUBbMW+4hVijhi'
    };
    var PDF_WORKER = {
        url: CDN + 'pdfjs-dist@5.4.624/legacy/build/pdf.worker.min.mjs',
        hash: 'sha384-qU/3Yd3tQf+XgIOPVCGnmZTdZBW4IiQOzd6HTFaPAqaYjhYRQP1PARnOSe5Dowpm'
    };

    var MAX_PAGINAS_PDF = 60;

    // El navegador suele dejar vacío el tipo de .md y .odt, así que se decide por
    // la extensión. Son los mismos que admite el bucket (colaboraciones_setup.sql).
    var TIPOS = {
        txt: 'text/plain',
        md: 'text/markdown',
        docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        odt: 'application/vnd.oasis.opendocument.text',
        pdf: 'application/pdf'
    };

    var AVISO_IMAGENES = 'Las imágenes de dentro del documento no se ven aquí, pero me llegan en el archivo original.';
    var AVISO_PDF = 'Los PDF no guardan bien dónde empieza cada párrafo ni qué va en cursiva. Repásalo con calma.';

    var CONVERSORES = { txt: deTxt, md: deMarkdown, docx: deDocx, odt: deOdt, pdf: dePdf };

    function extensionDe(nombre) {
        var partes = /\.([a-z0-9]+)$/i.exec(nombre || '');
        var extension = partes ? partes[1].toLowerCase() : '';
        return extension === 'markdown' ? 'md' : extension;
    }

    // Devuelve { html, avisos }. html es '' si no había texto que sacar (un PDF
    // escaneado). Lanza si el archivo no se puede leer.
    async function aHtml(file) {
        var resultado = await CONVERSORES[extensionDe(file.name)](await file.arrayBuffer());
        return { html: cleanHtml(resultado.html), avisos: resultado.avisos || [] };
    }

    // ----- Texto plano y Markdown -----

    function deTxt(buffer) {
        return { html: plainToHtml(decodificar(buffer)) };
    }

    async function deMarkdown(buffer) {
        var markdownit = await cargarScript('markdownit');

        // html: false -> las etiquetas escritas en el texto salen como texto
        return { html: markdownit({ html: false }).render(decodificar(buffer)) };
    }

    // El Bloc de notas de Windows antiguo no guarda en UTF-8: leyéndolo como tal,
    // las tildes y las eñes saldrían rotas.
    function decodificar(buffer) {
        var bytes = new Uint8Array(buffer);

        if (bytes[0] === 0xFF && bytes[1] === 0xFE) {
            return new TextDecoder('utf-16le').decode(bytes);
        }

        if (bytes[0] === 0xFE && bytes[1] === 0xFF) {
            return new TextDecoder('utf-16be').decode(bytes);
        }

        try {
            return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        } catch (error) {
            return new TextDecoder('windows-1252').decode(bytes);
        }
    }

    // ----- Word (.docx) -----

    async function deDocx(buffer) {
        var mammoth = await cargarScript('mammoth');
        var imagenes = 0;

        var resultado = await mammoth.convertToHtml({ arrayBuffer: buffer }, {
            // Cursiva puesta con un estilo de Word en vez de con el botón
            styleMap: ["r[style-name='Emphasis'] => em", "r[style-name='Intense Emphasis'] => em"],
            // Sin esto, mammoth mete cada foto entera dentro del HTML
            convertImage: mammoth.images.imgElement(function () {
                imagenes++;
                return Promise.resolve({ src: '' });
            })
        });

        return {
            html: numerarNotas(resultado.value),
            avisos: imagenes ? [AVISO_IMAGENES] : []
        };
    }

    // mammoth deja las notas al pie en una lista al final, con una flecha de
    // vuelta. cleanHtml quita los números de las listas, así que se escriben aquí
    // para que coincidan con el [1] del texto.
    function numerarNotas(html) {
        // DOMParser no ejecuta nada ni descarga imágenes: es un documento inerte
        var doc = new DOMParser().parseFromString(html, 'text/html');
        var notas = doc.querySelectorAll('li[id^="footnote-"], li[id^="endnote-"]');

        for (var i = 0; i < notas.length; i++) {
            var vuelta = notas[i].querySelector('a[href^="#footnote-ref"], a[href^="#endnote-ref"]');

            if (vuelta) {
                vuelta.remove();
            }

            (notas[i].querySelector('p') || notas[i]).prepend('[' + (i + 1) + '] ');
        }

        return doc.body.innerHTML;
    }

    // ----- LibreOffice (.odt) -----

    var NS_TEXTO = 'urn:oasis:names:tc:opendocument:xmlns:text:1.0';
    var NS_ESTILO = 'urn:oasis:names:tc:opendocument:xmlns:style:1.0';
    var NS_FO = 'urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0';
    var NS_OFICINA = 'urn:oasis:names:tc:opendocument:xmlns:office:1.0';

    // Un .odt es un zip. El texto está en content.xml, pero la cursiva no es una
    // etiqueta: cada trozo apunta a un estilo, que puede heredar de otro, que puede
    // estar en styles.xml.
    async function deOdt(buffer) {
        var JSZip = await cargarScript('JSZip');
        var zip = await JSZip.loadAsync(buffer);
        var contenido = await leerXml(zip, 'content.xml');

        if (!contenido) {
            throw new Error('El .odt no tiene content.xml');
        }

        var cuerpo = contenido.getElementsByTagNameNS(NS_OFICINA, 'text')[0];

        if (!cuerpo) {
            throw new Error('El .odt no es un documento de texto');
        }

        var estilos = {};
        leerEstilos(await leerXml(zip, 'styles.xml'), estilos, false);
        leerEstilos(contenido, estilos, true);

        var estado = { estilos: estilos, notas: [], imagenes: 0 };
        var html = hijosOdt(cuerpo, {}, estado);

        return {
            html: html + estado.notas.join(''),
            avisos: estado.imagenes ? [AVISO_IMAGENES] : []
        };
    }

    async function leerXml(zip, nombre) {
        var entrada = zip.file(nombre);

        if (!entrada) {
            return null;
        }

        var doc = new DOMParser().parseFromString(await entrada.async('string'), 'application/xml');

        if (doc.getElementsByTagName('parsererror').length) {
            throw new Error(nombre + ' no se puede leer');
        }

        return doc;
    }

    function leerEstilos(doc, estilos, propios) {
        if (!doc) {
            return;
        }

        var nodos = doc.getElementsByTagNameNS(NS_ESTILO, 'style');

        for (var i = 0; i < nodos.length; i++) {
            var familia = nodos[i].getAttributeNS(NS_ESTILO, 'family');
            var texto = nodos[i].getElementsByTagNameNS(NS_ESTILO, 'text-properties')[0];
            var marcas = {};

            if (texto) {
                var cursiva = texto.getAttributeNS(NS_FO, 'font-style');
                var grosor = texto.getAttributeNS(NS_FO, 'font-weight');
                var tachado = texto.getAttributeNS(NS_ESTILO, 'text-line-through-style')
                    || texto.getAttributeNS(NS_ESTILO, 'text-line-through-type');

                if (cursiva) {
                    marcas.em = cursiva !== 'normal';
                }

                if (grosor) {
                    marcas.strong = grosor === 'bold' || Number(grosor) >= 600;
                }

                if (tachado) {
                    marcas.s = tachado !== 'none';
                }
            }

            estilos[familia + ':' + nodos[i].getAttributeNS(NS_ESTILO, 'name')] = {
                marcas: marcas,
                padre: nodos[i].getAttributeNS(NS_ESTILO, 'parent-style-name'),
                propio: propios
            };
        }
    }

    // Marcas que añade (true) o quita (false) un estilo, contando lo que hereda.
    // En los párrafos solo cuentan los cambios hechos a mano: un "Título" es negrita
    // por su estilo, y el boletín ya tiene el suyo.
    function marcasDeEstilo(familia, nombre, estilos) {
        var cadena = [];
        var estilo = estilos[familia + ':' + nombre];

        while (estilo && cadena.indexOf(estilo) === -1 && (familia === 'text' || estilo.propio)) {
            cadena.unshift(estilo);
            estilo = estilos[familia + ':' + estilo.padre];
        }

        return Object.assign.apply(null, [{}].concat(cadena.map(function (e) {
            return e.marcas;
        })));
    }

    function hijosOdt(nodo, marcas, estado) {
        var html = '';

        for (var hijo = nodo.firstChild; hijo; hijo = hijo.nextSibling) {
            html += nodoOdt(hijo, marcas, estado);
        }

        return html;
    }

    function nodoOdt(nodo, marcas, estado) {
        if (nodo.nodeType === Node.TEXT_NODE) {
            return marcar(nodo.data, marcas);
        }

        if (nodo.nodeType !== Node.ELEMENT_NODE) {
            return '';
        }

        var nombre = nodo.localName;
        var estilo = nodo.getAttributeNS(NS_TEXTO, 'style-name');

        if (nodo.namespaceURI === NS_TEXTO) {
            switch (nombre) {
            case 'p':
                return '<p>' + hijosOdt(nodo, Object.assign({}, marcas,
                    marcasDeEstilo('paragraph', estilo, estado.estilos)), estado) + '</p>';
            case 'h':
                return '<p>' + hijosOdt(nodo, marcas, estado) + '</p>';
            case 'span':
                return hijosOdt(nodo, Object.assign({}, marcas,
                    marcasDeEstilo('text', estilo, estado.estilos)), estado);
            case 'line-break':
                return '<br>';
            case 's':
            case 'tab':
                return ' ';
            case 'note':
                return notaOdt(nodo, estado);
            case 'tracked-changes':     // aquí vive el texto que el autor borró
            case 'table-of-content':
            case 'sequence-decls':
                return '';
            }
        }

        if (nombre === 'annotation') {  // comentarios al margen
            return '';
        }

        if (nombre === 'image') {
            estado.imagenes++;
            return '';
        }

        // Listas, tablas, secciones, enlaces, cuadros de texto...: interesa lo de dentro
        return nombre === 'table-cell'
            ? '<div>' + hijosOdt(nodo, marcas, estado) + '</div>'
            : hijosOdt(nodo, marcas, estado);
    }

    function notaOdt(nodo, estado) {
        var cuerpo = nodo.getElementsByTagNameNS(NS_TEXTO, 'note-body')[0];
        var numero = '[' + (estado.notas.length + 1) + ']';
        var indice = estado.notas.push('') - 1;

        if (cuerpo) {
            estado.notas[indice] = hijosOdt(cuerpo, {}, estado).replace('<p>', '<p>' + numero + ' ');
        }

        return numero;
    }

    // ----- PDF -----

    // Un PDF no tiene párrafos, solo trozos de texto con coordenadas. Se juntan en
    // líneas y se adivina dónde acaba cada párrafo por los huecos, el sangrado y las
    // líneas que se quedan cortas.
    async function dePdf(buffer) {
        var pdfjs = await cargarPdf();
        var tarea = pdfjs.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false });

        try {
            var pdf = await tarea.promise;
            var lineas = [];
            var total = Math.min(pdf.numPages, MAX_PAGINAS_PDF);

            for (var n = 1; n <= total; n++) {
                lineas = lineas.concat(await lineasDePagina(await pdf.getPage(n)));
            }

            var avisos = [AVISO_PDF];

            if (pdf.numPages > MAX_PAGINAS_PDF) {
                avisos.push('Solo se han leído las primeras ' + MAX_PAGINAS_PDF + ' páginas.');
            }

            return { html: unirLineas(lineas), avisos: avisos };
        } finally {
            tarea.destroy();
        }
    }

    async function lineasDePagina(pagina) {
        var contenido = await pagina.getTextContent();
        var lineas = [];
        var linea = null;

        // Los nombres de las letras ("Times-Italic") solo se conocen después de esto
        try {
            await pagina.getOperatorList();
        } catch (error) {
            console.warn('PDF sin datos de las letras: se pierden cursivas y negritas', error);
        }

        contenido.items.forEach(function (item) {
            if (typeof item.str !== 'string') {
                return;
            }

            var x = item.transform[4];
            var y = item.transform[5];
            var alto = Math.hypot(item.transform[2], item.transform[3]) || item.height;

            if (item.str.trim()) {
                if (!linea || Math.abs(y - linea.y) > linea.alto * 0.6) {
                    linea = { trozos: [], texto: '', x0: x, x1: x, y: y, alto: alto, inicioPagina: !lineas.length };
                    lineas.push(linea);
                }

                linea.x0 = Math.min(linea.x0, x);
                linea.x1 = Math.max(linea.x1, x + item.width);
                linea.alto = Math.max(linea.alto, alto);
            }

            if (linea && item.str) {
                linea.trozos.push({ texto: item.str, marcas: marcasDeLetra(pagina, item.fontName) });
                linea.texto += item.str;
            }
        });

        // Número de página suelto arriba o abajo
        [lineas.length - 1, 0].forEach(function (i) {
            if (lineas.length > 1 && /^[\s\-–—]*\d{1,4}[\s\-–—]*$/.test(lineas[i].texto)) {
                lineas.splice(i, 1);
            }
        });

        if (lineas.length) {
            lineas[0].inicioPagina = true;
        }

        return lineas;
    }

    function marcasDeLetra(pagina, fuente) {
        var letra = pagina.commonObjs.has(fuente) ? pagina.commonObjs.get(fuente) : null;
        var nombre = (letra && letra.name) || '';

        return { em: /italic|oblique/i.test(nombre), strong: /bold|black|heavy/i.test(nombre) };
    }

    function unirLineas(lineas) {
        if (!lineas.length) {
            return '';
        }

        var izquierda = Math.min.apply(null, lineas.map(function (l) { return l.x0; }));
        var derecha = Math.max.apply(null, lineas.map(function (l) { return l.x1; }));
        var ancho = derecha - izquierda;
        var saltos = [];

        for (var i = 1; i < lineas.length; i++) {
            if (!lineas[i].inicioPagina && lineas[i - 1].y > lineas[i].y) {
                saltos.push(lineas[i - 1].y - lineas[i].y);
            }
        }

        saltos.sort(function (a, b) { return a - b; });

        // Interlineado normal: un valor bajo de la lista, porque en un texto con
        // párrafos cortos la mitad de los saltos ya son entre párrafos.
        var normal = saltos[Math.floor(saltos.length / 4)] || 0;
        var html = '<p>';

        lineas.forEach(function (linea, i) {
            var previa = lineas[i - 1];
            var trozos = linea.trozos;

            if (previa) {
                var corta = previa.x1 < izquierda + ancho * 0.8;
                var acaba = /[.!?…:»”"')\]]\s*$/.test(previa.texto);
                var sangrada = linea.x0 > previa.x0 + linea.alto * 0.8 && previa.x0 < izquierda + linea.alto;
                var hueco = !linea.inicioPagina && previa.y - linea.y > normal * 1.35;
                var otroTamano = Math.abs(linea.alto - previa.alto) > linea.alto * 0.15;

                if (hueco || sangrada || otroTamano || (corta && acaba)) {
                    html += '</p><p>';
                } else if (corta) {
                    html += '<br>';         // un verso, por ejemplo
                } else if (/\p{L}[-­]\s*$/u.test(previa.texto) && /^\s*\p{Ll}/u.test(linea.texto)) {
                    html = html.replace(/[-­]\s*((?:<\/\w+>)*)\s*$/, '$1');  // pala-bra partida
                } else {
                    html += ' ';
                }
            }

            trozos.forEach(function (trozo) {
                html += marcar(trozo.texto, trozo.marcas);
            });
        });

        return html + '</p>';
    }

    // ----- Varios -----

    // Texto escapado y envuelto en las etiquetas que tenga activas
    function marcar(texto, marcas) {
        var html = texto.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

        ['s', 'em', 'strong'].forEach(function (marca) {
            if (marcas[marca]) {
                html = '<' + marca + '>' + html + '</' + marca + '>';
            }
        });

        return html;
    }

    var descargas = {};

    // Una sola descarga por librería; si falla se olvida, para poder reintentar.
    function unaVez(clave, descargar) {
        if (!descargas[clave]) {
            descargas[clave] = descargar().catch(function (error) {
                delete descargas[clave];
                error.sinLibreria = true;
                throw error;
            });
        }

        return descargas[clave];
    }

    function cargarScript(nombre) {
        return unaVez(nombre, function () {
            return new Promise(function (resolve, reject) {
                var script = document.createElement('script');
                script.src = LIBRERIAS[nombre].url;
                script.integrity = LIBRERIAS[nombre].hash;
                script.crossOrigin = 'anonymous';
                script.onload = function () {
                    resolve(window[nombre]);
                };
                script.onerror = function () {
                    script.remove();
                    reject(new Error('No se ha podido descargar ' + nombre));
                };
                document.head.appendChild(script);
            });
        });
    }

    // pdf.js es un módulo, y import() no admite hash: se descarga con fetch, que sí
    // lo comprueba, y se importa desde memoria. De paso el worker queda en el mismo
    // origen, que es obligatorio.
    function cargarPdf() {
        return unaVez('pdf', async function () {
            var urls = await Promise.all([PDF, PDF_WORKER].map(async function (libreria) {
                var respuesta = await fetch(libreria.url, { integrity: libreria.hash });

                if (!respuesta.ok) {
                    throw new Error('No se ha podido descargar pdf.js');
                }

                return URL.createObjectURL(new Blob([await respuesta.arrayBuffer()], { type: 'text/javascript' }));
            }));

            var pdfjs = await import(urls[0]);
            pdfjs.GlobalWorkerOptions.workerSrc = urls[1];
            return pdfjs;
        });
    }

    window.ColabConvertir = {
        TIPOS: TIPOS,
        extensionDe: extensionDe,
        aHtml: aHtml
    };
})();
