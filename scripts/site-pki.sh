#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "usage: $0 <out-dir> server <core-site-host>" >&2
  echo "       $0 <out-dir> client <site-name>" >&2
  exit 2
}

[ $# -eq 3 ] || usage
out="$1" kind="$2" name="$3"
[[ "$name" =~ ^[a-z0-9][a-z0-9.-]*$ ]] || { echo "invalid name: $name" >&2; exit 2; }

umask 077
mkdir -p "$out"
cd "$out"

if [ ! -f ca.key ]; then
  openssl req -x509 -newkey rsa:3072 -nodes -sha256 -days 3650 \
    -keyout ca.key -out ca.crt -subj "/CN=rogo-core-site-ca" >/dev/null 2>&1
fi

case "$kind" in
  server)
    dir=core
    cn="$name"
    ext="extendedKeyUsage=serverAuth
subjectAltName=DNS:$name"
    base=server
    ;;
  client)
    dir="site-$name"
    cn="rogo-product-$name"
    ext="extendedKeyUsage=clientAuth"
    base=client
    ;;
  *) usage ;;
esac

[ ! -e "$dir/$base.crt" ] || { echo "$out/$dir/$base.crt exists; move it away to issue a new one" >&2; exit 1; }
mkdir -p "$dir"
printf '%s\n' "$ext" > "$dir/$base.ext"
openssl req -newkey rsa:3072 -nodes -sha256 -keyout "$dir/$base.key" -out "$dir/$base.csr" \
  -subj "/CN=$cn" >/dev/null 2>&1
openssl x509 -req -sha256 -days 730 -in "$dir/$base.csr" -CA ca.crt -CAkey ca.key \
  -CAcreateserial -extfile "$dir/$base.ext" -out "$dir/$base.crt" >/dev/null 2>&1
rm -f "$dir/$base.csr" "$dir/$base.ext"
cp ca.crt "$dir/ca.crt"
chmod 600 "$dir"/*

echo "issued $out/$dir/$base.crt"
if [ "$kind" = client ]; then
  echo "fingerprint $(openssl x509 -in "$dir/$base.crt" -noout -fingerprint -sha256 | sed 's/^.*=//')"
fi
