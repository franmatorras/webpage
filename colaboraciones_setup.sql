-- Configuración del buzón de colaboraciones del boletín.
--
-- Ejecutar en el SQL Editor del proyecto Supabase *de la fiesta* (el mismo que
-- usan las fotos y FRAN-BASKET; ver fiesta-config.js). Se puede volver a ejecutar
-- sin miedo: no borra datos. Este archivo no lo carga la web: queda aquí como
-- registro de la configuración, igual que fiesta_setup.sql.
--
-- No toca nada de la fiesta ni de FRAN-BASKET: solo crea cosas nuevas
--   public.colaboraciones   tabla con los textos y los datos de cada envío
--   bucket colaboraciones   PRIVADO: archivo original e imagen de cada envío
--   esquema buzon           funciones internas (no expuesto en la API)
--   extensión pg_net        para mandar el aviso por email
--
-- Modelo de seguridad: la clave anon viaja en el navegador, así que cualquiera
-- puede hacer POST directamente. Los límites de verdad son los de este archivo,
-- no lo que compruebe el JavaScript. Con esa clave solo se puede AÑADIR: ni leer,
-- ni listar, ni descargar, ni cambiar, ni borrar.
--
-- Qué contiene
--   1. Tabla y límites de cada campo
--   2. Topes de envíos (para que el spam no llene el plan gratuito)
--   3. Permisos de la tabla
--   4. Bucket privado
--   5. Aviso por email (opcional)
--   6. Interruptor de emergencia, y cómo leer y borrar envíos
--   7. Lectura desde la web, solo para las cuentas que se apunten


-- ---------------------------------------------------------------------
-- 1. TABLA
-- El id lo genera el navegador: si se corta la conexión y se reintenta, se
-- repite el mismo id y no se duplica el envío.
-- ---------------------------------------------------------------------
create table if not exists public.colaboraciones (
    id             uuid primary key,
    creada_en      timestamptz not null default now(),
    titulo         text not null,
    pseudonimo     text not null,
    contacto       text not null,
    html           text,        -- null: no se pudo convertir, mirar el archivo
    archivo_ruta   text,        -- <id>/original.<ext> en el bucket
    archivo_nombre text,        -- nombre que tenía en el ordenador de quien lo envía
    imagen_ruta    text,        -- <id>/imagen.jpg en el bucket
    imagen_pie     text,
    web            text         -- trampa para bots: campo invisible, siempre vacío
);

-- Los límites van como "check" con nombre para poder cambiarlos y volver a
-- ejecutar. La web usa esos nombres para explicar qué campo falla
-- (projects/js/colaboracion.js): si se renombran aquí, cambiarlos allí.
alter table public.colaboraciones
    drop constraint if exists colab_titulo,
    drop constraint if exists colab_pseudonimo,
    drop constraint if exists colab_contacto,
    drop constraint if exists colab_html_largo,
    drop constraint if exists colab_html_etiquetas,
    drop constraint if exists colab_archivo,
    drop constraint if exists colab_imagen,
    drop constraint if exists colab_algo,
    drop constraint if exists colab_trampa;

