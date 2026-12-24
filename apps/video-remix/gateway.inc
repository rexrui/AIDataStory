location = /skills/video-remix { return 302 https://iceblueai.com/skills/RexHua/video-remix/; }
location = /skills/video-remix/ { return 302 https://iceblueai.com/skills/RexHua/video-remix/; }
location = /skills/RexHua/video-remix { return 302 https://iceblueai.com/skills/RexHua/video-remix/; }
location ^~ /skills/RexHua/video-remix/clips/ {
    access_log off;
    error_log /dev/null;
    proxy_pass http://127.0.0.1:8765/clips/;
    proxy_set_header Cookie "";
    proxy_set_header Authorization "";
    proxy_cache off;
    add_header Cache-Control "private, no-store" always;
}
location ^~ /skills/video-remix/ {
    rewrite ^/skills/video-remix/(.*)$ /skills/RexHua/video-remix/$1 last;
}
location ^~ /skills/RexHua/video-remix/ {
    client_max_body_size 250m;
    client_body_timeout 180s;
    proxy_pass http://127.0.0.1:8765/;
    proxy_http_version 1.1;
    proxy_request_buffering off;
    proxy_set_header Host 127.0.0.1:8765;
    proxy_set_header Cookie "";
    proxy_set_header Authorization $ads_bearer_authorization;
    proxy_send_timeout 180s;
    proxy_read_timeout 180s;
    proxy_next_upstream off;
    add_header X-Frame-Options DENY always;
    add_header X-Content-Type-Options nosniff always;
    add_header Cache-Control "private, no-store" always;
}
