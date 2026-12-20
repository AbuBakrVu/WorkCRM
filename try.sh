#!/usr/bin/env bash
# Проба новой версии на сервере с демо-данными и полным возвратом.
#   ./try.sh start — сохранить базу, запустить новую версию, добавить демо-данные
#   ./try.sh undo  — не понравилось: вернуть прежнюю версию и базу
#   ./try.sh keep  — понравилось: убрать демо-данные, оставить новую версию (ветка proba уже должна быть влита в main)
#   ./try.sh clean — проба уже закончена: убрать только демо-данные, остальное в базе не трогать
set -euo pipefail
cd "$(dirname "$0")"

BRANCH=proba
say() { printf '\033[1m%s\033[0m\n' "$*"; }
die() { printf '\033[31m✗ %s\033[0m\n' "$*" >&2; exit 1; }
sure() { local a; read -r -p "$1 [да/нет] " a; case "$a" in да|Да|ДА|д|y|yes) ;; *) die "Отменено, ничего не изменено";; esac; }
# Команда с базой, когда CRM остановлена: отдельный контейнер того же образа и с теми же правами
in_data() { docker compose run --rm --no-deps -T --entrypoint sh crm -c "$1" </dev/null; }
set_env() { touch .env; grep -v '^MESSENGERS=' .env > .env.tmp || true; [ -z "$1" ] || echo "MESSENGERS=$1" >> .env.tmp; cat .env.tmp > .env; rm -f .env.tmp; }
clean_tree() { git diff --quiet HEAD -- || die "В папке есть несохранённые правки (git status). Сначала уберите их."; }
has_copy() { [ -e data/proba/crm.db ]; }

# Вернуть базу до пробы. Базу с пробы не удаляем, а откладываем в data/proba-<дата>
restore_db() {
  local dir; dir="proba-$(date +%Y%m%d-%H%M%S)"
  docker compose stop crm
  in_data "set -e; test -s /data/proba/crm.db; mkdir /data/$dir
    for f in crm.db crm.db-wal crm.db-shm; do if [ -e /data/\$f ]; then mv /data/\$f /data/$dir/; fi; done
    cp /data/proba/crm.db* /data/
    mv /data/proba /data/$dir/before"
  echo "  База возвращена. Данные пробы отложены в data/$dir"
}

start() {
  [ "$(git rev-parse --abbrev-ref HEAD)" = "$BRANCH" ] || die "Сначала: git checkout $BRANCH"
  clean_tree
  has_copy && die "Проба уже идёт. Завершите её: ./try.sh undo или ./try.sh keep"
  docker compose ps --status running --services | grep -qx crm || die "CRM не запущена (docker compose ps)"
  local n
  n=$(docker compose exec -T crm node --disable-warning=ExperimentalWarning -e "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('/data/crm.db',{readOnly:true});console.log(['clients','projects','tasks','tickets','deals'].reduce((a,t)=>a+d.prepare('SELECT COUNT(*) c FROM '+t).get().c,0))" </dev/null | tr -d '\r')
  echo "Записей в CRM сейчас: $n"
  echo "Всё, что вы внесёте во время пробы, при завершении уберётся из CRM. Telegram и WhatsApp на время пробы отключены."
  sure "Начать пробу?"
  say "1/3 Копия базы"
  docker compose stop crm
  if ! in_data 'set -e; rm -rf /data/proba.tmp; mkdir /data/proba.tmp; cp /data/crm.db* /data/proba.tmp/; test -s /data/proba.tmp/crm.db; mv /data/proba.tmp /data/proba'; then
    docker compose start crm; die "Копия не создана. CRM запущена как была."
  fi
  trap 'printf "\n✗ Проба не запустилась. Вернуть как было: ./try.sh undo\n" >&2' ERR
  say "2/3 Новая версия"
  set_env off
  ./deploy.sh
  say "3/3 Демо-данные"
  docker compose exec -T crm node --disable-warning=ExperimentalWarning src/demo.js </dev/null
  trap - ERR
  say "Готово. Откройте CRM и обновите страницу."
  echo "Не понравилось: ./try.sh undo"
  echo "Понравилось:    влейте ветку $BRANCH в main и запустите ./try.sh keep"
}

undo() {
  has_copy || die "Проба не идёт"
  clean_tree
  sure "Вернуть прежнюю версию и базу до пробы?"
  restore_db
  set_env ""
  git checkout -q main
  ./deploy.sh
  say "Всё как было до пробы."
}

keep() {
  has_copy || die "Проба не идёт"
  clean_tree
  git fetch -q origin main
  git cat-file -e FETCH_HEAD:client/src/pages/Service.jsx 2>/dev/null || die "В main ещё нет новой версии. Сначала влейте ветку $BRANCH в main на GitHub."
  sure "Убрать демо-данные и оставить новую версию?"
  restore_db
  set_env ""
  git checkout -q main
  git merge -q --ff-only FETCH_HEAD
  ./deploy.sh
  say "Новая версия осталась, демо-данные убраны."
}

clean() {
  has_copy && die "Проба ещё идёт. Завершите её: ./try.sh undo или ./try.sh keep"
  local run=(docker compose exec -T crm node --disable-warning=ExperimentalWarning src/demo-clean.js) code=0
  "${run[@]}" </dev/null || code=$?
  [ "$code" = 0 ] && return 0
  [ "$code" = 10 ] || die "Не получилось прочитать базу. Ничего не изменено"
  sure "Сделать копию базы и удалить это?"
  docker compose exec -T crm npm run --silent backup </dev/null
  "${run[@]}" --yes </dev/null
}

case "${1:-}" in start) start;; clean) clean;; undo) undo;; keep) keep;; *) sed -n '2,6p' "$0"; exit 1;; esac
exit 0
