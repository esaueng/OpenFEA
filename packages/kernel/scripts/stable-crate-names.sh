#!/bin/sh
# Cargo runs this in place of rustc: `stable-crate-names.sh rustc <arguments>`.
# It puts the name of the crate in place of `-C metadata=<hash>`, which differs
# between hosts. Each crate occurs only once here, so its name tells it apart.
name=
previous=
for argument; do
  [ "$previous" = --crate-name ] && name=$argument
  previous=$argument
done
count=$#
previous=
while [ "$count" -gt 0 ]; do
  argument=$1
  shift
  case $previous$argument in -Cmetadata=*) argument=metadata=$name ;; esac
  previous=$argument
  set -- "$@" "$argument"
  count=$((count - 1))
done
exec "$@"
