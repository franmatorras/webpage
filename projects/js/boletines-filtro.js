(function () {
    // Buscador del listado de boletines (projects/boletines.html).
    // Lee el título, la fecha y la descripción que ya hay en cada tarjeta, así que
    // un boletín nuevo aparece en la búsqueda sin tocar nada aquí.
    // Sin JS la lupa sigue oculta y se ve el listado completo.

    document.addEventListener('DOMContentLoaded', init);

    var PISTAS = {
        todo: 'Buscar por título, tema o fecha…',
        titulo: 'Buscar en los títulos…'
    };

    function init() {
        var lupa = document.querySelector('.boletines-lupa');
        var form = document.getElementById('boletines-filtro');
        var buscar = document.getElementById('boletines-buscar');
        var completa = document.getElementById('boletines-completa');
        var anho = document.getElementById('boletines-anho');
        var total = document.querySelector('.boletines-filtro-total');
        var vacio = document.querySelector('.boletines-filtro-vacio');
        var tarjetas = document.querySelectorAll('.card-container .card');

        if (!lupa || !form || !buscar || !completa || !anho || !total || !vacio || tarjetas.length === 0) {
            return;
        }

        var boletines = [];

        for (var i = 0; i < tarjetas.length; i++) {
            boletines.push(leerTarjeta(tarjetas[i]));
        }

        rellenarAnhos(anho, boletines);

        form.addEventListener('submit', function (event) {
            event.preventDefault();
        });
        form.addEventListener('input', filtrar);
        form.addEventListener('change', filtrar);
        form.addEventListener('keydown', function (event) {
            if (event.key === 'Escape') {
                event.preventDefault();
                cerrar();
            }
        });
        lupa.addEventListener('click', function () {
            if (form.hidden) {
                abrir();
            } else {
                cerrar();
            }
        });

        lupa.hidden = false;

        function abrir() {
            form.hidden = false;
            lupa.setAttribute('aria-expanded', 'true');
            buscar.focus();
        }

        // Al cerrar se quitan los filtros: así no queda una lista recortada sin
        // ninguna barra a la vista que explique por qué faltan boletines.
        function cerrar() {
            form.reset();
            filtrar();
            form.hidden = true;
            lupa.setAttribute('aria-expanded', 'false');
            lupa.focus();
        }

        function filtrar() {
            var ambito = form.elements['boletines-ambito'].value;
            var buscadas = palabrasDe(buscar.value);
            var anhoElegido = anho.value;
            var visibles = 0;

            buscar.placeholder = PISTAS[ambito];

            for (var j = 0; j < boletines.length; j++) {
                var boletin = boletines[j];
                var coincide = (!anhoElegido || boletin.anho === anhoElegido) &&
                    contieneTodas(boletin[ambito], buscadas, completa.checked);

                boletin.tarjeta.hidden = !coincide;

                if (coincide) {
                    visibles++;
                }
            }

            // El contador solo aparece cuando hay algo filtrando.
            total.textContent = buscadas.length > 0 || anhoElegido ?
                visibles + ' de ' + boletines.length : '';
            vacio.hidden = visibles > 0;
        }
    }

    function leerTarjeta(tarjeta) {
        var titulo = textoDe(tarjeta, 'h3');
        var fecha = textoDe(tarjeta, '.card-date');
        var anho = fecha.match(/\b\d{4}\b/);

        return {
            tarjeta: tarjeta,
            anho: anho ? anho[0] : '',
            titulo: textoBuscable(titulo),
            todo: textoBuscable([titulo, fecha, textoDe(tarjeta, 'p')].join(' '))
        };
    }

    function textoDe(tarjeta, selector) {
        var elemento = tarjeta.querySelector(selector);
        return elemento ? elemento.textContent : '';
    }

    // Sin mayúsculas ni acentos ("cronica" encuentra "Crónica"), y separando por
    // todo lo que no sea letra o número ("FRAN-BASKET" son dos palabras).
    function palabrasDe(texto) {
        var limpio = texto.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
        return limpio.match(/[a-z0-9]+/g) || [];
    }

    // Con un espacio a cada lado, " xi " solo encuentra la palabra completa.
    function textoBuscable(texto) {
        return ' ' + palabrasDe(texto).join(' ') + ' ';
    }

    function contieneTodas(texto, palabras, completas) {
        for (var i = 0; i < palabras.length; i++) {
            var buscada = completas ? ' ' + palabras[i] + ' ' : palabras[i];

            if (texto.indexOf(buscada) === -1) {
                return false;
            }
        }
        return true;
    }

    // Los años salen de las propias tarjetas, del más reciente al más antiguo.
    function rellenarAnhos(select, boletines) {
        var anhos = [];

        for (var i = 0; i < boletines.length; i++) {
            if (boletines[i].anho && anhos.indexOf(boletines[i].anho) === -1) {
                anhos.push(boletines[i].anho);
            }
        }

        anhos.sort().reverse();

        for (var j = 0; j < anhos.length; j++) {
            var opcion = document.createElement('option');
            opcion.value = anhos[j];
            opcion.textContent = anhos[j];
            select.appendChild(opcion);
        }
    }
})();
