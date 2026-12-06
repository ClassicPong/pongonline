-- =====================================================================
--  PONG.EXE  —  Esquema da base de dados (Supabase / PostgreSQL)
-- =====================================================================
--  Como usar: Supabase > SQL Editor > New query > colar tudo > RUN.
--  É seguro executar várias vezes (idempotente).
--
--  MODELO DE SEGURANÇA
--  -------------------
--  * O navegador usa apenas a chave pública (anon / publishable).
--  * As tabelas têm RLS ativo, SEM políticas e SEM privilégios para
--    anon/authenticated  =>  ninguém consegue fazer SELECT/INSERT/
--    UPDATE/DELETE diretamente. Nem sequer ler o hash das chaves.
--  * Todo o acesso passa por 4 funções (RPC) SECURITY DEFINER:
--        pong_register      – cria/identifica um jogador
--        pong_start_game    – abre uma sessão de jogo (relógio do servidor)
--        pong_submit_score  – valida e grava a pontuação
--        pong_hall_of_fame  – devolve o Top N (só nickname/pontos/data)
--  * Cada jogador tem uma "chave de jogador" secreta (256 bit) gerada no
--    navegador. A BD guarda apenas o seu SHA-256. Sem a chave, ninguém
--    consegue gravar pontuações em nome de outro jogador.
--  * A pontuação só é aceite se a sessão existir, estiver aberta, for do
--    jogador, e se o tempo decorrido (medido pelo SERVIDOR) for compatível
--    com a pontuação. Um recorde NUNCA é substituído por um valor menor.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. TABELAS
-- ---------------------------------------------------------------------

create table if not exists public.players (
  id             uuid primary key default gen_random_uuid(),
  nickname       text not null unique,
  secret_hash    text not null,                      -- SHA-256 da chave do jogador
  best_score     integer not null default 0,
  best_score_at  timestamptz,                        -- data do recorde (desempate)
  games_played   integer not null default 0,
  created_at     timestamptz not null default now(),
  last_seen_at   timestamptz not null default now(),
  constraint players_nickname_format check (nickname ~ '^[A-Z0-9_-]{3,12}$'),
  constraint players_best_score_range check (best_score between 0 and 500)
);

comment on table public.players is 'Um registo por jogador. Contém apenas o MELHOR resultado.';

-- Índice que serve exatamente a ordenação do ranking.
create index if not exists players_ranking_idx
  on public.players (best_score desc, best_score_at asc)
  where best_score > 0;

create table if not exists public.game_sessions (
  id           uuid primary key default gen_random_uuid(),
  player_id    uuid not null references public.players(id) on delete cascade,
  started_at   timestamptz not null default now(),   -- relógio do servidor
  finished_at  timestamptz,
  status       text not null default 'open'
               check (status in ('open','finished','abandoned','rejected')),
  score        integer
);

create index if not exists game_sessions_player_idx
  on public.game_sessions (player_id, started_at desc);

-- Histórico de todas as partidas aceites (permite estatísticas futuras).
create table if not exists public.score_history (
  id           bigint generated always as identity primary key,
  player_id    uuid not null references public.players(id) on delete cascade,
  session_id   uuid references public.game_sessions(id) on delete set null,
  score        integer not null check (score between 0 and 500),
  duration_ms  integer not null,
  created_at   timestamptz not null default now()
);

create index if not exists score_history_player_idx
  on public.score_history (player_id, created_at desc);

-- Eventos usados para limitar abusos (rate limit por IP).
create table if not exists public.rate_events (
  id          bigint generated always as identity primary key,
  kind        text not null,
  bucket      text not null,
  created_at  timestamptz not null default now()
);

create index if not exists rate_events_lookup_idx
  on public.rate_events (kind, bucket, created_at desc);

-- ---------------------------------------------------------------------
-- 2. ROW LEVEL SECURITY  (negar tudo por omissão)
-- ---------------------------------------------------------------------