alter table public.colaboraciones
    -- trim() rechaza también los campos rellenos solo con espacios
    add constraint colab_titulo
        check (char_length(titulo) <= 120 and char_length(trim(titulo)) >= 1),
    add constraint colab_pseudonimo
        check (char_length(pseudonimo) <= 60 and char_length(trim(pseudonimo)) >= 1),
    add constraint colab_contacto
        check (char_length(contacto) <= 120 and char_length(trim(contacto)) >= 3),
    -- Unas 10.000 palabras, etiquetas incluidas
    add constraint colab_html_largo
        check (html is null or char_length(html) between 1 and 60000),
    -- Solo las etiquetas que produce cleanHtml (projects/js/clean.js), sin
    -- atributos. Se quitan las permitidas y no puede quedar ningún < ni >.
    -- Así, aunque alguien se salte el navegador, aquí no entra un <script>.
    add constraint colab_html_etiquetas
        check (html is null or
               regexp_replace(html, '</?(p|em|strong|s|code)>|<br>', '', 'g') !~ '[<>]'),
    -- La ruta la decide el id: nadie puede apuntar a la carpeta de otro
    add constraint colab_archivo
        check ((archivo_ruta is null and archivo_nombre is null)
               or (archivo_ruta is not null and archivo_nombre is not null
                   and char_length(archivo_nombre) between 1 and 200
                   and archivo_ruta ~ ('^' || id::text || '/original\.(txt|md|docx|odt|pdf)$'))),
    add constraint colab_imagen
        check ((imagen_ruta is null or imagen_ruta = id::text || '/imagen.jpg')
               and char_length(coalesce(imagen_pie, '')) <= 300),
    add constraint colab_algo
        check (html is not null or archivo_ruta is not null),
    add constraint colab_trampa
        check (coalesce(web, '') = '');

create index if not exists colaboraciones_creada_en_idx
    on public.colaboraciones (creada_en desc);


-- ---------------------------------------------------------------------
-- 2. TOPES DE ENVÍOS
-- Los límites por archivo no bastan: 200 archivos de 5 MB llenan el GB del plan
-- gratuito y Supabase podría cortar también las fotos y FRAN-BASKET. Con
-- estos topes el buzón ocupa como mucho 40 envíos x 10 MB = 400 MB.
--
-- El precio: un gracioso puede dejar el formulario cerrado un día. La web manda
-- entonces al formulario de Google.
-- ---------------------------------------------------------------------
create schema if not exists buzon;
revoke all on schema buzon from public, anon, authenticated;

create or replace function buzon.limitar() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
    max_guardadas constant int := 40;   -- contando todas las que no se hayan borrado
    max_por_dia   constant int := 10;   -- en las últimas 24 horas
    v_guardadas int;
    v_hoy       int;
begin
    -- De uno en uno: si no, muchos envíos a la vez verían todos "aún hay sitio"
    perform pg_advisory_xact_lock(hashtext('buzon.colaboraciones'));

    -- Reintento de algo ya guardado: que conteste "duplicado" y no "lleno",
    -- para que la web sepa que el texto sí llegó.
    if exists (select 1 from public.colaboraciones where id = new.id) then
        return new;
    end if;

    select count(*), count(*) filter (where creada_en > now() - interval '24 hours')
      into v_guardadas, v_hoy
      from public.colaboraciones;

    -- PT429: la API lo convierte en un error HTTP 429
    if v_guardadas >= max_guardadas then
        raise exception 'buzon_lleno' using errcode = 'PT429';
    end if;

    if v_hoy >= max_por_dia then
        raise exception 'buzon_limite_diario' using errcode = 'PT429';
    end if;

    return new;
end $$;

drop trigger if exists colaboraciones_limitar on public.colaboraciones;
create trigger colaboraciones_limitar
    before insert on public.colaboraciones
    for each row execute function buzon.limitar();


-- ---------------------------------------------------------------------
-- 3. PERMISOS DE LA TABLA
-- Se quita todo y se da solo lo justo, sin fiarse de los permisos por defecto
-- de Supabase (cambiaron en octubre de 2026). anon puede insertar esas columnas;
-- creada_en no está: la fecha la pone la base de datos.
-- Los miembros de FRAN-BASKET (authenticated) tampoco ven nada, salvo las
-- cuentas apuntadas como lectoras en el apartado 7.
-- ---------------------------------------------------------------------
alter table public.colaboraciones enable row level security;

revoke all on public.colaboraciones from public, anon, authenticated;
grant insert (id, titulo, pseudonimo, contacto, html, archivo_ruta, archivo_nombre,
              imagen_ruta, imagen_pie, web)
    on public.colaboraciones to anon;

-- "true" porque los límites ya están en los check y en el trigger de arriba.
drop policy if exists "colaboraciones anon insert" on public.colaboraciones;
create policy "colaboraciones anon insert"
    on public.colaboraciones for insert to anon
    with check (true);

