#!/bin/sh
# First-boot database setup for the production compose file. The postgres
# image runs this once, as the superuser, when the data volume is empty.
# Creates the schema owner (used only by the migrate job), the runtime role
# (used by web and worker) and the maintenance role (retention deletes only).
# None of them is a superuser.
set -eu
: "${FLOWFORGE_OWNER_PASSWORD:?}"
: "${FLOWFORGE_APP_PASSWORD:?}"
: "${FLOWFORGE_MAINT_PASSWORD:?}"
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v owner_password="$FLOWFORGE_OWNER_PASSWORD" \
  -v app_password="$FLOWFORGE_APP_PASSWORD" \
  -v maint_password="$FLOWFORGE_MAINT_PASSWORD" <<'SQL'
CREATE ROLE flowforge_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD :'owner_password';
CREATE ROLE flowforge_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD :'app_password';
CREATE ROLE flowforge_maint LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD :'maint_password';
CREATE DATABASE flowforge OWNER flowforge_owner;
REVOKE CONNECT, TEMPORARY ON DATABASE flowforge FROM PUBLIC;
GRANT CONNECT ON DATABASE flowforge TO flowforge_owner, flowforge_app, flowforge_maint;
SQL
