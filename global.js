// En FRAN-BASKET el icono es el escudo del club; en el resto de la web, los bigotes
const icono = location.pathname.indexOf('/baske/') === 0
    ? { href: '/baske/img/badge/logo_garza_sin_fondo.png', type: 'image/png' }
    : { href: '/src/bigotes.JPG', type: 'image/jpeg' };

const favicon = document.createElement('link');
favicon.rel = 'icon';
favicon.type = icono.type;
favicon.href = icono.href;
document.head.appendChild(favicon);

// Icono para "Añadir a pantalla de inicio" en iOS (sin él, iOS usa una captura de la página)
const touchIcon = document.createElement('link');
touchIcon.rel = 'apple-touch-icon';
touchIcon.href = icono.href;
document.head.appendChild(touchIcon);

// Botón "Ver envíos" del buzón de colaboraciones (projects/js/buzon-boton.js),
// solo para quien lo lee. Sin sesión de FRAN-BASKET en este navegador no se
// carga nada más. Va en su propia función para no chocar con los const de arriba.
(function () {
    var ruta = location.pathname;
    if (ruta.indexOf('/baske/') === 0 || /\/buzon(\.html)?$/.test(ruta)) return;   // tienen su propia cabecera / ya es el buzón
    var sesion = null;
    try { sesion = localStorage.getItem('fran-basket-auth'); } catch (e) { /* sin almacenamiento */ }
    if (!sesion) return;
    var script = document.createElement('script');
    script.src = '/projects/js/buzon-boton.js';
    document.head.appendChild(script);
})();