-- A propósito anon NO tiene políticas de SELECT, UPDATE ni DELETE. Las de
-- lectura y borrado son solo para lectores (apartado 7).


-- ---------------------------------------------------------------------
-- 4. BUCKET PRIVADO
-- 5 MB por archivo. Storage comprueba el tamaño y el tipo por su cuenta.
-- El tipo lo declara quien sube el archivo: no demuestra qué lleva dentro.
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('colaboraciones', 'colaboraciones', false, 5242880,
        array['text/plain',
              'text/markdown',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              'application/vnd.oasis.opendocument.text',
              'application/pdf',
              'image/jpeg'])
on conflict (id) do update
    set public = excluded.public,
        file_size_limit = excluded.file_size_limit,
        allowed_mime_types = excluded.allowed_mime_types;

-- Solo se puede subir un archivo que ya esté anunciado en una fila de las
-- últimas 2 horas. Así los topes de la tabla valen también para los archivos:
-- como mucho dos por envío, y ninguno suelto.
create or replace function buzon.ruta_anunciada(p_ruta text) returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (
        select 1 from public.colaboraciones
        where creada_en > now() - interval '2 hours'
          and (archivo_ruta = p_ruta or imagen_ruta = p_ruta)
    );
$$;

revoke all on function buzon.limitar() from public, anon, authenticated;
revoke all on function buzon.ruta_anunciada(text) from public, anon, authenticated;
grant execute on function buzon.ruta_anunciada(text) to anon;

drop policy if exists "colaboraciones storage anon insert" on storage.objects;
create policy "colaboraciones storage anon insert"
    on storage.objects for insert to anon
    with check (bucket_id = 'colaboraciones' and buzon.ruta_anunciada(name));

-- Para este bucket anon tampoco tiene SELECT, UPDATE ni DELETE (lectores: apartado 7).


-- ---------------------------------------------------------------------
-- 5. AVISO POR EMAIL (opcional)
-- Manda un email con Resend cada vez que llega un envío. Mientras no existan los
-- dos secretos de abajo no hace nada, y si falla no impide guardar el texto.
--
-- Para activarlo, ejecutar UNA vez en el SQL Editor (nunca guardarlo en el
-- repositorio, que es público):
--
--   select vault.create_secret('re_LA_CLAVE',     'buzon_resend_clave');
--   select vault.create_secret('mi@correo.com',   'buzon_aviso_email');
--
-- El correo tiene que ser el mismo de la cuenta de Resend: sin dominio propio
-- verificado, Resend solo deja escribirse a uno mismo.
--
-- Para cambiarlos: Dashboard > Integrations > Vault.
-- Para ver si ha fallado (se guarda unas 6 horas):
--   select created, status_code, content from net._http_response order by created desc limit 5;
-- ---------------------------------------------------------------------
create extension if not exists pg_net with schema extensions;

create or replace function buzon.avisar() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
    v_clave  text;
    v_correo text;
begin
    select decrypted_secret into v_clave
      from vault.decrypted_secrets where name = 'buzon_resend_clave';
    select decrypted_secret into v_correo
      from vault.decrypted_secrets where name = 'buzon_aviso_email';

    if v_clave is null or v_correo is null then
        return null;
    end if;

    -- Sin el contacto ni el texto: esos datos no salen de Supabase.
    perform net.http_post(
        url     := 'https://api.resend.com/emails',
        headers := jsonb_build_object(
            'Content-Type',  'application/json',
            'Authorization', 'Bearer ' || v_clave,
            'User-Agent',    'buzon-colaboraciones/1.0'),   -- Resend lo exige
        body    := jsonb_build_object(
            'from',    'Buzón del boletín <onboarding@resend.dev>',
            'to',      v_correo,
            'subject', 'Nueva colaboración: ' || regexp_replace(new.titulo, '\s+', ' ', 'g'),
            'text',    'Título: ' || new.titulo
                       || E'\nPseudónimo: ' || new.pseudonimo
                       || E'\nTexto: ' || case when new.html is null then 'no (mirar el archivo)' else 'sí' end
                       || E'\nArchivo: ' || coalesce(new.archivo_nombre, 'no')
                       || E'\nImagen: ' || case when new.imagen_ruta is null then 'no' else 'sí' end
                       || E'\n\nEstá en Supabase, tabla colaboraciones, id ' || new.id::text),
        timeout_milliseconds := 5000);

    return null;
