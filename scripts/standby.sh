#!/usr/bin/env bash
# scripts/standby.sh - Turns the standby screen on or off, or says whether it is on.
# Usage: AWS_PROFILE=neon1 scripts/standby.sh on|off|status 
#
# On sets the "standby" key to "on" in the key value stores that route neon1.tech: the site's release
# store and the catchall's. Off deletes the key. Dev has no switch: standby-dev.neon1.tech shows the screen itself behind the dev sign-in. Terraform owns the stores,
# never their keys. Every address then goes to standby.neon1.tech/0.02114327026183836867574769946219965694743118463914.

set -euo pipefail

action="${1:-status}"
stores=(neon1-site-release neon1-catchall)

case "$action" in on | off | status) ;; *) echo "usage: $0 on|off|status " >&2; exit 2 ;; esac

for name in "${stores[@]}"; do
  arn=$(aws cloudfront list-key-value-stores --query "KeyValueStoreList.Items[?Name=='$name'].ARN | [0]" --output text)
  if [ -z "$arn" ] || [ "$arn" = "None" ]; then echo "$name: store not found" >&2; exit 1; fi
  etag=$(aws cloudfront-keyvaluestore describe-key-value-store --kvs-arn "$arn" --query ETag --output text)
  case "$action" in
    on) aws cloudfront-keyvaluestore put-key --kvs-arn "$arn" --key standby --value on --if-match "$etag" >/dev/null; echo "$name: standby on" ;;
    off) aws cloudfront-keyvaluestore delete-key --kvs-arn "$arn" --key standby --if-match "$etag" >/dev/null 2>&1 && echo "$name: standby off" || echo "$name: standby already off" ;;
    status) v=$(aws cloudfront-keyvaluestore get-key --kvs-arn "$arn" --key standby --query Value --output text 2>/dev/null || true); echo "$name: standby ${v:-off}" ;;
  esac
done
