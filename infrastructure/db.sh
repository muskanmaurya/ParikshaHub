set -eu
for owner in application exam evaluation publication; do
  case "$owner" in
    application) password=$APPLICATION_PASSWORD ;;
    exam) password=$EXAM_PASSWORD ;;
    evaluation) password=$EVALUATION_PASSWORD ;;
    publication) password=$PUBLICATION_PASSWORD ;;
  esac
  psql -X -v ON_ERROR_STOP=1 -v role="$owner" -v db="${owner}_db" -v pw="$password" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'role', :'pw')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'role') \gexec
SELECT format('CREATE DATABASE %I OWNER %I', :'db', :'role')
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = :'db') \gexec
REVOKE CONNECT ON DATABASE :"db" FROM PUBLIC;
REVOKE CONNECT ON DATABASE postgres, template1 FROM PUBLIC;
SQL
done
