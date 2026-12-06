#!/usr/bin/env bash
# Teste das funções SQL contra um PostgreSQL local (sem Supabase).
# Uso:  PGHOST=/var/tmp PGPORT=5544 PGUSER=postgres ./tests/sql-test.sh
# Simula os papéis "anon"/"authenticated" do Supabase e verifica as regras.
set -u
cd "$(dirname "$0")/.."
export PGHOST="${PGHOST:-localhost}" PGPORT="${PGPORT:-5432}" PGUSER="${PGUSER:-postgres}"
DB=pong_test
P="psql -X -q -v ON_ERROR_STOP=0 -d $DB -At"

psql -X -q -d postgres -c "drop database if exists $DB" -c "create database $DB" >/dev/null
psql -X -q -d $DB >/dev/null <<'SQL'
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
end $$;
grant usage on schema public to anon, authenticated;
-- imita os privilégios por omissão do Supabase em tabelas novas
alter default privileges in schema public grant all on tables to anon, authenticated;
SQL
psql -X -q -d $DB -f supabase/schema.sql >/dev/null 2>/tmp/schema.err || { cat /tmp/schema.err; exit 1; }
# segunda execução: tem de ser idempotente
psql -X -q -d $DB -f supabase/schema.sql >/dev/null 2>/tmp/schema2.err
if grep -qi error /tmp/schema2.err; then echo "FAIL idempotência"; cat /tmp/schema2.err; exit 1; fi

pass=0; fail=0
check() { # nome, esperado, obtido
  if [[ "$3" == *"$2"* ]]; then pass=$((pass+1)); echo "  ok   $1"; else fail=$((fail+1)); echo "  FAIL $1"; echo "       esperado: $2"; echo "       obtido:   $3"; fi
}
as_anon() { $P -c "set role anon; $1" 2>&1; }

K1=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')   # 48 hex
K2=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')

echo "# Acesso direto às tabelas (tem de ser negado)"
check "anon SELECT players"        "permission denied" "$(as_anon 'select * from public.players;')"
check "anon INSERT players"        "permission denied" "$(as_anon "insert into public.players(nickname,secret_hash,best_score) values ('HACK','x',500);")"
check "anon UPDATE players"        "permission denied" "$(as_anon 'update public.players set best_score=500;')"
check "anon DELETE players"        "permission denied" "$(as_anon 'delete from public.players;')"
check "anon SELECT game_sessions"  "permission denied" "$(as_anon 'select * from public.game_sessions;')"
check "anon SELECT score_history"  "permission denied" "$(as_anon 'select * from public.score_history;')"
check "anon chama private.*"       "permission denied" "$(as_anon "select private.rate_limit('x',1,'1 hour');")"

echo "# Registo"
R=$(as_anon "select public.pong_register('  ana_01 ', '$K1');")
check "registo novo (nick normalizado)" '"nickname": "ANA_01"' "$R"
check "registo marca created"           '"created": true' "$R"
PID=$(echo "$R" | sed -E 's/.*"player_id": "([^"]+)".*/\1/')
check "re-login com a mesma chave"      '"created": false' "$(as_anon "select public.pong_register('ANA_01', '$K1');")"
check "nickname ocupado, chave errada"  "NICKNAME_TAKEN" "$(as_anon "select public.pong_register('ana_01', '$K2');")"
check "nickname inválido (curto)"       "INVALID_NICKNAME" "$(as_anon "select public.pong_register('ab', '$K1');")"
check "nickname inválido (símbolos)"    "INVALID_NICKNAME" "$(as_anon "select public.pong_register('a<b>c', '$K1');")"
check "nickname inválido (longo)"       "INVALID_NICKNAME" "$(as_anon "select public.pong_register('ABCDEFGHIJKLM', '$K1');")"
check "chave inválida (curta)"          "INVALID_KEY" "$(as_anon "select public.pong_register('XPTO', 'abc');")"

echo "# Sessões e pontuações"
S=$(as_anon "select public.pong_start_game('$PID', '$K1');")
check "start com chave certa"           "session_id" "$S"
check "start com chave errada"          "INVALID_KEY" "$(as_anon "select public.pong_start_game('$PID', '$K2');")"
SID=$(echo "$S" | sed -E 's/.*"session_id": "([^"]+)".*/\1/')

check "submit com chave errada"         "INVALID_KEY" "$(as_anon "select public.pong_submit_score('$SID', '$K2', 1);")"
check "submit pontuação negativa"       "INVALID_SCORE" "$(as_anon "select public.pong_submit_score('$SID', '$K1', -5);")"
check "submit pontuação absurda"        "INVALID_SCORE" "$(as_anon "select public.pong_submit_score('$SID', '$K1', 100000);")"
check "submit sessão inexistente"       "INVALID_SESSION" "$(as_anon "select public.pong_submit_score('00000000-0000-0000-0000-000000000000', '$K1', 1);")"

# Tempo impossível: 50 pontos logo após iniciar  -> rejeitado
check "50 pontos em <1 s é rejeitado"   '"reason": "SCORE_REJECTED"' "$(as_anon "select public.pong_submit_score('$SID', '$K1', 50);")"
check "sessão rejeitada fica fechada"   "SESSION_CLOSED" "$(as_anon "select public.pong_submit_score('$SID', '$K1', 1);")"

