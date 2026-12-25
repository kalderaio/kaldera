"""What the platform's Python services with an HTTP API share: authorization through IAM (authz), the server and its
routes (http), Postgres migrations (migrate), a small connection pool (postgres) and process start-up (process).

psycopg is imported only when a service opens its database, so the SDK still installs without it.
"""
