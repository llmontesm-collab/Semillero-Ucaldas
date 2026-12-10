-- =====================================================================
-- Semillero UCALDAS · Seguridad de datos en Supabase
-- Ejecuta en SQL Editor, EN ESTE ORDEN:
--   PARTE A  (no rompe nada; hazla primero)
--   -> sube app.js, dashboard.html e index.html a GitHub y espera el despliegue en Vercel
--   PARTE B  (cierra el acceso público a stem_data; hazla al final)
-- =====================================================================


-- =====================  PARTE A · preparar  ==========================

-- 1) Editores autorizados (nadie puede leer esta tabla desde la web)
create table if not exists public.editores (
  email text primary key
);
insert into public.editores (email) values
  ('llmontesm@gmail.com'),
  ('jeiaroti@gmail.com'),
  ('edutechsocial@gmail.com')
on conflict do nothing;
alter table public.editores enable row level security;   -- sin políticas: solo las funciones de abajo la consultan

-- 2) ¿Quien consulta es editor?
create or replace function public.es_editor()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.editores
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;
grant execute on function public.es_editor() to anon, authenticated;

-- 3) Datos globales para el público: SIN nombre, documento, edad, género, foto ni código.
--    Los registros salen en orden aleatorio para que no se pueda reconstruir el orden de una lista.
create or replace function public.datos_publicos()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  resultado jsonb := '{}'::jsonb;
  est jsonb;
begin
  select value into est from public.stem_data where key = 'stem_estudiantes_v3';

  if est is not null and jsonb_typeof(est) = 'array' then
    resultado := jsonb_build_object('stem_estudiantes_v3', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id',      'P' || lpad(s.n::text, 3, '0'),
          'nombre',  'Participante ' || s.n,
          'doc',     '',
          'edad',    '',
          'gen',     '',
          'inst',    s.x -> 'inst',
          'nivel',   s.x -> 'nivel',
          'docente', s.x -> 'docente',
          'est',     s.x -> 'est',
          'diag',    s.x -> 'diag',
          'reto1',   s.x -> 'reto1',
          'parcial', s.x -> 'parcial',
          'proy',    s.x -> 'proy',
          'sust',    s.x -> 'sust',
          'asis',    s.x -> 'asis'
        ) order by s.n)
      from (
        select t.x, row_number() over (order by random()) as n
        from jsonb_array_elements(est) as t(x)
      ) s
    ), '[]'::jsonb));
  end if;

  -- listas generales que no contienen datos de estudiantes
  resultado := resultado || coalesce((
    select jsonb_object_agg(key, value)
    from public.stem_data
    where key in ('stem_instituciones_v3', 'stem_docentes_v2', 'stem_competencias_v2', 'stem_proyectos_v2')
  ), '{}'::jsonb);

  return resultado;
end;
$$;
grant execute on function public.datos_publicos() to anon, authenticated;


-- =====================  PARTE B · cerrar acceso  =====================
-- Ejecútala DESPUÉS de publicar los archivos nuevos.

-- Quita las políticas actuales de stem_data y stem_historial (hoy permiten leer a cualquiera)
do $$
declare p record;
begin
  for p in
    select policyname, tablename from pg_policies
    where schemaname = 'public' and tablename in ('stem_data', 'stem_historial')
  loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;

-- Solo los editores leen y escriben los datos reales
alter table public.stem_data enable row level security;
create policy editores_todo_stem_data on public.stem_data
  for all to authenticated
  using (public.es_editor())
  with check (public.es_editor());

-- Historial de cambios (si ya ejecutaste supabase_historial.sql)
do $$
begin
  if to_regclass('public.stem_historial') is not null then
    execute 'alter table public.stem_historial enable row level security';
    execute 'create policy editores_todo_stem_historial on public.stem_historial
             for all to authenticated
             using (public.es_editor())
             with check (public.es_editor())';
  end if;
end $$;


-- =====================  VERIFICACIÓN  ================================
-- En una ventana de incógnito, sin iniciar sesión, abre la consola del navegador (F12)
-- en tu página y ejecuta:
--   fetch("https://rwvdvudbsbwpopbdfcto.supabase.co/rest/v1/stem_data?select=key",
--         {headers:{apikey:"TU_CLAVE_PUBLISHABLE"}}).then(r=>r.json()).then(console.log)
-- Debe devolver []  (lista vacía).  Si devuelve datos, la Parte B no se aplicó.
