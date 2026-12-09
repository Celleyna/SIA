# CAMPACT + DemoWallet runtime (PHP built-in server; fine for a campus demo, put a reverse proxy in front for anything public).
FROM php:8.3-cli-alpine
RUN apk add --no-cache libpq-dev postgresql-client \
 && docker-php-ext-install pdo_pgsql \
 && adduser -D -u 1000 app
WORKDIR /app
COPY --chown=app:app . /app
USER app
ENV PHP_CLI_SERVER_WORKERS=4
EXPOSE 8080 8765
