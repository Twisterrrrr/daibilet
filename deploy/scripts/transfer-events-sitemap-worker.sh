#!/usr/bin/env bash
set -euo pipefail
umask 077
id="${1:?attempt required}"
[[ "$id" =~ ^[0-9]{10,20}$ ]]
: "${DAIBILET_SITEMAP_SFTP_DESTINATION:?approved SFTP user@hostname required}"
: "${DAIBILET_SITEMAP_SFTP_KNOWN_HOSTS:?protected known_hosts path required}"
: "${CREDENTIALS_DIRECTORY:?transport credential not loaded}"
[[ "$DAIBILET_SITEMAP_SFTP_DESTINATION" =~ ^[a-zA-Z0-9_-]+@[a-zA-Z0-9.-]+$ ]]
d=/var/lib/daibilet-sitemap/attempts/"$id"
generation="$(node -e 'const p=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));if(!/^events-[0-9a-f-]{1,80}$/.test(p.current.directory))process.exit(1);process.stdout.write(p.current.directory)' "$d/candidate/pointer.json")"
# SFTP account must be forced internal-sftp, chrooted to inbox, no shell or
# serving-tree write rights. A unique attempt directory and ready marker last.
# Never upload raw cut, native DTO, renderer source, receipt secrets or logs.
{
 printf 'mkdir %s\n' "$id"
 printf 'mkdir %s/%s\n' "$id" "$generation"
 printf 'put %s/candidate/%s/events.xml %s/%s/events.xml\n' "$d" "$generation" "$id" "$generation"
 printf 'put %s/candidate/%s/manifest.json %s/%s/manifest.json\n' "$d" "$generation" "$id" "$generation"
 printf 'put %s/candidate/pointer.json %s/pointer.json\n' "$d" "$id"
 printf 'put %s/attestation/attestation.json %s/attestation.json\n' "$d" "$id"
 printf 'put %s/attestation/attestation.sig %s/attestation.sig\n' "$d" "$id"
 printf 'put %s/attestation/attestation.sig %s/READY\n' "$d" "$id"
} | sftp -b - -oBatchMode=yes -oIdentitiesOnly=yes -oStrictHostKeyChecking=yes \
 -oUserKnownHostsFile="$DAIBILET_SITEMAP_SFTP_KNOWN_HOSTS" -oConnectTimeout=5 \
 -oIdentityFile="$CREDENTIALS_DIRECTORY/transport.key" "$DAIBILET_SITEMAP_SFTP_DESTINATION"