exception when others then
    -- Pase lo que pase con el aviso, el texto se guarda
    raise warning 'buzon.avisar: %', sqlerrm;
    return null;
end $$;

revoke all on function buzon.avisar() from public, anon, authenticated;

drop trigger if exists colaboraciones_avisar on public.colaboraciones;
create trigger colaboraciones_avisar
    after insert on public.colaboraciones
    for each row execute function buzon.avisar();


-- ---------------------------------------------------------------------
-- 6. USO
--
-- Interruptor de emergencia, si alguien abusa:
--   drop policy "colaboraciones anon insert" on public.colaboraciones;
--   drop policy "colaboraciones storage anon insert" on storage.objects;
-- Los envíos se cortan al instante, la web lo explica y manda al formulario de
-- Google. Lo ya recibido no se toca. (Para reabrir, volver a ejecutar este archivo.)
--
-- Lo más cómodo es la página projects/boletines/buzon.html (apartado 7). Desde
-- el dashboard:
--
-- Ver los envíos, y si sus archivos han llegado:
--   select c.creada_en, c.titulo, c.pseudonimo, c.contacto, c.id, c.archivo_nombre,
--          case when c.archivo_ruta is null then '-'
--               when exists (select 1 from storage.objects o
--                            where o.bucket_id = 'colaboraciones' and o.name = c.archivo_ruta)
--               then 'recibido' else 'FALTA' end as archivo,
--          case when c.imagen_ruta is null then '-'
--               when exists (select 1 from storage.objects o
--                            where o.bucket_id = 'colaboraciones' and o.name = c.imagen_ruta)
--               then 'recibida' else 'FALTA' end as imagen,
--          c.imagen_pie, c.recibida_en, c.html
--   from public.colaboraciones c order by c.creada_en desc;
--
-- Borrar un envío, en dos pasos y en este orden:
--   1. Los archivos, desde el dashboard: Storage > colaboraciones > carpeta con
--      el id del envío > Delete. (Supabase no deja borrar archivos con SQL.)
--   2. La fila:   delete from public.colaboraciones where id = 'EL-ID';
-- Al revés también funciona, pero ya no se sabe de quién era la carpeta.
-- Borrar lo ya publicado deja sitio: con 40 guardadas el buzón se cierra solo.
-- ---------------------------------------------------------------------


-- ---------------------------------------------------------------------
-- 7. LECTURA DESDE LA WEB (projects/boletines/buzon.html)
-- La página usa el login de FRAN-BASKET, pero ser miembro o admin no basta:
-- solo leen las cuentas apuntadas en buzon.lectores. La lista empieza vacía.
--
-- Apuntarse (una vez). TU_EMAIL es el que sale en la página tras "Has entrado
-- como": las cuentas creadas desde Admin > Miembros son usuario@fran-basket.invalid,
-- pero las creadas a mano en el dashboard tienen su email real. Si no coincide,
-- no da error: simplemente no apunta a nadie (compruébalo con la consulta de abajo).
--   insert into buzon.lectores (user_id)
--   select id from auth.users where email = 'TU_EMAIL'
--   on conflict do nothing;
-- Comprobarlo:   select u.email from buzon.lectores l join auth.users u on u.id = l.user_id;
-- Quitar a alguien: delete from buzon.lectores
--   where user_id = (select id from auth.users where email = 'SU_EMAIL');
--
-- Quien controle una cuenta lectora lee los envíos, con sus contactos: que
-- tenga una contraseña buena. Si un admin resetea su contraseña, entrar en
-- FRAN-BASKET cuanto antes para ponerle una nueva.
--
-- Marcas de "recibido": la página las pone al descargar un archivo o copiar el
-- HTML, y a mano con un botón. Los envíos sin marcar son los que cuenta el botón
-- "Ver envíos" del menú de la web (projects/js/buzon-boton.js).
-- ---------------------------------------------------------------------
create table if not exists buzon.lectores (
    user_id uuid primary key references auth.users (id) on delete cascade,
    desde   timestamptz not null default now()
);
revoke all on buzon.lectores from public, anon, authenticated;