alter table public.players        enable row level security;
alter table public.game_sessions  enable row level security;
alter table public.score_history  enable row level security;
alter table public.rate_events    enable row level security;

-- Não criamos NENHUMA policy para anon/authenticated: com RLS ativo isso
-- significa "acesso negado". Reforçamos retirando também os privilégios
-- (o Supabase atribui-os por omissão a novas tabelas).
revoke all on public.players        from anon, authenticated;
revoke all on public.game_sessions  from anon, authenticated;
revoke all on public.score_history  from anon, authenticated;
revoke all on public.rate_events    from anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. FUNÇÕES PRIVADAS (schema "private" não é exposto pela API)
-- ---------------------------------------------------------------------

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- Limite de pedidos por IP. Lança RATE_LIMITED se excedido.
create or replace function private.rate_limit(p_kind text, p_max integer, p_window interval)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_headers text;
  v_ip      text;
  v_count   integer;
begin
  -- O PostgREST expõe os cabeçalhos do pedido nesta variável de sessão.
  v_headers := current_setting('request.headers', true);
  begin
    v_ip := split_part(coalesce((nullif(v_headers, '')::jsonb) ->> 'x-forwarded-for', ''), ',', 1);
  exception when others then
    v_ip := '';
  end;
  v_ip := coalesce(nullif(btrim(v_ip), ''), 'unknown');

  -- Limpeza ocasional (≈2 % dos pedidos) para a tabela não crescer.
  if random() < 0.02 then
    delete from public.rate_events where created_at < now() - interval '1 day';
  end if;

  select count(*) into v_count
    from public.rate_events
   where kind = p_kind and bucket = v_ip and created_at > now() - p_window;

  if v_count >= p_max then
    raise exception 'RATE_LIMITED';
  end if;

  insert into public.rate_events (kind, bucket) values (p_kind, v_ip);
end;
$$;

-- Verifica se a chave pertence ao jogador. Lança INVALID_KEY se não.
create or replace function private.check_player(p_player_id uuid, p_secret text)
returns public.players
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_player public.players;
begin
  if p_secret is null or p_secret !~ '^[A-Za-z0-9]{32,128}$' then
    raise exception 'INVALID_KEY';
  end if;

  select * into v_player from public.players where id = p_player_id;
  if not found
     or v_player.secret_hash <> encode(sha256(convert_to(p_secret, 'UTF8')), 'hex') then
    raise exception 'INVALID_KEY';
  end if;
  return v_player;
end;
$$;

