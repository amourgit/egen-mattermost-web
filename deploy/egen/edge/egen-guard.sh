#!/bin/sh
# EGEN : renvoie vers le Core une app ouverte directement dans le navigateur, sur la même page.
# Confort de navigation, PAS une barrière de sécurité (l'authentification reste celle de l'app).
#
#   EGEN_CORE_REDIRECT   true pour activer (désactivé par défaut)
#   EGEN_CORE_URL        adresse du Core, chemin du SPA compris (ex. http://egen.com/egen)
#   EGEN_PUBLIC_URL      adresse publique de l'app : la redirection n'agit que sur cette origine
#   EGEN_CORE_ROUTE      route de l'app dans le Core (défaut fourni par l'image)
#   EGEN_CORE_EXCLUDE    pages à laisser hors du Core, en plus des défauts (séparées par des espaces) :
#                        « /chemin » = préfixe du chemin ; autre valeur = contenue dans l'adresse
#
# Sortie : une ligne de JavaScript, dans EGEN_GUARD_OUT s'il est défini, sinon sur la sortie standard.
set -eu
set -f

js='/* egen-guard: off */'
core="${EGEN_CORE_URL:-}"; core="${core%/}"
public="${EGEN_PUBLIC_URL:-}"; public="${public%/}"
route="${EGEN_CORE_ROUTE:-}"

valid() { printf '%s' "$1" | grep -Eq "$2"; }

if [ "${EGEN_CORE_REDIRECT:-false}" = "true" ]; then
  if valid "$core" '^https?://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._~-]+)*$' \
    && valid "$public" '^https?://[A-Za-z0-9.-]+(:[0-9]+)?$' \
    && valid "$route" '^[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*$' \
    && [ "${core#"$public"}" = "$core" ]; then
    list=''
    for item in ${EGEN_GUARD_DEFAULT_EXCLUDE:-} ${EGEN_CORE_EXCLUDE:-}; do
      if valid "$item" '^[A-Za-z0-9._~/#?&=-]+$'; then
        list="${list:+$list,}\"$item\""
      else
        echo "egen-guard: exclusion ignorée : $item" >&2
      fi
    done
    js=";(function(w,l){try{if(w.self!==w.top||w.opener||l.origin!==\"$public\"||/Electron|Mattermost\\//.test(w.navigator.userAgent))return;var p=l.pathname+l.search+l.hash,x=[$list];for(var i=0;i<x.length;i++)if(x[i].charAt(0)===\"/\"?l.pathname.indexOf(x[i])===0:p.indexOf(x[i])>=0)return;l.replace(\"$core/$route\"+(p===\"/\"?\"\":p))}catch(e){}})(window,window.location); /* egen-guard */"
  else
    echo "egen-guard: EGEN_CORE_URL, EGEN_PUBLIC_URL ou EGEN_CORE_ROUTE invalide : redirection désactivée" >&2
  fi
fi

if [ -n "${EGEN_GUARD_OUT:-}" ]; then
  printf '%s\n' "$js" > "$EGEN_GUARD_OUT"
else
  printf '%s\n' "$js"
fi
