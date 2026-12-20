# Fastify enforces the per-file limit; allow multipart headers and editor fields.
location ~ "^/workspace/(?:upload|new|[a-f0-9-]{36})$" {
    client_max_body_size 102m;
    client_body_timeout 120s;
    proxy_send_timeout 150s;
    proxy_pass http://127.0.0.1:60939;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Authorization $ads_bearer_authorization;
    proxy_set_header Connection "";
    proxy_connect_timeout 3s;
    proxy_read_timeout 1800s;
}