# Novas sessões com o relógio recuado (simulam tempo de jogo real)
play() { # pontos, segundos de jogo simulados
  local sid
  sid=$(as_anon "select public.pong_start_game('$PID', '$K1');" | sed -E 's/.*"session_id": "([^"]+)".*/\1/')
  $P -c "update public.game_sessions set started_at = now() - interval '$2 seconds' where id='$sid';" >/dev/null
  as_anon "select public.pong_submit_score('$sid', '$K1', $1);"
}
R1=$(play 10 60)
check "10 pontos em 60 s aceites"       '"accepted": true' "$R1"
check "novo recorde assinalado"         '"new_record": true' "$R1"
R2=$(play 4 60)
check "pontuação menor não é recorde"   '"new_record": false' "$R2"
check "recorde mantido em 10"           '"best_score": 10' "$R2"
R3=$(play 10 60)
check "empate não é novo recorde"       '"new_record": false' "$R3"
R4=$(play 15 60)
check "pontuação maior atualiza"        '"best_score": 15' "$R4"
check "ranking 1 para o único jogador"  '"rank": 1' "$R4"

echo "# Reutilização de sessão"
SID2=$(as_anon "select public.pong_start_game('$PID', '$K1');" | sed -E 's/.*"session_id": "([^"]+)".*/\1/')
$P -c "update public.game_sessions set started_at = now() - interval '100 seconds' where id='$SID2';" >/dev/null
check "1.º envio aceite"                '"accepted": true' "$(as_anon "select public.pong_submit_score('$SID2', '$K1', 20);")"
check "2.º envio da mesma sessão negado" "SESSION_CLOSED" "$(as_anon "select public.pong_submit_score('$SID2', '$K1', 99);")"
SID3=$(as_anon "select public.pong_start_game('$PID', '$K1');" | sed -E 's/.*"session_id": "([^"]+)".*/\1/')
SID4=$(as_anon "select public.pong_start_game('$PID', '$K1');" | sed -E 's/.*"session_id": "([^"]+)".*/\1/')
$P -c "update public.game_sessions set started_at = now() - interval '100 seconds' where id in ('$SID3','$SID4');" >/dev/null
check "sessão antiga ficou abandonada"  "SESSION_CLOSED" "$(as_anon "select public.pong_submit_score('$SID3', '$K1', 5);")"
check "sessão expirada (>6 h)"          "SESSION_EXPIRED" "$($P -c "update public.game_sessions set started_at = now() - interval '7 hours' where id='$SID4';" >/dev/null; as_anon "select public.pong_submit_score('$SID4', '$K1', 5);")"

echo "# Hall of Fame"
# mais 3 jogadores: BOB 30, CAT 30 (depois do BOB), DAN 5, EVE sem pontos
mk() { # nick pontos
  local k; k=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
  local pid; pid=$(as_anon "select public.pong_register('$1', '$k');" | sed -E 's/.*"player_id": "([^"]+)".*/\1/')
  if [[ "$2" != "0" ]]; then
    local sid; sid=$(as_anon "select public.pong_start_game('$pid', '$k');" | sed -E 's/.*"session_id": "([^"]+)".*/\1/')
    $P -c "update public.game_sessions set started_at = now() - interval '200 seconds' where id='$sid';" >/dev/null
    as_anon "select public.pong_submit_score('$sid', '$k', $2);" >/dev/null
  fi
}
mk BOB 30; sleep 0.2; mk CAT 30; mk DAN 5; mk EVE 0
H=$(as_anon "select public.pong_hall_of_fame(20);")
ORDER=$(echo "$H" | tr -d ' \n' | grep -o '"nickname":"[A-Z0-9_-]*"' | sed 's/"nickname"://;s/"//g' | tr '\n' ' ')
check "ordem: BOB, CAT (empate pela data), ANA_01(20), DAN" "BOB CAT ANA_01 DAN" "$ORDER"
check "jogador sem pontos não aparece"  "ABSENT" "$(echo "$ORDER" | grep -q EVE && echo PRESENT || echo ABSENT)"
check "não expõe hashes nem ids"        "CLEAN" "$(echo "$H" | grep -q -E 'secret|player_id|"id"|hash' && echo LEAK || echo CLEAN)"
check "limite respeitado"               '"rank": 1' "$(as_anon "select public.pong_hall_of_fame(1);")"
check "limite 1 devolve só 1"           "1" "$(as_anon "select jsonb_array_length(public.pong_hall_of_fame(1));")"
check "limite max 100"                  "4" "$(as_anon "select jsonb_array_length(public.pong_hall_of_fame(100000));")"

echo "# Rate limit de registos (cabeçalho x-forwarded-for)"
LIMIT=""
for i in $(seq 1 14); do
  k=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
  out=$($P -c "set role anon; select set_config('request.headers','{\"x-forwarded-for\":\"9.9.9.9\"}',false); select public.pong_register('SPAM$i','$k');" 2>&1)
  if echo "$out" | grep -q RATE_LIMITED; then LIMIT="RATE_LIMITED"; break; fi
done
check "abuso de registos é limitado"    "RATE_LIMITED" "$LIMIT"

echo
echo "Resultado: $pass ok, $fail falhas"
[[ $fail -eq 0 ]]
