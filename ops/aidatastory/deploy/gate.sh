#!/bin/sh
set -eu
case "${SSH_ORIGINAL_COMMAND:-}" in
  status|observe|check|deploy|restart|rollback)
    exec /usr/bin/sudo -n /usr/local/sbin/ads-release "$SSH_ORIGINAL_COMMAND" ;;
  *) exit 126 ;;
esac