create or replace function buzon.es_lector() returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (select 1 from buzon.lectores where user_id = (select auth.uid()));
$$;
revoke all on function buzon.es_lector() from public, anon, authenticated;
grant execute on function buzon.es_lector() to authenticated;

-- Para que la página distinga "no hay envíos" de "tu cuenta no puede verlos".
-- Solo dice sí o no de quien pregunta.
create or replace function public.colaboraciones_soy_lector() returns boolean
language sql stable security definer set search_path = '' as $$
    select buzon.es_lector();
$$;
revoke all on function public.colaboraciones_soy_lector() from public, anon, authenticated;
grant execute on function public.colaboraciones_soy_lector() to authenticated;

-- Leer y borrar, nada más: los textos no se cambian desde la web.
grant select, delete on public.colaboraciones to authenticated;

drop policy if exists "colaboraciones lector select" on public.colaboraciones;
create policy "colaboraciones lector select"
    on public.colaboraciones for select to authenticated
    using (buzon.es_lector());

drop policy if exists "colaboraciones lector delete" on public.colaboraciones;
create policy "colaboraciones lector delete"
    on public.colaboraciones for delete to authenticated
    using (buzon.es_lector());

-- Descargar (enlaces firmados) y borrar los archivos
drop policy if exists "colaboraciones storage lector select" on storage.objects;
create policy "colaboraciones storage lector select"
    on storage.objects for select to authenticated
    using (bucket_id = 'colaboraciones' and buzon.es_lector());

drop policy if exists "colaboraciones storage lector delete" on storage.objects;
create policy "colaboraciones storage lector delete"
    on storage.objects for delete to authenticated
    using (bucket_id = 'colaboraciones' and buzon.es_lector());

-- Recibido: null mientras no se haya marcado. anon no puede rellenarlo (su
-- permiso de insert es solo para las columnas del formulario, apartado 3).
alter table public.colaboraciones add column if not exists recibida_en timestamptz;

-- Cuántos envíos quedan sin marcar. null si quien pregunta no es lector: así el
-- botón del menú sabe con una sola petición si tiene que salir.
create or replace function public.colaboraciones_pendientes() returns integer
language sql stable security definer set search_path = '' as $$
    select case when buzon.es_lector()
                then (select count(*)::int from public.colaboraciones where recibida_en is null)
           end;
$$;
revoke all on function public.colaboraciones_pendientes() from public, anon, authenticated;
grant execute on function public.colaboraciones_pendientes() to authenticated;

-- Marcar o desmarcar un envío. Va por función y no con un permiso de UPDATE
-- para que los lectores solo puedan tocar esta marca, nunca el texto. La hora
-- es la del servidor; volver a marcar uno ya marcado conserva la primera.
create or replace function public.colaboraciones_marcar(p_id uuid, p_recibida boolean)
returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare
    v_cuando timestamptz;
begin
    if not buzon.es_lector() then
        raise exception 'solo para lectores del buzón' using errcode = '42501';
    end if;

    update public.colaboraciones
       set recibida_en = case when p_recibida then coalesce(recibida_en, now()) end
     where id = p_id
    returning recibida_en into v_cuando;

    if not found then
        raise exception 'no existe ese envío' using errcode = 'P0002';
    end if;
    return v_cuando;
end $$;
revoke all on function public.colaboraciones_marcar(uuid, boolean) from public, anon, authenticated;
grant execute on function public.colaboraciones_marcar(uuid, boolean) to authenticated;