-- Posição do jogador no ranking (NULL se ainda não tem pontuação).
-- Critério: maior pontuação primeiro; em empate, o recorde mais antigo vence.
create or replace function private.player_rank(p_player_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when me.best_score > 0 then
           1 + (select count(*) from public.players o
                 where o.best_score > me.best_score
                    or (o.best_score = me.best_score and o.best_score_at < me.best_score_at)
                    or (o.best_score = me.best_score and o.best_score_at = me.best_score_at
                        and o.created_at < me.created_at))::integer
         end
    from public.players me
   where me.id = p_player_id;
$$;

revoke all on function private.rate_limit(text, integer, interval) from public, anon, authenticated;
revoke all on function private.check_player(uuid, text)            from public, anon, authenticated;
revoke all on function private.player_rank(uuid)                   from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. FUNÇÕES PÚBLICAS (RPC) — o único caminho de acesso aos dados
-- ---------------------------------------------------------------------

-- 4.1  Registar / identificar jogador ----------------------------------
--  * Nickname novo            -> cria o jogador com a chave enviada.
--  * Nickname existente + chave correta -> "login" (o jogador regressa).
--  * Nickname existente + chave errada  -> NICKNAME_TAKEN.
create or replace function public.pong_register(p_nickname text, p_secret text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_nick    text := upper(btrim(coalesce(p_nickname, '')));
  v_hash    text;
  v_player  public.players;
  v_created boolean := false;
begin
  if v_nick !~ '^[A-Z0-9_-]{3,12}$' then
    raise exception 'INVALID_NICKNAME';
  end if;
  if p_secret is null or p_secret !~ '^[A-Za-z0-9]{32,128}$' then
    raise exception 'INVALID_KEY';
  end if;

  v_hash := encode(sha256(convert_to(p_secret, 'UTF8')), 'hex');

  select * into v_player from public.players where nickname = v_nick;

  if found then
    if v_player.secret_hash <> v_hash then
      raise exception 'NICKNAME_TAKEN';
    end if;
    update public.players set last_seen_at = now() where id = v_player.id;
  else
    perform private.rate_limit('register', 10, interval '1 hour');
    begin
      insert into public.players (nickname, secret_hash)
      values (v_nick, v_hash)
      returning * into v_player;
      v_created := true;
    exception when unique_violation then
      -- Outro pedido criou o mesmo nickname no mesmo instante.
      raise exception 'NICKNAME_TAKEN';
    end;
  end if;

  return jsonb_build_object(
    'player_id',  v_player.id,
    'nickname',   v_player.nickname,
    'best_score', v_player.best_score,
    'rank',       private.player_rank(v_player.id),
    'created',    v_created
  );
end;
$$;

-- 4.2  Abrir uma sessão de jogo -----------------------------------------
--  O servidor regista a hora de início. Sem sessão não há pontuação.
create or replace function public.pong_start_game(p_player_id uuid, p_secret text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_player  public.players;
  v_session public.game_sessions;
  v_recent  integer;
begin
  v_player := private.check_player(p_player_id, p_secret);

  -- No máximo 40 partidas iniciadas em 10 minutos por jogador.
  select count(*) into v_recent
    from public.game_sessions
   where player_id = v_player.id and started_at > now() - interval '10 minutes';
  if v_recent >= 40 then
    raise exception 'RATE_LIMITED';
  end if;

  -- Sessões anteriores por terminar ficam abandonadas (1 sessão aberta por jogador).
  update public.game_sessions
     set status = 'abandoned', finished_at = now()
   where player_id = v_player.id and status = 'open';

  insert into public.game_sessions (player_id)
  values (v_player.id)
  returning * into v_session;

  return jsonb_build_object('session_id', v_session.id, 'started_at', v_session.started_at);
end;
$$;

-- 4.3  Submeter pontuação ------------------------------------------------
--  Regras de validação no servidor:
--    1. sessão existe, pertence ao jogador (chave correta) e está aberta;
--    2. 0 <= pontuação <= 500;
--    3. tempo decorrido (relógio do servidor) <= 6 h;
--    4. tempo decorrido >= pontuação x 1.0 s  (cada ponto exige pelo menos
--       um serviço + uma travessia do campo à velocidade máxima da bola);
--    5. a sessão só pode ser usada UMA vez;
--    6. o recorde só é atualizado se a nova pontuação for MAIOR.
create or replace function public.pong_submit_score(p_session_id uuid, p_secret text, p_score integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_max_score      constant integer := 500;
  c_min_sec_point  constant numeric := 1.0;
  c_max_session_s  constant numeric := 6 * 3600;

  v_session  public.game_sessions;
  v_player   public.players;
  v_elapsed  numeric;
  v_prev     integer;
  v_new_rec  boolean := false;
begin
  if p_session_id is null then
    raise exception 'INVALID_SESSION';
  end if;

  -- Bloqueia a linha: dois envios simultâneos não passam ambos.
  select * into v_session from public.game_sessions where id = p_session_id for update;
  if not found then
    raise exception 'INVALID_SESSION';
  end if;

  v_player := private.check_player(v_session.player_id, p_secret);

  if v_session.status <> 'open' then
    raise exception 'SESSION_CLOSED';
  end if;

  if p_score is null or p_score < 0 or p_score > c_max_score then
    raise exception 'INVALID_SCORE';
  end if;

  v_elapsed := extract(epoch from (now() - v_session.started_at));

  if v_elapsed > c_max_session_s then
    update public.game_sessions
       set status = 'abandoned', finished_at = now()
     where id = v_session.id;
    return jsonb_build_object('accepted', false, 'reason', 'SESSION_EXPIRED');
  end if;

  -- Pontuação impossível para o tempo decorrido: rejeita e fecha a sessão.
  -- (Devolvemos em vez de lançar exceção para que o "rejected" fique gravado.)
  if p_score * c_min_sec_point > v_elapsed then
    update public.game_sessions
       set status = 'rejected', finished_at = now(), score = p_score
     where id = v_session.id;
    return jsonb_build_object('accepted', false, 'reason', 'SCORE_REJECTED');
  end if;

  -- Aceite.
  update public.game_sessions
     set status = 'finished', finished_at = now(), score = p_score
   where id = v_session.id;

  insert into public.score_history (player_id, session_id, score, duration_ms)
  values (v_player.id, v_session.id, p_score, round(v_elapsed * 1000)::integer);

  v_prev := v_player.best_score;

  if p_score > v_prev then
    v_new_rec := true;
    update public.players
       set best_score = p_score,
           best_score_at = now(),
           games_played = games_played + 1,
           last_seen_at = now()
     where id = v_player.id;
  else
    -- Nunca substitui um recorde por uma pontuação inferior (ou igual).
    update public.players
       set games_played = games_played + 1,
           last_seen_at = now()
     where id = v_player.id;
  end if;

  return jsonb_build_object(
    'accepted',      true,
    'new_record',    v_new_rec,
    'score',         p_score,
    'previous_best', v_prev,
    'best_score',    greatest(v_prev, p_score),
    'rank',          private.player_rank(v_player.id)
  );
end;
$$;

-- 4.4  Hall of Fame (Top N) ---------------------------------------------
--  Só expõe posição, nickname, recorde e data. Nunca ids nem hashes.
--  Empate: o recorde mais antigo fica à frente (critério secundário = data).
create or replace function public.pong_hall_of_fame(p_limit integer default 20)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'rank',          t.rank,
             'nickname',      t.nickname,
             'best_score',    t.best_score,
             'best_score_at', t.best_score_at
           ) order by t.rank), '[]'::jsonb)
    from (
      select row_number() over (order by p.best_score desc, p.best_score_at asc, p.created_at asc) as rank,
             p.nickname, p.best_score, p.best_score_at
        from public.players p
       where p.best_score > 0
       order by p.best_score desc, p.best_score_at asc, p.created_at asc
       limit greatest(1, least(coalesce(p_limit, 20), 100))
    ) t;
$$;

-- ---------------------------------------------------------------------
-- 5. PERMISSÕES DAS FUNÇÕES
-- ---------------------------------------------------------------------
-- Por omissão o PostgreSQL dá EXECUTE a PUBLIC; retiramos e damos só às 4 RPC.

revoke all on function public.pong_register(text, text)                 from public, anon, authenticated;
revoke all on function public.pong_start_game(uuid, text)               from public, anon, authenticated;
revoke all on function public.pong_submit_score(uuid, text, integer)    from public, anon, authenticated;
revoke all on function public.pong_hall_of_fame(integer)                from public, anon, authenticated;

grant execute on function public.pong_register(text, text)              to anon, authenticated;
grant execute on function public.pong_start_game(uuid, text)            to anon, authenticated;
grant execute on function public.pong_submit_score(uuid, text, integer) to anon, authenticated;
grant execute on function public.pong_hall_of_fame(integer)             to anon, authenticated;

-- Pede ao PostgREST para recarregar o esquema (as funções ficam logo visíveis).
notify pgrst, 'reload schema';
