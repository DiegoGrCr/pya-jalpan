-- =============================================================================
-- 0070 · Cada usuario puede cambiar su propio color de pantalla (menú «Mi cuenta»).
-- El administrador sigue pudiendo cambiar el de cualquiera. Requiere 0036.
-- Se puede ejecutar más de una vez.
-- =============================================================================
create or replace function public.cambiar_tema_usuario(p jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform exigir(es_admin() or (p->>'user_id')::uuid = auth.uid(), 'Solo puedes cambiar tu propio color');
  update perfiles set tema = nullif(p->>'tema', '') where user_id = (p->>'user_id')::uuid;
  perform exigir(found, 'Usuario no encontrado');
  perform registrar_bitacora('tema', 'perfiles', p->>'user_id', null, p);
end $$;
revoke execute on function public.cambiar_tema_usuario(jsonb) from public, anon;
grant execute on function public.cambiar_tema_usuario(jsonb) to authenticated;
