#!/bin/sh
# Runs once, on an empty database volume, before Supabase Auth and PostgREST
# start (mounted into PostgreSQL's /docker-entrypoint-initdb.d). Creates the
# API roles and the auth schema with the passwords from the environment.
set -e
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v authenticator_password="$AUTHENTICATOR_PASSWORD" \
  -v auth_admin_password="$AUTH_ADMIN_PASSWORD" \
  -f /noor/00-bootstrap.sql
